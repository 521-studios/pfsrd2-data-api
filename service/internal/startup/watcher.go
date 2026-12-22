// Package startup — background DB watcher.
package startup

import (
	"context"
	"log"
	"net/http"
	"os"
	"time"

	"github.com/521studios/pfsrd2-data-api/internal/s3"
)

const defaultWatchInterval = 5 * time.Minute

// nudges carries request arrivals to the watcher. On Lambda the ticker never
// fires (a frozen instance barely runs between requests), so each instance
// served its cold-start DB until AWS recycled it (xapg). Requests nudge
// instead, and the watcher checks S3 once the wall clock says the interval
// has passed. Each nudge carries a channel the watcher closes when it is
// done: the request waits for a check it started, because once the request
// returns Lambda freezes the instance and the check stalls until its
// timeout (kvkx). Unbuffered, so a watcher that is already busy is skipped.
var nudges = make(chan chan struct{})

// wallClock drops the monotonic reading, which may not advance while a Lambda
// instance is frozen.
func wallClock() time.Time { return time.Now().Round(0) }

// checkTimeout bounds each S3 check or refresh. On Lambda one can freeze
// mid-read; if its connection dies and the read hangs, the watcher goroutine
// would block every later check.
var checkTimeout = 2 * time.Minute

// NudgeWatcher is middleware that tells the watcher a request arrived and,
// when that starts a check, holds the request until the check is done. A
// Lambda instance serves one request at a time, so only this request pays:
// a HEAD every interval, a download when the DB changed.
func NudgeWatcher(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		done := make(chan struct{})
		select {
		case nudges <- done:
			select {
			case <-done:
			case <-r.Context().Done():
			}
		default:
		}
		next.ServeHTTP(w, r)
	})
}

// StartDBWatcher starts a background goroutine that checks S3 for a new DB
// version, at most once per interval and only when a request nudges it, and
// downloads it if the ETag changed. There is no ticker: on Lambda a tick
// delivered on thaw would start a check no request waits for (kvkx). The
// goroutine owns the DB status and serves ForceRefresh; it stops when ctx is
// done.
//
// The interval defaults to 5m but can be overridden via the
// WATCHER_INTERVAL environment variable (Go duration string, e.g. "30m").
func StartDBWatcher(ctx context.Context, cfg Config) {
	cfg.useDir()
	interval := watchInterval()
	log.Printf("[watcher] starting DB watcher (interval=%s)", interval)
	status := Status()
	now := cfg.now
	if now == nil {
		now = wallClock
	}
	last := now() // InitDB just checked
	go func() {
		check := func() {
			last = now()
			checkAndRefresh(ctx, cfg, &status)
			publish(status)
		}
		for {
			select {
			case <-ctx.Done():
				log.Printf("[watcher] shutting down")
				return
			case done := <-nudges:
				if now().Sub(last) >= interval {
					check()
				}
				close(done)
			case reply := <-forceRequests:
				err := forceRefresh(ctx, cfg, &status)
				publish(status) // before replying, so a caller's next Status() sees the refresh
				reply <- err
			}
		}
	}()
}

func checkAndRefresh(ctx context.Context, cfg Config, status *DBStatus) {
	ctx, cancel := context.WithTimeout(ctx, checkTimeout)
	defer cancel()
	now := time.Now().UTC().Format(time.RFC3339)
	status.LastChecked = now

	s3Etag, err := cfg.S3Client.HeadObject(ctx, s3.DBKey)
	if err != nil {
		log.Printf("[watcher] HEAD failed: %v", err)
		status.LastError = "head: " + err.Error()
		return
	}
	status.S3Etag = s3Etag

	local := readEtag()
	if local == s3Etag {
		log.Printf("[watcher] DB up to date (etag=%s)", s3Etag)
		status.UpToDate = true
		status.LastError = ""
		return
	}

	log.Printf("[watcher] DB changed (local=%s s3=%s), refreshing …", local, s3Etag)
	status.UpToDate = false
	if err := downloadDB(ctx, cfg.S3Client); err != nil {
		log.Printf("[watcher] refresh failed: %v", err)
		status.LastError = "refresh: " + err.Error()
		return
	}
	writeEtag(s3Etag)
	status.LocalEtag = s3Etag
	status.LastRefreshed = time.Now().UTC().Format(time.RFC3339)

	if err := openAndSet(); err != nil {
		log.Printf("[watcher] reopen failed after refresh: %v", err)
		status.LastError = "reopen: " + err.Error()
		return
	}
	status.UpToDate = true
	status.LastError = ""
	log.Printf("[watcher] DB refreshed (etag=%s)", s3Etag)
}

func watchInterval() time.Duration {
	raw := os.Getenv("WATCHER_INTERVAL")
	if raw == "" {
		return defaultWatchInterval
	}
	d, err := time.ParseDuration(raw)
	if err != nil {
		log.Printf("[watcher] invalid WATCHER_INTERVAL %q, using default 5m", raw)
		return defaultWatchInterval
	}
	return d
}
