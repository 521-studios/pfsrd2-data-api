package startup

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

var errUnreachable = errors.New("s3 unreachable")

// unreachableStore fails every call, so the watcher and ForceRefresh update
// the status without touching the DB files on disk.
type unreachableStore struct{}

func (unreachableStore) HeadObject(context.Context, string) (string, error) {
	return "", errUnreachable
}

func (unreachableStore) GetObject(context.Context, string) (io.ReadCloser, error) {
	return nil, errUnreachable
}

// Run with -race: the watcher writes the status while handlers read it and
// request refreshes.
func TestWatcherStatusAndForceRefreshConcurrently(t *testing.T) {
	t.Setenv("WATCHER_INTERVAL", "1ms")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	StartDBWatcher(ctx, Config{S3Client: unreachableStore{}})
	handler := NudgeWatcher(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	nudge := func() {
		handler.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/", nil))
	}

	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := 0; j < 20; j++ {
				_ = Status()
				nudge()
				if err := ForceRefresh(ctx); !errors.Is(err, errUnreachable) {
					t.Errorf("ForceRefresh err = %v, want %v", err, errUnreachable)
				}
			}
		}()
	}
	wg.Wait()

	deadline := time.Now().Add(time.Second)
	for Status().LastChecked == "" {
		nudge()
		if time.Now().After(deadline) {
			t.Fatal("watcher never published a status")
		}
		time.Sleep(time.Millisecond)
	}
}

func TestForceRefreshReturnsWhenContextEnds(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := ForceRefresh(ctx); !errors.Is(err, context.Canceled) {
		t.Fatalf("ForceRefresh err = %v, want context.Canceled", err)
	}
}

// fakeStore serves one object with a fixed ETag and counts downloads.
type fakeStore struct {
	etag      string
	body      string
	getErr    error
	downloads int
}

func (f *fakeStore) HeadObject(context.Context, string) (string, error) { return f.etag, nil }

func (f *fakeStore) GetObject(context.Context, string) (io.ReadCloser, error) {
	if f.getErr != nil {
		return nil, f.getErr
	}
	f.downloads++
	return io.NopCloser(strings.NewReader(f.body)), nil
}

// useTempPaths points the DB and ETag files at a temp dir, optionally seeding
// a local DB with the given ETag ("" = no local copy).
func useTempPaths(t *testing.T, localEtag string) {
	t.Helper()
	dir := t.TempDir()
	savedDB, savedEtag := dbPath, etagPath
	dbPath, etagPath = filepath.Join(dir, "pfsrd2.db"), filepath.Join(dir, ".db_etag")
	t.Cleanup(func() { dbPath, etagPath = savedDB, savedEtag })
	if localEtag != "" {
		writeFile(t, dbPath, "old")
		writeFile(t, etagPath, localEtag)
	}
}

func writeFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func readFile(t *testing.T, path string) string {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestInitDB(t *testing.T) {
	t.Run("up to date skips download", func(t *testing.T) {
		useTempPaths(t, "e1")
		store := &fakeStore{etag: "e1"}
		if err := InitDB(context.Background(), Config{S3Client: store}); err != nil {
			t.Fatal(err)
		}
		if store.downloads != 0 {
			t.Errorf("downloads = %d, want 0", store.downloads)
		}
		if got := Status(); !got.UpToDate || got.LocalEtag != "e1" || got.S3Etag != "e1" {
			t.Errorf("status = %+v", got)
		}
	})
	t.Run("changed etag downloads", func(t *testing.T) {
		useTempPaths(t, "")
		store := &fakeStore{etag: "e2", body: "new"}
		if err := InitDB(context.Background(), Config{S3Client: store}); err != nil {
			t.Fatal(err)
		}
		if got := readFile(t, dbPath); got != "new" {
			t.Errorf("db = %q, want new", got)
		}
		if got := readEtag(); got != "e2" {
			t.Errorf("etag file = %q, want e2", got)
		}
		if got := Status(); !got.UpToDate || got.LocalEtag != "e2" {
			t.Errorf("status = %+v", got)
		}
	})
	t.Run("head failure serves stale local copy", func(t *testing.T) {
		useTempPaths(t, "old-etag")
		if err := InitDB(context.Background(), Config{S3Client: unreachableStore{}}); err != nil {
			t.Fatal(err)
		}
		if got := Status(); got.UpToDate || got.LocalEtag != "old-etag" || !strings.HasPrefix(got.LastError, "head: ") {
			t.Errorf("status = %+v", got)
		}
	})
	t.Run("download failure serves stale local copy", func(t *testing.T) {
		useTempPaths(t, "old-etag")
		store := &fakeStore{etag: "new-etag", getErr: errUnreachable}
		if err := InitDB(context.Background(), Config{S3Client: store}); err != nil {
			t.Fatal(err)
		}
		if got := readFile(t, dbPath); got != "old" {
			t.Errorf("db = %q, want old", got)
		}
		if got := Status(); got.UpToDate || got.LocalEtag != "old-etag" || !strings.HasPrefix(got.LastError, "refresh: ") {
			t.Errorf("status = %+v", got)
		}
	})
}

func TestCheckAndRefresh(t *testing.T) {
	t.Run("unchanged etag", func(t *testing.T) {
		useTempPaths(t, "e1")
		store := &fakeStore{etag: "e1"}
		var st DBStatus
		checkAndRefresh(context.Background(), Config{S3Client: store}, &st)
		if store.downloads != 0 || !st.UpToDate || st.LastChecked == "" || st.LastRefreshed != "" {
			t.Errorf("downloads=%d status=%+v", store.downloads, st)
		}
	})
	t.Run("changed etag refreshes", func(t *testing.T) {
		useTempPaths(t, "e1")
		store := &fakeStore{etag: "e2", body: "new"}
		var st DBStatus
		checkAndRefresh(context.Background(), Config{S3Client: store}, &st)
		if got := readFile(t, dbPath); got != "new" {
			t.Errorf("db = %q, want new", got)
		}
		if !st.UpToDate || st.LocalEtag != "e2" || st.LastRefreshed == "" {
			t.Errorf("status = %+v", st)
		}
	})
	t.Run("download failure keeps old copy", func(t *testing.T) {
		useTempPaths(t, "e1")
		store := &fakeStore{etag: "e2", getErr: errUnreachable}
		st := DBStatus{LocalEtag: "e1", UpToDate: true} // as the last check left it
		checkAndRefresh(context.Background(), Config{S3Client: store}, &st)
		if got := readFile(t, dbPath); got != "old" {
			t.Errorf("db = %q, want old", got)
		}
		if st.UpToDate || st.LocalEtag != "e1" || st.S3Etag != "e2" || st.LastRefreshed != "" {
			t.Errorf("status = %+v", st)
		}
		if !strings.HasPrefix(st.LastError, "refresh: ") {
			t.Errorf("last_error = %q, want the refresh failure", st.LastError)
		}
		// The next check that succeeds clears it.
		store.getErr, store.body = nil, "new"
		checkAndRefresh(context.Background(), Config{S3Client: store}, &st)
		if !st.UpToDate || st.LastError != "" {
			t.Errorf("after a good refresh: status = %+v", st)
		}
		st.LastError = "head: earlier failure"
		checkAndRefresh(context.Background(), Config{S3Client: store}, &st)
		if st.LastError != "" {
			t.Errorf("an up-to-date check left last_error = %q", st.LastError)
		}
	})
	t.Run("HEAD failure is reported", func(t *testing.T) {
		useTempPaths(t, "e1")
		st := DBStatus{LocalEtag: "e1"}
		checkAndRefresh(context.Background(), Config{S3Client: &headCounter{}}, &st)
		if !strings.HasPrefix(st.LastError, "head: ") {
			t.Errorf("last_error = %q, want the HEAD failure", st.LastError)
		}
	})
}

func TestForceRefreshDownloadsUnconditionally(t *testing.T) {
	useTempPaths(t, "e1")
	store := &fakeStore{etag: "e1", body: "fresh", getErr: errUnreachable}
	st := DBStatus{LocalEtag: "e1", UpToDate: true}
	if err := forceRefresh(context.Background(), Config{S3Client: store}, &st); err == nil || !strings.HasPrefix(st.LastError, "refresh: ") {
		t.Fatalf("failed refresh: err=%v last_error=%q", err, st.LastError)
	}
	store.getErr = nil
	if err := forceRefresh(context.Background(), Config{S3Client: store}, &st); err != nil {
		t.Fatal(err)
	}
	if store.downloads != 1 || readFile(t, dbPath) != "fresh" {
		t.Errorf("downloads=%d db=%q", store.downloads, readFile(t, dbPath))
	}
	if !st.UpToDate || st.LocalEtag != "e1" || st.LastError != "" {
		t.Errorf("status = %+v", st)
	}
}

// headCounter fails every call and counts HEADs, so watcher checks show up
// without touching the DB files.
type headCounter struct{ heads atomic.Int32 }

func (h *headCounter) HeadObject(context.Context, string) (string, error) {
	h.heads.Add(1)
	return "", errUnreachable
}

func (h *headCounter) GetObject(context.Context, string) (io.ReadCloser, error) {
	return nil, errUnreachable
}

// On Lambda the ticker never fires, so requests nudge the watcher and it
// checks S3 once the wall clock says the interval has passed (xapg).
func TestNudgeChecksOnceTheIntervalHasPassed(t *testing.T) {
	t.Setenv("WATCHER_INTERVAL", "1h") // the ticker stays silent, as on Lambda
	var clock atomic.Int64
	clock.Store(time.Date(2026, 12, 20, 0, 0, 0, 0, time.UTC).UnixNano())
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	store := &headCounter{}
	StartDBWatcher(ctx, Config{S3Client: store, now: func() time.Time { return time.Unix(0, clock.Load()) }})

	// Watchers left by earlier tests share the package channels until their
	// contexts' cancels land, so a single nudge or ForceRefresh can go to
	// one of them. Send many, then sync through ForceRefresh: this watcher
	// serves one request at a time.
	handler := NudgeWatcher(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	nudge := func() {
		for i := 0; i < 20; i++ {
			handler.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/", nil))
		}
		for i := 0; i < 5; i++ {
			_ = ForceRefresh(ctx)
		}
	}

	clock.Add(int64(59 * time.Minute))
	nudge()
	if n := store.heads.Load(); n != 0 {
		t.Fatalf("checked S3 %d times before the interval passed", n)
	}
	clock.Add(int64(time.Minute))
	nudge() // the first nudge checks; the rest fall inside the new interval
	if n := store.heads.Load(); n != 1 {
		t.Fatalf("heads = %d after the interval passed, want exactly 1", n)
	}
}

// gatedStore holds every HEAD until release is closed, and says when one
// has started.
type gatedStore struct {
	started chan struct{}
	release chan struct{}
}

func (g *gatedStore) HeadObject(context.Context, string) (string, error) {
	select {
	case g.started <- struct{}{}:
	default:
	}
	<-g.release
	return "", errUnreachable
}

func (g *gatedStore) GetObject(context.Context, string) (io.ReadCloser, error) {
	return nil, errUnreachable
}

// startHeldCheck starts a watcher whose HEAD waits for store.release, sends
// requests carrying reqCtx until one of them starts a check, and returns once
// that check is running. served counts requests that reached the handler.
func startHeldCheck(t *testing.T, reqCtx context.Context) (store *gatedStore, handler http.Handler, served *atomic.Int32) {
	t.Helper()
	t.Setenv("WATCHER_INTERVAL", "1h")
	var clock atomic.Int64
	clock.Store(time.Date(2026, 12, 22, 0, 0, 0, 0, time.UTC).UnixNano())
	ctx, cancel := context.WithCancel(context.Background())
	store = &gatedStore{started: make(chan struct{}, 1), release: make(chan struct{})}
	t.Cleanup(func() {
		select {
		case <-store.release:
		default:
			close(store.release)
		}
		cancel()
	})
	StartDBWatcher(ctx, Config{S3Client: store, now: func() time.Time { return time.Unix(0, clock.Load()) }})
	clock.Add(int64(time.Hour))

	served = new(atomic.Int32)
	handler = NudgeWatcher(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { served.Add(1) }))
	// A watcher left by an earlier test may take a nudge before its cancel
	// lands; keep sending until this one starts its check.
	deadline := time.After(5 * time.Second)
	for {
		go handler.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/", nil).WithContext(reqCtx))
		select {
		case <-store.started:
			return store, handler, served
		case <-time.After(10 * time.Millisecond):
		case <-deadline:
			t.Fatal("the watcher never started a check")
		}
	}
}

// Lambda freezes the instance once a request returns, so a check the request
// started must finish before the request is served (kvkx). Other requests
// that arrive meanwhile don't wait for it.
func TestNudgeHoldsTheRequestUntilTheCheckIsDone(t *testing.T) {
	store, handler, served := startHeldCheck(t, context.Background())
	before := served.Load()
	time.Sleep(20 * time.Millisecond)
	if served.Load() != before {
		t.Fatal("a request was served while the check it started was still running")
	}

	busy := make(chan struct{})
	go func() {
		handler.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/", nil))
		close(busy)
	}()
	select {
	case <-busy:
	case <-time.After(5 * time.Second):
		t.Fatal("a request waited on a check another request started")
	}

	close(store.release)
	waitFor(t, func() bool { return served.Load() > before+1 })
}

// A held request whose own context ends is served without waiting further.
func TestHeldRequestReturnsWhenItsContextEnds(t *testing.T) {
	reqCtx, cancel := context.WithCancel(context.Background())
	_, _, served := startHeldCheck(t, reqCtx)
	before := served.Load()
	cancel()
	waitFor(t, func() bool { return served.Load() > before })
}

func waitFor(t *testing.T, cond func() bool) {
	t.Helper()
	for end := time.Now().Add(5 * time.Second); time.Now().Before(end); time.Sleep(time.Millisecond) {
		if cond() {
			return
		}
	}
	t.Fatal("condition not met within 5s")
}

func TestWallClockHasNoMonotonicReading(t *testing.T) {
	// A monotonic reading may not advance while a Lambda instance is frozen.
	if now := wallClock(); now != now.Round(0) {
		t.Fatal("wallClock kept the monotonic reading")
	}
}

// hangingStore blocks every call until its context ends, like a read on a
// connection that died while the instance was frozen.
type hangingStore struct{}

func (hangingStore) HeadObject(ctx context.Context, _ string) (string, error) {
	<-ctx.Done()
	return "", ctx.Err()
}

func (hangingStore) GetObject(ctx context.Context, _ string) (io.ReadCloser, error) {
	<-ctx.Done()
	return nil, ctx.Err()
}

func TestHungS3CallsTimeOut(t *testing.T) {
	useTempPaths(t, "e1")
	saved := checkTimeout
	checkTimeout = 10 * time.Millisecond
	t.Cleanup(func() { checkTimeout = saved })
	cfg := Config{S3Client: hangingStore{}}
	done := make(chan error, 1)
	go func() {
		var st DBStatus
		checkAndRefresh(context.Background(), cfg, &st)
		done <- forceRefresh(context.Background(), cfg, &st)
	}()
	select {
	case err := <-done:
		if !errors.Is(err, context.DeadlineExceeded) {
			t.Fatalf("forceRefresh err = %v, want DeadlineExceeded", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("a hung S3 call blocked the watcher")
	}
}
