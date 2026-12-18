package api

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/521studios/pfsrd2-data-api/internal/startup"
)

// switchStore is the S3 fake behind the watcher. The test sets err before each
// request; the ForceRefresh channel hand-off orders that write before the
// watcher's read.
type switchStore struct{ err error }

func (s *switchStore) HeadObject(context.Context, string) (string, error) {
	return "etag-f34", s.err
}

func (s *switchStore) GetObject(context.Context, string) (io.ReadCloser, error) {
	if s.err != nil {
		return nil, s.err
	}
	return io.NopCloser(strings.NewReader("db bytes")), nil
}

func serveDB(t *testing.T, method, path string) *httptest.ResponseRecorder {
	t.Helper()
	w := httptest.NewRecorder()
	NewRouter(Config{LocalRoutes: true}).ServeHTTP(w, httptest.NewRequest(method, path, nil))
	return w
}

// One watcher for every case: the watcher is package-global, and a second one
// could take a request with the first one's store.
func TestDBRefreshAndStatus(t *testing.T) {
	dir := t.TempDir()
	startup.UseDir(dir)
	t.Cleanup(func() { startup.UseDir("/tmp") })

	store := &switchStore{}
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	startup.StartDBWatcher(ctx, startup.Config{S3Client: store})

	t.Run("refresh fails with 500", func(t *testing.T) {
		store.err = errors.New("s3 unreachable")
		w := serveDB(t, "POST", "/api/pfsrd2/db/refresh")
		if w.Code != http.StatusInternalServerError {
			t.Fatalf("code = %d, want 500; body %s", w.Code, w.Body)
		}
		if strings.Contains(w.Body.String(), "s3 unreachable") {
			t.Errorf("500 body leaks the cause: %s", w.Body)
		}
	})

	t.Run("refresh succeeds", func(t *testing.T) {
		store.err = nil
		w := serveDB(t, "POST", "/api/pfsrd2/db/refresh")
		if w.Code != http.StatusOK {
			t.Fatalf("code = %d, want 200; body %s", w.Code, w.Body)
		}
		var got map[string]string
		if err := json.NewDecoder(w.Body).Decode(&got); err != nil || got["status"] != "refreshed" {
			t.Errorf("body = %v (err %v), want status=refreshed", got, err)
		}
		if b, err := os.ReadFile(filepath.Join(dir, "pfsrd2.db")); err != nil || string(b) != "db bytes" {
			t.Errorf("downloaded db = %q (err %v)", b, err)
		}
	})

	t.Run("status reports the refresh", func(t *testing.T) {
		w := serveDB(t, "GET", "/api/pfsrd2/db/status")
		if w.Code != http.StatusOK {
			t.Fatalf("code = %d, want 200", w.Code)
		}
		var got startup.DBStatus
		if err := json.NewDecoder(w.Body).Decode(&got); err != nil {
			t.Fatalf("decode: %v", err)
		}
		if got.LocalEtag != "etag-f34" || got.S3Etag != "etag-f34" || !got.UpToDate {
			t.Errorf("status = %+v, want etag-f34 up to date", got)
		}
	})
}
