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
// has passed.
var nudges = make(chan struct{}, 1)

// wallClock drops the monotonic reading, which may not advance while a Lambda
// instance is frozen.
func wallClock() time.Time { return time.Now().Round(0) }

// checkTimeout bounds each S3 check or refresh. On Lambda one can freeze
// mid-read; if its connection dies and the read hangs, the watcher goroutine
// would block every later check.
var checkTimeout = 2 * time.Minute

// NudgeWatcher is middleware that tells the watcher a request arrived. It
// never blocks the request.
func NudgeWatcher(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case nudges <- struct{}{}:
		default:
		}
		next.ServeHTTP(w, r)
	})
}

// StartDBWatcher starts a background goroutine that periodically checks S3
// for a new DB version and downloads it if the ETag changed. The goroutine
// owns the DB status and serves ForceRefresh; it stops when ctx is done.
//
// The check interval defaults to 5m but can be overridden via the
// WATCHER_INTERVAL environment variable (Go duration string, e.g. "30m").
func StartDBWatcher(ctx context.Context, cfg Config) {
	cfg.useDir()
	interval := watchInterval()
	log.Printf("[watcher] starting DB watcher (interval=%s)", interval)
	ticker := time.NewTicker(interval)
	status := Status()
	now := cfg.now
	if now == nil {
		now = wallClock
	}
	last := now() // InitDB just checked
	go func() {
		defer ticker.Stop()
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
			case <-ticker.C:
				check()
			case <-nudges:
				if now().Sub(last) >= interval {
					check()
				}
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
		return
	}
	status.S3Etag = s3Etag

	local := readEtag()
	if local == s3Etag {
		log.Printf("[watcher] DB up to date (etag=%s)", s3Etag)
		status.UpToDate = true
		return
	}

	log.Printf("[watcher] DB changed (local=%s s3=%s), refreshing …", local, s3Etag)
	if err := downloadDB(ctx, cfg.S3Client); err != nil {
		log.Printf("[watcher] refresh failed: %v", err)
		return
	}
	writeEtag(s3Etag)
	status.LocalEtag = s3Etag
	status.UpToDate = true
	status.LastRefreshed = time.Now().UTC().Format(time.RFC3339)

	if err := openAndSet(); err != nil {
		log.Printf("[watcher] reopen failed after refresh: %v", err)
	} else {
		log.Printf("[watcher] DB refreshed (etag=%s)", s3Etag)
	}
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
