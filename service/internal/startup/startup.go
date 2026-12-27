// Package startup handles cold-start DB download and ETag-based freshness checks.
package startup

import (
	"context"
	"database/sql"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"
	"sync/atomic"
	"time"

	"github.com/521studios/pfsrd2-data-api/internal/db"
	"github.com/521studios/pfsrd2-data-api/internal/s3"
)

// Variables so tests can point them at a temp dir.
var (
	dbPath   = "/tmp/pfsrd2.db"
	etagPath = "/tmp/.db_etag"
)

// Config holds startup configuration sourced from environment variables.
type Config struct {
	BucketName    string
	ImageDomain   string
	WatchInterval string // e.g. "5m"
	S3Client      objectStore
	Dir           string           // where the DB and ETag files live; empty keeps /tmp
	now           func() time.Time // the watcher's clock; nil = wallClock (tests set it)
}

// useDir points the DB and ETag files at cfg.Dir when it is set. Only the
// startup owner calls it, before any download.
func (c Config) useDir() {
	if c.Dir != "" {
		dbPath, etagPath = filepath.Join(c.Dir, "pfsrd2.db"), filepath.Join(c.Dir, ".db_etag")
	}
}

// objectStore is the subset of *s3.Client startup uses; tests supply a fake.
type objectStore interface {
	HeadObject(ctx context.Context, key string) (string, error)
	GetObject(ctx context.Context, key string) (io.ReadCloser, error)
}

// DBStatus is returned by Status() and by GET /db/status.
type DBStatus struct {
	LocalEtag     string `json:"local_etag"`
	S3Etag        string `json:"s3_etag"`
	UpToDate      bool   `json:"up_to_date"`
	LastChecked   string `json:"last_checked"`
	LastRefreshed string `json:"last_refreshed"`
	// LastError is the watcher's last failed check or refresh; empty once
	// one succeeds.
	LastError string `json:"last_error,omitempty"`
}

// published is the latest status snapshot. Only the current owner writes the
// status — InitDB before the watcher starts, then the watcher goroutine — and
// it publishes a fresh copy after each change, so readers never share memory
// with the writer.
var published atomic.Pointer[DBStatus]

func publish(s DBStatus) { published.Store(&s) }

// InitDB performs a cold-start DB download if the ETag has changed and sets
// db.Global. It must return before StartDBWatcher is called.
func InitDB(ctx context.Context, cfg Config) error {
	cfg.useDir()
	var status DBStatus
	defer func() { publish(status) }()

	s3Etag, err := cfg.S3Client.HeadObject(ctx, s3.DBKey)
	if err != nil {
		// Credentials/network failure at startup must not take the server
		// down when a previously downloaded DB exists (expired SSO in local
		// dev crash-looped the container). Serve stale and let the watcher
		// refresh once S3 is reachable again.
		if _, statErr := os.Stat(dbPath); statErr == nil {
			log.Printf("[startup] head db failed (%v), using stale local DB", err)
			status.LocalEtag = readEtag()
			status.LastError = "head: " + err.Error()
			return openAndSet()
		}
		return fmt.Errorf("head db: %w", err)
	}

	localEtag := readEtag()
	status.LocalEtag = localEtag
	status.S3Etag = s3Etag

	if openLocalIfCurrent(localEtag, s3Etag) {
		status.UpToDate = true
		return nil
	}
	if err := downloadDB(ctx, cfg.S3Client); err != nil {
		// If download fails but we have a local copy, use it.
		if _, statErr := os.Stat(dbPath); statErr == nil {
			log.Printf("[startup] download failed (%v), using stale local DB", err)
			status.LastError = "refresh: " + err.Error()
			return openAndSet()
		}
		return fmt.Errorf("download db: %w", err)
	}

	return openRefreshed(s3Etag, &status)
}

// openLocalIfCurrent serves the local DB when its ETag matches S3's, and
// reports whether it did. A local copy that can't be read counts as out of date.
func openLocalIfCurrent(localEtag, s3Etag string) bool {
	if localEtag == "" || localEtag != s3Etag {
		log.Printf("[startup] DB etag changed (%s → %s), downloading …", localEtag, s3Etag)
		return false
	}
	if err := openAndSet(); err != nil {
		log.Printf("[startup] local DB unusable (%v), downloading it again", err)
		return false
	}
	log.Printf("[startup] DB up to date (etag=%s), skipping download", localEtag)
	return true
}

// downloadDB streams the DB from S3 to a temp file, checks that it is a
// usable index, then atomically renames. A bad download leaves the local copy
// alone.
func downloadDB(ctx context.Context, s3c objectStore) error {
	body, err := s3c.GetObject(ctx, s3.DBKey)
	if err != nil {
		return err
	}
	defer body.Close()

	tmp := dbPath + ".new"
	f, err := os.Create(tmp)
	if err != nil {
		return fmt.Errorf("create tmp: %w", err)
	}
	if _, err := io.Copy(f, body); err != nil {
		f.Close()
		os.Remove(tmp)
		return fmt.Errorf("write tmp: %w", err)
	}
	if err := f.Close(); err != nil {
		os.Remove(tmp)
		return fmt.Errorf("close tmp: %w", err)
	}
	sqlDB, err := openChecked(tmp)
	if err != nil {
		os.Remove(tmp)
		return err
	}
	if err := sqlDB.Close(); err != nil {
		os.Remove(tmp)
		return fmt.Errorf("close checked tmp: %w", err)
	}
	if err := os.Rename(tmp, dbPath); err != nil {
		return fmt.Errorf("rename tmp: %w", err)
	}
	return nil
}

// openChecked opens the index at path and reads an entry from it: db.Open
// alone never touches the file, so it accepts a corrupt or empty one.
func openChecked(path string) (*sql.DB, error) {
	sqlDB, err := db.Open(path)
	if err != nil {
		return nil, err
	}
	var one int
	if err := sqlDB.QueryRow("SELECT 1 FROM entries LIMIT 1").Scan(&one); err != nil {
		sqlDB.Close()
		return nil, fmt.Errorf("unusable index: %w", err)
	}
	return sqlDB, nil
}

func openAndSet() error {
	sqlDB, err := openChecked(dbPath)
	if err != nil {
		return err
	}
	db.SetGlobal(sqlDB)
	return nil
}

// openRefreshed serves the DB just downloaded and only then records its ETag:
// if it can't be opened, the old index is still the one being served, and the
// next check must see a difference and try again (fdr0).
func openRefreshed(etag string, status *DBStatus) error {
	if err := openAndSet(); err != nil {
		status.UpToDate = false
		status.LastError = "reopen: " + err.Error()
		return fmt.Errorf("reopen after refresh: %w", err)
	}
	writeEtag(etag)
	status.LocalEtag = etag
	status.UpToDate = true
	status.LastError = ""
	return nil
}

func readEtag() string {
	b, err := os.ReadFile(etagPath)
	if err != nil {
		return ""
	}
	return string(b)
}

func writeEtag(etag string) {
	if err := os.WriteFile(etagPath, []byte(etag), 0644); err != nil {
		log.Printf("[startup] warn: could not write etag file: %v", err)
	}
}

// Status returns the current DB freshness status.
func Status() DBStatus {
	if s := published.Load(); s != nil {
		return *s
	}
	return DBStatus{}
}

// forceRequests hands POST /db/refresh to the watcher goroutine, which runs
// every refresh so two downloads never write the same temp file at once.
var forceRequests = make(chan chan error)

// ForceRefresh asks the watcher to re-download the DB unconditionally and
// waits for the result. It returns ctx.Err() if ctx ends first; a refresh
// already handed over still runs to completion.
func ForceRefresh(ctx context.Context) error {
	reply := make(chan error, 1) // buffered: the watcher never blocks on a caller that gave up
	select {
	case forceRequests <- reply:
	case <-ctx.Done():
		return ctx.Err()
	}
	select {
	case err := <-reply:
		return err
	case <-ctx.Done():
		return ctx.Err()
	}
}

func forceRefresh(ctx context.Context, cfg Config, status *DBStatus) error {
	ctx, cancel := context.WithTimeout(ctx, checkTimeout)
	defer cancel()
	log.Printf("[startup] force refresh requested")
	// HEAD before GET: if a new index is published in between, the ETag we
	// record is the older one and the next check refreshes again. The other
	// way round we would claim an index we don't serve.
	s3Etag, err := cfg.S3Client.HeadObject(ctx, s3.DBKey)
	if err != nil {
		status.LastError = "head: " + err.Error()
		return fmt.Errorf("head db: %w", err)
	}
	status.S3Etag = s3Etag
	status.UpToDate = status.LocalEtag == s3Etag
	if err := downloadDB(ctx, cfg.S3Client); err != nil {
		status.LastError = "refresh: " + err.Error()
		return err
	}
	if err := openRefreshed(s3Etag, status); err != nil {
		return err
	}
	log.Printf("[startup] force refresh done (etag=%s)", s3Etag)
	return nil
}

// DBPath returns the local DB file path (for tests and local dev).
func DBPath() string { return filepath.Clean(dbPath) }
