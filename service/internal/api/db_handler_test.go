package api

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime/debug"
	"strings"
	"testing"

	"github.com/521studios/pfsrd2-data-api/internal/startup"
)

// switchStore is the S3 fake behind the watcher. The test sets err before each
// request; the ForceRefresh channel hand-off orders that write before the
// watcher's read.
type switchStore struct {
	err    error // from every call
	getErr error // from GetObject only
	body   string
}

func (s *switchStore) HeadObject(context.Context, string) (string, error) {
	return "etag-f34", s.err
}

func (s *switchStore) GetObject(context.Context, string) (io.ReadCloser, error) {
	if err := cmp.Or(s.err, s.getErr); err != nil {
		return nil, err
	}
	return io.NopCloser(strings.NewReader(s.body)), nil
}

// smallIndex returns the bytes of an index with one entry; a refresh refuses
// anything it can't read an entry from.
func smallIndex(t *testing.T) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "x.db")
	d, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := d.Exec("CREATE TABLE entries (name TEXT); INSERT INTO entries VALUES ('x')"); err != nil {
		t.Fatal(err)
	}
	if err := d.Close(); err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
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
	store := &switchStore{body: smallIndex(t)}
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	// Dir keeps the download off /tmp/pfsrd2.db.
	startup.StartDBWatcher(ctx, startup.Config{S3Client: store, Dir: dir})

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

	t.Run("status shows the cause only on local routes", func(t *testing.T) {
		for step, fail := range map[string]switchStore{
			"head":    {err: errors.New("s3 unreachable")},
			"refresh": {getErr: errors.New("s3 unreachable")},
		} {
			store.err, store.getErr = fail.err, fail.getErr
			serveDB(t, "POST", "/api/pfsrd2/db/refresh")
			for local, want := range map[bool]string{false: step + " failed", true: step + ": s3 unreachable"} {
				w := httptest.NewRecorder()
				NewRouter(Config{LocalRoutes: local}).ServeHTTP(w, httptest.NewRequest("GET", "/api/pfsrd2/db/status", nil))
				var got startup.DBStatus
				if err := json.NewDecoder(w.Body).Decode(&got); err != nil || got.LastError != want {
					t.Errorf("LocalRoutes %v: last_error = %q (err %v), want %q", local, got.LastError, err, want)
				}
			}
		}
		store.err, store.getErr = nil, nil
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
		if b, err := os.ReadFile(filepath.Join(dir, "pfsrd2.db")); err != nil || string(b) != store.body {
			t.Errorf("downloaded db is not the stored index (%d bytes, err %v)", len(b), err)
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

	t.Run("every reply names the index and the code", func(t *testing.T) {
		old := codeCommit
		t.Cleanup(func() { codeCommit = old })
		codeCommit = "abc123"
		for path, code := range map[string]int{"/api/pfsrd2/db/status": 200, "/api/pfsrd2/entries/by-aonid/Spells/abc": 400, "/nowhere": 404} {
			w := serveDB(t, "GET", path)
			if got := w.Header().Get("X-Rules-Version"); w.Code != code || got != "etag-f34-abc123" {
				t.Errorf("%s: %d with version %q, want %d with etag-f34-abc123", path, w.Code, got, code)
			}
		}
		codeCommit = ""
		if got := serveDB(t, "GET", "/api/pfsrd2/db/status").Header().Values("X-Rules-Version"); got != nil {
			t.Errorf("version %q without a commit, want no header", got)
		}
	})
}

func TestDBStatusNamesItsCode(t *testing.T) {
	old := codeCommit
	t.Cleanup(func() { codeCommit = old })
	for commit, want := range map[string]any{"abc123": "abc123", "": nil} {
		codeCommit = commit
		var got map[string]any
		if err := json.Unmarshal(serveDB(t, "GET", "/api/pfsrd2/db/status").Body.Bytes(), &got); err != nil {
			t.Fatal(err)
		}
		if _, hasEtag := got["local_etag"]; got["code"] != want || !hasEtag {
			t.Errorf("commit %q: got %v", commit, got)
		}
	}
	info := &debug.BuildInfo{Settings: []debug.BuildSetting{{Key: "GOOS", Value: "linux"}, {Key: "vcs.revision", Value: "abc123"}}}
	if revision(info) != "abc123" || revision(&debug.BuildInfo{}) != "" || revision(nil) != "" {
		t.Error("revision doesn't read vcs.revision")
	}
}
