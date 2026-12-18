package api

import (
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/521studios/pfsrd2-data-api/internal/db"
)

// Stat-block links carry {game-obj, aonid}, often without a game_id; this
// route resolves them. aonids are per game-obj, so the game-obj must scope it.
func TestGetEntriesByAonID(t *testing.T) {
	setupTestDB(t)
	r := newTestRouter()
	if _, err := db.Global().Exec(`
		INSERT INTO entries(game_id, aonid, game_obj, type, name, current_schema_version, base_path, s3_key) VALUES
			('frightened', 42, 'Conditions', 'conditions', 'Frightened', '1.0', 'c', 'json/conditions/1.0/c.json'),
			('fireball',   42, 'Spells',     'spells',     'Fireball',   '1.0', 's', 'json/spells/1.0/s.json'),
			('rep-b',     374, 'Traits',     'traits',     'Repeating',  '1.0', 't', 'json/traits/1.0/b.json'),
			('rep-a',     374, 'Traits',     'traits',     'Repeating',  '1.0', 't', 'json/traits/1.0/a.json');
		INSERT INTO entry_versions(game_id, schema_version, s3_key) VALUES
			('fireball', '1.0', 'json/spells/1.0/s.json')`); err != nil {
		t.Fatalf("seed: %v", err)
	}
	for _, tc := range []struct {
		url    string
		status int
		want   []string
		reject []string
	}{
		// game-obj picks the type: same aonid, different entity.
		{"/api/pfsrd2/entries/by-aonid/Spells/42", 200,
			[]string{`"entry":{`, `"game_id":"fireball"`, `"schema_version":"1.0"`}, []string{"frightened", "matches"}},
		{"/api/pfsrd2/entries/by-aonid/Conditions/42", 200, []string{`"game_id":"frightened"`}, []string{"fireball"}},
		{"/api/pfsrd2/entries/by-aonid/Traits/374", 200, []string{`"matches":[{"entry":{`, `"game_id":"rep-a"`, `"game_id":"rep-b"`}, nil},
		// game-obj is case-sensitive, as links carry it.
		{"/api/pfsrd2/entries/by-aonid/spells/42", 404, nil, nil},
		{"/api/pfsrd2/entries/by-aonid/Spells/999", 404, nil, nil},
		{"/api/pfsrd2/entries/by-aonid/Rules/42", 404, nil, nil},
		{"/api/pfsrd2/entries/by-aonid/Spells/abc", 400, nil, nil},
	} {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest("GET", tc.url, nil))
		body := w.Body.String()
		if w.Code != tc.status {
			t.Errorf("%s: status %d, want %d: %s", tc.url, w.Code, tc.status, body)
			continue
		}
		for _, s := range tc.want {
			if !strings.Contains(body, s) {
				t.Errorf("%s: missing %s in %s", tc.url, s, body)
			}
		}
		// Several matches come back in game_id order, not insertion order.
		if a, b := strings.Index(body, `"rep-a"`), strings.Index(body, `"rep-b"`); a > b {
			t.Errorf("%s: rep-b before rep-a: %s", tc.url, body)
		}
		for _, s := range tc.reject {
			if strings.Contains(body, s) {
				t.Errorf("%s: unexpected %s in %s", tc.url, s, body)
			}
		}
	}
}
