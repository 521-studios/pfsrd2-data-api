package api

import (
	"bytes"
	"log/slog"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestVisitorKey(t *testing.T) {
	for ip, want := range map[string]string{
		"":                     "",
		"not an address":       "",
		"203.0.113.7":          "203.0.113.7",
		"::ffff:203.0.113.7":   "203.0.113.7",
		"2001:db8:1:2::1":      "2001:db8:1:2::/64",
		"2001:db8:1:2:a:b:c:d": "2001:db8:1:2::/64",
		"2001:db8:1:3::1":      "2001:db8:1:3::/64",
	} {
		if got := visitorKey(ip); got != want {
			t.Errorf("%q: got %q, want %q", ip, got, want)
		}
	}
}

func TestTally(t *testing.T) {
	var ta tally
	now := time.Date(2027, 1, 1, 12, 0, 59, 0, time.UTC)
	add := func(key string, want int) {
		t.Helper()
		if got := ta.add(key, 2, now); got != want {
			t.Errorf("%s: got %d, want %d", key, got, want)
		}
	}
	add("a", 2)
	add("a", 4)
	add("b", 2)
	for i := range maxVisitors - 2 {
		ta.add(strconv.Itoa(i), 1, now)
	}
	add("new", 0) // full
	add("a", 6)
	now = now.Add(time.Second)
	add("new", 2)
	add("a", 2)
}

func TestRequestLogHasVisitorTotal(t *testing.T) {
	setupTestDB(t)
	r := newTestRouter()
	var logged bytes.Buffer
	was := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logged, nil)))
	t.Cleanup(func() { slog.SetDefault(was) })
	if s := time.Now().Second(); s > 57 { // the calls have to fall in one minute
		time.Sleep(time.Duration(61-s) * time.Second)
	}
	for _, tc := range []struct{ method, path, ip, want string }{
		{"GET", "types", "2001:db8:1:2::1", " visitor_total=1\n"},
		{"POST", "templates/apply", "2001:db8:1:2:ffff::", " visitor_total=4\n"},
		{"GET", "templates/x/apply/y", "2001:db8:1:2::1", " visitor_total=7\n"},
		{"GET", "types", "2001:db8:1:3::1", " visitor_total=1\n"},
		{"GET", "types", "", ""},
	} {
		logged.Reset()
		req := httptest.NewRequest(tc.method, "/api/pfsrd2/"+tc.path, strings.NewReader("{}"))
		req.Header.Set("X-Forwarded-For", "198.51.100.9") // the caller can set this one
		if tc.ip != "" {
			req.Header.Set(viewerIPHeader, tc.ip)
		}
		r.ServeHTTP(httptest.NewRecorder(), req)
		got := logged.String()
		if !strings.Contains(got, "msg=request method="+tc.method+" path=/api/pfsrd2/"+tc.path+" status=") || !strings.Contains(got, " bytes=") || !strings.Contains(got, " duration=") || !strings.Contains(got, tc.want) || (tc.want == "" && strings.Contains(got, "visitor_total")) {
			t.Errorf("%s from %q: want %q in %s", tc.path, tc.ip, tc.want, got)
		}
		if strings.Contains(got, "2001:db8") || strings.Contains(got, "198.51") {
			t.Errorf("the log has an address: %s", got)
		}
	}
}
