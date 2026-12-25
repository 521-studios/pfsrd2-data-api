package api

import (
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
)

// A schema version the entry doesn't have is served as the current one, and the
// header says so; a version that exists, or none, sends no header.
func TestVersionFallbackHeader(t *testing.T) {
	r := aliasRouter(t)
	const p = "/api/pfsrd2"
	post := `{"creature":{"name":"X","edition":"remastered","stat_block":{}},"template_game_id":"MonsterTemplates:22","template_version":"9.9"}`
	for _, tc := range []struct {
		url, body string
		want      []string
	}{
		{p + "/entries/Monsters:100/full", "", nil},
		{p + "/entries/Monsters:100/full?version=1.3", "", nil},
		{p + "/entries/Monsters:100/full?version=1.2", "", nil},
		{p + "/entries/Monsters:100/full?version=9.9", "", []string{"version=1.3"}},
		{p + "/templates/Monsters:100/apply/MonsterTemplates:22?monster_version=9.9&template_version=9.9", "",
			[]string{"monster_version=1.3", "template_version=1.0"}},
		{p + "/templates/apply", post, []string{"template_version=1.0"}},
		{p + "/creatures/Monsters:100/resolved?version=9.9", "", []string{"version=1.3"}},
		// The version is the creature's: a template never has it, and that is no fallback.
		{p + "/creatures/Monsters:100/resolved?version=1.2&template=MonsterTemplates:22", "", nil},
	} {
		method := http.MethodGet
		if tc.body != "" {
			method = http.MethodPost
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest(method, tc.url, strings.NewReader(tc.body)))
		if got := w.Header().Values("X-Version-Fallback"); w.Code != http.StatusOK || !slices.Equal(got, tc.want) {
			t.Errorf("%s: want 200 with %q, got %d with %q (%.200s)", tc.url, tc.want, w.Code, got, w.Body.String())
		}
	}
}
