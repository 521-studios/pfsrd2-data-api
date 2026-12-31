package api

import (
	"bytes"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"

	"github.com/521studios/pfsrd2-data-api/internal/db"
)

// eid is the entry_id toEntryIDs gives the entry with row id n.
func eid(n int) string { return fmt.Sprintf("00000000-0000-4000-8000-%012d", n) }

// toEntryIDs rebuilds the test index in the entry_id shape of
// pfsrd2-automation/pfsrd2/indexer/schema.py, keeping its rows.
func toEntryIDs(t *testing.T) {
	t.Helper()
	const id = `(SELECT entry_id FROM entries WHERE game_id = o.`
	mustExec(t, db.Global(), `
		ALTER TABLE entries RENAME TO old_entries;
		CREATE TABLE entries (
			id INTEGER PRIMARY KEY, entry_id TEXT UNIQUE NOT NULL, game_id TEXT NOT NULL, aonid INTEGER, game_obj TEXT,
			type TEXT NOT NULL, name TEXT NOT NULL, current_schema_version TEXT NOT NULL,
			base_path TEXT NOT NULL, s3_key TEXT NOT NULL, level INTEGER,
			source TEXT, source_page INTEGER, edition TEXT, image_s3_key TEXT,
			attrs TEXT NOT NULL DEFAULT '{}', search_text TEXT NOT NULL DEFAULT '',
			indexed_at TEXT DEFAULT (datetime('now')));
		INSERT INTO entries SELECT id, printf('00000000-0000-4000-8000-%012d', id), game_id, aonid, game_obj, type, name,
			current_schema_version, base_path, s3_key, level, source, source_page, edition, image_s3_key, attrs, search_text, indexed_at
			FROM old_entries;
		ALTER TABLE entry_versions RENAME TO old_versions;
		CREATE TABLE entry_versions (id INTEGER PRIMARY KEY, entry_id TEXT NOT NULL, schema_version TEXT NOT NULL,
			s3_key TEXT NOT NULL, UNIQUE(entry_id, schema_version));
		INSERT INTO entry_versions SELECT id, `+id+`game_id), schema_version, s3_key FROM old_versions o;
		ALTER TABLE alternates RENAME TO old_alternates;
		CREATE TABLE alternates (entry_id TEXT NOT NULL, alternate_entry_id TEXT NOT NULL, alternate_type TEXT NOT NULL,
			PRIMARY KEY (entry_id, alternate_entry_id));
		INSERT INTO alternates SELECT `+id+`game_id), `+id+`alternate_game_id), alternate_type FROM old_alternates o;
		ALTER TABLE equivalents RENAME TO old_equivalents;
		CREATE TABLE equivalents (entry_id TEXT NOT NULL, equivalent_entry_id TEXT NOT NULL, equivalent_edition TEXT NOT NULL,
			PRIMARY KEY (entry_id, equivalent_entry_id));
		INSERT INTO equivalents SELECT `+id+`game_id), `+id+`equivalent_game_id), equivalent_edition FROM old_equivalents o;
		CREATE TABLE entry_aliases (alias TEXT, type TEXT, entry_id TEXT, kind TEXT, PRIMARY KEY (alias, type, entry_id));
		INSERT INTO entry_aliases SELECT game_id, type, entry_id, 'game_id' FROM entries;`)
}

func do(h http.Handler, method, url, body string) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(method, url, strings.NewReader(body)))
	return w
}

const retiredID, mergedID, mergedGoneID = "dead0000-0000-4000-8000-000000000000", "aaaa0000-0000-4000-8000-000000000000", "bbbb0000-0000-4000-8000-000000000000"

// entryIDRouter is aliasRouter on an entry_id index, plus a feat and a spell
// that share a game_id (rows 901 and 902), and retired and merged entries.
func entryIDRouter(t *testing.T) http.Handler {
	t.Helper()
	r := aliasRouter(t)
	toEntryIDs(t)
	mustExec(t, db.Global(), `
		INSERT INTO entry_aliases SELECT o.alias, e.type, e.entry_id, 'moved' FROM game_id_aliases o JOIN entries e USING (game_id);
		DROP TABLE game_id_aliases;
		INSERT INTO entries(id, entry_id, game_id, aonid, game_obj, type, name, current_schema_version, base_path, s3_key) VALUES
			(901, '`+eid(901)+`', 'shared', 7, 'Feats', 'feats', 'Shared Feat', '1.0', 'f', 'json/feats/1.0/b/f.json'),
			(902, '`+eid(902)+`', 'shared', 8, 'Spells', 'spells', 'Shared Spell', '1.0', 's', 'json/spells/1.0/b/s.json');
		INSERT INTO entry_versions(entry_id, schema_version, s3_key) VALUES
			('`+eid(901)+`', '0.9', 'json/feats/0.9/b/f.json'), ('`+eid(902)+`', '0.9', 'json/spells/0.9/b/s.json');
		INSERT INTO entry_aliases VALUES
			('shared', 'feats', '`+eid(901)+`', 'game_id'), ('shared', 'spells', '`+eid(902)+`', 'game_id'),
			-- The feat was once an action, so ?type=actions finds it under its old id.
			('moved', 'actions', '`+eid(901)+`', 'moved'),
			('twotypes', 'actions', '`+eid(901)+`', 'moved'), ('twotypes', 'feats', '`+eid(901)+`', 'moved'),
			('`+retiredID+`', 'feats', '`+retiredID+`', 'retired'), ('lastgone', 'feats', '`+retiredID+`', 'retired'),
			('`+mergedID+`', 'actions', '`+eid(902)+`', 'merged'), ('`+mergedGoneID+`', 'feats', '`+retiredID+`', 'merged'),
			-- A live entry wins over a gone one that sorts later.
			('half', 'weapons', '`+retiredID+`', 'retired'), ('half', 'feats', '`+eid(901)+`', 'moved');`)
	return r
}

func rowID(t *testing.T, gameID string) string {
	t.Helper()
	var id string
	if err := db.Global().QueryRow(`SELECT entry_id FROM entries WHERE game_id = ?`, gameID).Scan(&id); err != nil {
		t.Fatalf("entry_id of %s: %v", gameID, err)
	}
	return id
}

func TestEntryLookupByAnyID(t *testing.T) {
	r := entryIDRouter(t)
	for _, tc := range []struct {
		id     string // path after /entries/
		status int
		want   string // entry_id served
		alias  bool
	}{
		{eid(901), 200, eid(901), false},
		{eid(901) + "?type=spells", 200, eid(901), false}, // an entry_id needs no type
		{"shared", 409, "", false},
		{"shared?type=feats", 200, eid(901), true},
		{"shared?type=spells", 200, eid(902), true},
		{"shared?type=monsters", 404, "", false},
		{"moved", 200, eid(901), true},
		{"moved?type=actions", 200, eid(901), true},
		{"moved?type=feats", 404, "", false}, // it was never a feat under that id
		{"half", 200, eid(901), true},
		{mergedID, 200, eid(902), true},
		{mergedID + "?type=spells", 200, eid(902), true},
		{mergedGoneID, 410, "", false},
		{retiredID, 410, "", false},
		{"lastgone", 410, "", false},
		{"nope", 404, "", false},
		{eid(999), 404, "", false},
	} {
		w := do(r, "GET", "/api/pfsrd2/entries/"+tc.id, "")
		var body struct {
			Entry    db.Entry
			Versions []db.EntryVersion
		}
		_ = json.Unmarshal(w.Body.Bytes(), &body)
		if w.Code != tc.status || body.Entry.EntryID != tc.want {
			t.Errorf("%s: got %d entry %q, want %d %q", tc.id, w.Code, body.Entry.EntryID, tc.status, tc.want)
			continue
		}
		dep, link := "", ""
		if tc.alias {
			dep, link = "true", "</api/pfsrd2/entries/"+tc.want+`>; rel="canonical"`
		}
		if w.Header().Get("Deprecation") != dep || w.Header().Get("Link") != link {
			t.Errorf("%s: headers %q %q, want %q %q", tc.id, w.Header().Get("Deprecation"), w.Header().Get("Link"), dep, link)
		}
		if tc.status == 200 {
			// Versions never mix the types that share the game_id.
			if len(body.Versions) != 1 || !strings.Contains(body.Versions[0].S3Key, "/"+body.Entry.Type+"/") ||
				body.Versions[0].EntryID != tc.want || body.Versions[0].GameID != "shared" {
				t.Errorf("%s: versions %+v", tc.id, body.Versions)
			}
		}
	}
}

// A game_id that several entries share is a 409 on every route that takes an id, wherever the id is, naming the entries.
func TestSharedGameIDWithoutTypeIsAConflict(t *testing.T) {
	r := entryIDRouter(t)
	want := `"candidates":[{"entry_id":"` + eid(902) + `","type":"spells","name":"Shared Spell"},{"entry_id":"` + eid(901) + `","type":"feats","name":"Shared Feat"}]`
	for _, tc := range []struct{ method, url, body, want string }{
		{"GET", "entries/shared", "", want},
		{"GET", "entries/shared/full", "", want},
		{"GET", "entries/shared/eligible", "", want},
		{"GET", "entries/shared/apply/pot", "", want},
		{"GET", "entries/rap/apply/shared", "", want},
		{"GET", "creatures/shared/resolved", "", want},
		{"GET", "creatures/Monsters:100/resolved?template=shared", "", `"error":"template shared: several entries share this id"`},
		{"GET", "templates/shared/apply/MonsterTemplates:22", "", want},
		{"GET", "templates/Monsters:100/apply/shared", "", want},
		{"POST", "templates/apply", `{"creature":{"stat_block":{}},"template_game_id":"shared"}`, want},
	} {
		w := do(r, tc.method, "/api/pfsrd2/"+tc.url, tc.body)
		if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), tc.want) || w.Header().Get("Content-Type") != "application/json" {
			t.Errorf("%s: want 409 with %s, got %d %s", tc.url, tc.want, w.Code, w.Body)
		}
	}
}

// A spell swap can only mean the spell, so a game_id a feat shares with it still works.
func TestSpellSwapToSharedGameIDTakesTheSpell(t *testing.T) {
	entryIDRouter(t)
	r := NewRouter(Config{JSTemplates: true, CompareTemplates: true, S3Client: &mockS3{objects: map[string][]byte{
		"json/spells/1.0/b/s.json": []byte(`{"name":"Shared Spell","aonid":8,"spell":{"rank":1,"traits":[{"name":"Air"}]}}`),
	}}})
	w := httptest.NewRecorder()
	r.ServeHTTP(w, swapRequest(t, "shared"))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"name":"shared spell"`) {
		t.Errorf("got %d %s", w.Code, w.Body)
	}

	// Two spells with one game_id: a bad selection, not a server error.
	mustExec(t, db.Global(), `UPDATE entries SET type = 'spells' WHERE game_id = 'shared'; UPDATE entry_aliases SET type = 'spells' WHERE alias = 'shared'`)
	w = httptest.NewRecorder()
	r.ServeHTTP(w, swapRequest(t, "shared"))
	if w.Code != http.StatusBadRequest {
		t.Errorf("two spells: got %d %s", w.Code, w.Body)
	}
}

// Every id route takes a game_id, an older alias and an entry_id, on an
// entry_id index too, and names entries by both ids.
func TestEveryRouteOnEntryIDIndex(t *testing.T) {
	r := entryIDRouter(t)
	dragon, elite, rap, pot := rowID(t, "Monsters:100"), rowID(t, "MonsterTemplates:22"), rowID(t, "rap"), rowID(t, "pot")
	dragonRef := `"entry_id":"` + dragon + `","game_id":"Monsters:100"`
	eliteRef := `"templates":[{"entry_id":"` + elite + `","game_id":"MonsterTemplates:22"`
	rapRef := `"item":{"entry_id":"` + rap + `","game_id":"rap"`
	for _, ids := range []struct{ dragon, elite, legacyElite, rap, pot string }{
		{dragon, elite, rowID(t, "MonsterTemplates:1"), rap, pot},
		{"Monsters:100", "MonsterTemplates:22", "MonsterTemplates:1", "rap", "pot"},
		{"Monsters:OLD", "MonsterTemplates:OLD", "MonsterTemplates:OLDLEG", "oldrap", "oldpot"},
	} {
		for _, tc := range []struct{ url, want string }{
			{"entries/" + ids.dragon, dragonRef},
			{"entries/" + ids.dragon + "/full?version=1.2", `"name":"Dragon v1.2"`},
			{"creatures/" + ids.dragon + "/resolved?template=" + ids.elite, dragonRef},
			{"creatures/" + ids.dragon + "/resolved?template=" + ids.elite, eliteRef},
			{"creatures/" + ids.dragon + "/resolved?template=" + ids.legacyElite, eliteRef}, // edition alternate
			{"templates/" + ids.dragon + "/apply/" + ids.elite + "?monster_version=1.2", "Dragon v1.2"},
			{"entries/" + ids.rap + "/apply/" + ids.pot + "?grade=2", `"applied":"Weapon Potency (+1)"`},
			{"entries/" + ids.rap + "/eligible", rapRef},
			{"entries/" + ids.rap + "/eligible", `"fundamental":[{"entry_id":"` + pot + `","game_id":"pot"`},
		} {
			if w := do(r, "GET", "/api/pfsrd2/"+tc.url, ""); w.Code != 200 || !strings.Contains(w.Body.String(), tc.want) {
				t.Errorf("%s: want 200 containing %s, got %d %.300s", tc.url, tc.want, w.Code, w.Body.String())
			}
		}
	}
	for _, url := range []string{
		"entries/rap/apply/" + retiredID, "templates/Monsters:100/apply/" + retiredID,
		"creatures/Monsters:100/resolved?template=" + retiredID, "entries/" + retiredID + "/full",
	} {
		if w := do(r, "GET", "/api/pfsrd2/"+url, ""); w.Code != http.StatusGone {
			t.Errorf("%s: want 410, got %d %s", url, w.Code, w.Body)
		}
	}
}

// The search routes on an entry_id index answer as they do on a game_id one,
// apart from the added entry_ids.
func TestSearchRoutesMatchAcrossIndexShapes(t *testing.T) {
	setupTestDB(t)
	r := newTestRouter()
	seedEquivalencePair(t, db.Global())
	mustExec(t, db.Global(), `
		CREATE TABLE entry_sources (game_id TEXT, source TEXT);
		INSERT INTO entry_sources VALUES ('Monsters:100', 'Reprint Book');
		CREATE TABLE entry_variants (game_id TEXT, name TEXT);
		INSERT INTO entry_variants VALUES ('Monsters:200', 'Orc Brute (Zealous)');
		INSERT INTO entry_versions(game_id, schema_version, s3_key) VALUES ('Monsters:200', '7.7', 'k');
		INSERT INTO entries_fts(entries_fts) VALUES('rebuild');
		INSERT INTO entries_trigram(entries_trigram) VALUES('rebuild')`)
	urls := []string{
		"search?q=dragon", "search?source=Reprint+Book", "monsters?applicable_to=remastered",
		"search?type=monster_templates&type=monster_families&applicable_to=remastered",
		"search/suggest?q=orc", "search/suggest?q=orc&version=7.7", "search/suggest/unified?q=orc",
		"search/suggest/unified?q=orc&version=7.7", "search/suggest/unified?q=kobold", "search/suggest/unified?q=zealous",
	}
	before := map[string]string{}
	for _, u := range urls {
		w := do(r, "GET", "/api/pfsrd2/"+u, "")
		if w.Code != 200 || !strings.Contains(w.Body.String(), `"game_id"`) {
			t.Fatalf("%s: got %d %s", u, w.Code, w.Body)
		}
		before[u] = w.Body.String()
	}
	toEntryIDs(t)
	mustExec(t, db.Global(), `
		ALTER TABLE entry_sources RENAME COLUMN game_id TO entry_id;
		UPDATE entry_sources SET entry_id = (SELECT e.entry_id FROM entries e WHERE e.game_id = entry_sources.entry_id);
		ALTER TABLE entry_variants RENAME COLUMN game_id TO entry_id;
		UPDATE entry_variants SET entry_id = (SELECT e.entry_id FROM entries e WHERE e.game_id = entry_variants.entry_id)`)
	entryID := regexp.MustCompile(`"entry_id":"[^"]+",`)
	for _, u := range urls {
		after := do(r, "GET", "/api/pfsrd2/"+u, "").Body.String()
		if n := strings.Count(after, `"game_id"`); len(entryID.FindAllString(after, -1)) != n {
			t.Errorf("%s: want an entry_id beside each of %d game_ids: %s", u, n, after)
		}
		if got := entryID.ReplaceAllString(after, ""); got != before[u] {
			t.Errorf("%s:\n game_id index %s\nentry_id index %s", u, before[u], got)
		}
	}
}

// The typeahead lists each of the entries that share a game_id.
func TestUnifiedSuggestKeepsSharedGameID(t *testing.T) {
	r := entryIDRouter(t)
	mustExec(t, db.Global(), `
		INSERT INTO entries_fts(entries_fts) VALUES('rebuild');
		INSERT INTO entries_trigram(entries_trigram) VALUES('rebuild')`)
	w := do(r, "GET", "/api/pfsrd2/search/suggest/unified?q=shared", "")
	for _, want := range []string{eid(901), eid(902)} {
		if !strings.Contains(w.Body.String(), want) {
			t.Errorf("want %s in %d %s", want, w.Code, w.Body)
		}
	}
}

func TestSpellSwapToRetiredSpellIsBadRequest(t *testing.T) {
	w := httptest.NewRecorder()
	entryIDRouter(t).ServeHTTP(w, swapRequest(t, retiredID))
	if w.Code != http.StatusBadRequest {
		t.Errorf("want 400, got %d %s", w.Code, w.Body)
	}
}

func TestResolveRefs(t *testing.T) {
	r := entryIDRouter(t)
	mustExec(t, db.Global(), `UPDATE entries SET level = 0 WHERE entry_id = '`+eid(901)+`'`)
	dragon, feat := `"entry_id":"`+rowID(t, "Monsters:100")+`","name":"Adult Red Dragon","level":14`, `"entry_id":"`+eid(901)+`","name":"Shared Feat","level":0`
	w := do(r, "POST", "/api/pfsrd2/resolve", `{"refs":[{"game_id":"Monsters:100"},{"game_id":"shared"},
		{"game_id":"shared","type":"feats"},{"game_id":"nope"},{"game_id":"lastgone"},{"game_id":"half"},{"game_id":"twotypes"}]}`)
	want := `[{"game_id":"Monsters:100",` + dragon + `},` +
		`{"game_id":"shared","entry_id":null,"candidates":[{"entry_id":"` + eid(902) + `","type":"spells","name":"Shared Spell"},` +
		`{"entry_id":"` + eid(901) + `","type":"feats","name":"Shared Feat"}]},` +
		`{"game_id":"shared","type":"feats",` + feat + `},` +
		`{"game_id":"nope","entry_id":null},{"game_id":"lastgone","entry_id":null,"gone":true},` +
		`{"game_id":"half",` + feat + `},{"game_id":"twotypes",` + feat + `}]`
	if got := strings.TrimSpace(w.Body.String()); w.Code != 200 || got != want {
		t.Errorf("got %d %s\nwant %s", w.Code, got, want)
	}
	spell := `"entry_id":"` + eid(902) + `","name":"Shared Spell"` // it has no level
	for _, tc := range []struct{ ref, want string }{
		{`{"entry_id":"` + eid(902) + `"}`, `{"game_id":"",` + spell + `}`},
		{`{"entry_id":"` + eid(902) + `","game_id":"half","type":"feats"}`, `{"game_id":"half","type":"feats",` + spell + `}`}, // entry_id wins
		{`{"entry_id":"` + mergedID + `"}`, `{"game_id":"",` + spell + `}`},
		{`{"entry_id":"` + eid(999) + `","game_id":"half"}`, `{"game_id":"half",` + feat + `}`},
		{`{"entry_id":"` + retiredID + `","game_id":"half"}`, `{"game_id":"half",` + feat + `}`},
		{`{"entry_id":"` + retiredID + `","game_id":"shared","type":"spells"}`, `{"game_id":"shared","type":"spells",` + spell + `}`},
		{`{"entry_id":"` + retiredID + `","game_id":"nope"}`, `{"game_id":"nope","entry_id":null,"gone":true}`},
		{`{"entry_id":"` + retiredID + `"}`, `{"game_id":"","entry_id":null,"gone":true}`},
		{`{"entry_id":"` + eid(999) + `"}`, `{"game_id":"","entry_id":null}`},
		{`{"entry_id":"shared"}`, `{"game_id":"","entry_id":null,"candidates":[{` + `"entry_id":"` + eid(902) + `","type":"spells","name":"Shared Spell"},` +
			`{"entry_id":"` + eid(901) + `","type":"feats","name":"Shared Feat"}]}`},
		{`{"entry_id":"shared","type":"feats"}`, `{"game_id":"","type":"feats",` + feat + `}`},
		{`{}`, `{"game_id":"","entry_id":null}`},
	} {
		w := do(r, "POST", "/api/pfsrd2/resolve", `{"refs":[`+tc.ref+`]}`)
		if got := strings.TrimSpace(w.Body.String()); w.Code != 200 || got != "["+tc.want+"]" {
			t.Errorf("%s: got %d %s\nwant [%s]", tc.ref, w.Code, got, tc.want)
		}
	}
	refs := func(n int) string {
		return `{"refs":[` + strings.TrimSuffix(strings.Repeat(`{"game_id":"x"},`, n), ",") + `]}`
	}
	for _, tc := range []struct {
		body   string
		status int
	}{{refs(500), 200}, {refs(501), 400}, {`{"refs":`, 400}, {`{}`, 200}} {
		if w := do(r, "POST", "/api/pfsrd2/resolve", tc.body); w.Code != tc.status {
			t.Errorf("%.30s: want %d, got %d", tc.body, tc.status, w.Code)
		}
	}
}

// On an index without entry ids, /resolve refuses rather than answer null, and
// nothing is deprecated.
func TestEntryIDsAbsent(t *testing.T) {
	r := aliasRouter(t)
	if w := do(r, "POST", "/api/pfsrd2/resolve", `{"refs":[{"game_id":"Monsters:100"}]}`); w.Code != http.StatusServiceUnavailable {
		t.Errorf("resolve: want 503, got %d %s", w.Code, w.Body)
	}
	w := do(r, "GET", "/api/pfsrd2/entries/Monsters:OLD?type=monsters", "")
	if w.Code != 200 || w.Header().Get("Deprecation") != "" || strings.Contains(w.Body.String(), "entry_id") {
		t.Errorf("got %d, headers %v, %s", w.Code, w.Header(), w.Body)
	}
}

// A template named by its entry_id is applied as picked; one named by game_id alone, or reached by
// falling back to it, is swapped for its counterpart in the creature's edition (jkgv).
func TestTemplateEntryIDIsAnExactPick(t *testing.T) {
	setupTestDB(t)
	toEntryIDs(t)
	tmpl := func(text string) []byte {
		return fmt.Appendf(nil, `{"name":"Elite","monster_template":{"changes":[{"change_category":"traits","text":%q,"effects":[
			{"operation":"add_item","target":"$.creature_type.traits","item":{"name":"Elite"}}]}]}}`, text)
	}
	router := newTestRouterWithS3(&mockS3{objects: map[string][]byte{
		"json/monster_templates/1.0/monster_core/elite.json": tmpl("remastered rules"),
		"json/monster_templates/1.0/bestiary/elite.json":     tmpl("legacy rules"),
	}})
	legacy, remastered := rowID(t, "MonsterTemplates:1"), rowID(t, "MonsterTemplates:22")
	for _, tc := range []struct{ name, edition, ids, want string }{
		{"legacy entry on a remastered creature", "remastered", `"template_entry_id":"` + legacy + `"`, "legacy rules"},
		{"remastered entry on a legacy creature", "legacy", `"template_entry_id":"` + remastered + `"`, "remastered rules"},
		{"entry id beside its game id", "remastered", `"template_entry_id":"` + legacy + `","template_game_id":"MonsterTemplates:1"`, "legacy rules"},
		{"game id alone", "remastered", `"template_game_id":"MonsterTemplates:1"`, "remastered rules"},
		{"entry id sent as the game id", "remastered", `"template_game_id":"` + legacy + `"`, "remastered rules"},
		{"unknown entry id falls back", "remastered", `"template_entry_id":"` + eid(999) + `","template_game_id":"MonsterTemplates:1"`, "remastered rules"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			w := do(router, "POST", "/api/pfsrd2/templates/apply",
				`{"creature":{"name":"X","edition":"`+tc.edition+`","stat_block":{"creature_type":{"traits":[]}}},`+tc.ids+`}`)
			if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), tc.want) {
				t.Errorf("want 200 with %q, got %d: %s", tc.want, w.Code, w.Body)
			}
		})
	}
}

// The terraform metric filter matches this log line.
func TestAliasLookupIsLogged(t *testing.T) {
	r := entryIDRouter(t)
	var buf bytes.Buffer
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&buf, nil)))
	defer slog.SetDefault(old)
	for _, tc := range []struct {
		header, value, id, want string
	}{
		{"Origin", "https://eb.example", "Monsters:OLD", "caller=https://eb.example"},
		{"Referer", "https://lr.example/games/1?x=2", "Monsters:100", "caller=https://lr.example "},
		{"User-Agent", "lets-roll/1", "Monsters:100", "caller=lets-roll/1"},
		{"X-None", "", "Monsters:100", "caller=unknown"},
		{"Origin", "https://eb.example", rowID(t, "Monsters:100"), ""},
	} {
		buf.Reset()
		req := httptest.NewRequest("GET", "/api/pfsrd2/entries/"+tc.id, nil)
		req.Header.Set(tc.header, tc.value)
		r.ServeHTTP(httptest.NewRecorder(), req)
		logged := strings.Contains(buf.String(), "alias lookup")
		if logged != (tc.want != "") || !strings.Contains(buf.String(), tc.want) {
			t.Errorf("%s %s: want %q in log, got %s", tc.header, tc.id, tc.want, buf.String())
		}
	}
}

// A template apply takes an entry_id beside each game_id: the entry_id wins, and the
// game_id serves when the entry_id names nothing or a retired entry. Both engines agree.
func TestTemplateApplyTakesEntryIDs(t *testing.T) {
	setupTestDB(t)
	insertEntry(t, "gust", "spells", "Gust of Wind", "gust.json", "remastered", `{}`)
	insertEntry(t, "breeze", "spells", "Breeze", "breeze.json", "remastered", `{}`)
	insertEntry(t, "air", "monster_templates", "Air", "air.json", "remastered", `{}`)
	insertEntry(t, "wind", "monster_templates", "Wind", "wind.json", "remastered", `{}`)
	toEntryIDs(t)
	mustExec(t, db.Global(), `INSERT INTO entry_aliases VALUES ('`+eid(998)+`', 'spells', '`+eid(998)+`', 'retired')`)
	spell := func(name string) []byte {
		return fmt.Appendf(nil, `{"name":%q,"aonid":1,"spell":{"rank":1,"traits":[{"name":"Air"}]}}`, name)
	}
	tmpl := func(name string) []byte {
		return fmt.Appendf(nil, `{"name":%q,"monster_template":{"changes":[{"change_category":"spells","text":%[1]q,"effects":[
			{"operation":"select","target":"$.offense.offensive_actions[*].spells.spell_list[*].spells",
			 "selection":{"type":"select","action":"replace","constraint":"air"}}]}]}}`, name)
	}
	router := NewRouter(Config{JSTemplates: true, CompareTemplates: true, S3Client: &mockS3{objects: map[string][]byte{
		"gust.json": spell("Gust of Wind"), "breeze.json": spell("Breeze"), "air.json": tmpl("Air"), "wind.json": tmpl("Wind"),
	}}})
	gust, breeze, air, wind := rowID(t, "gust"), rowID(t, "breeze"), rowID(t, "air"), rowID(t, "wind")

	for _, tc := range []struct {
		name, tmplIDs, spellIDs string
		code                    int
		want                    []string
	}{
		{"entry ids alone", `"template_entry_id":"` + air + `"`, `"replacement_entry_id":"` + gust + `"`, 200, []string{`"Air"`, `"gust of wind"`}},
		{"the entry id wins", `"template_entry_id":"` + wind + `","template_game_id":"air"`,
			`"replacement_entry_id":"` + breeze + `","replacement_game_id":"gust"`, 200, []string{`"Wind"`, `"breeze"`}},
		{"unknown entry ids fall back", `"template_entry_id":"` + eid(999) + `","template_game_id":"air"`,
			`"replacement_entry_id":"` + eid(999) + `","replacement_game_id":"gust"`, 200, []string{`"Air"`, `"gust of wind"`}},
		{"retired entry ids fall back", `"template_entry_id":"` + eid(998) + `","template_game_id":"air"`,
			`"replacement_entry_id":"` + eid(998) + `","replacement_game_id":"gust"`, 200, []string{`"Air"`, `"gust of wind"`}},
		{"unknown template", `"template_entry_id":"` + eid(999) + `"`, `"replacement_game_id":"gust"`, 404, nil},
		{"unknown spell", `"template_game_id":"air"`, `"replacement_entry_id":"` + eid(999) + `"`, 400, []string{"not found"}},
		{"no spell id", `"template_game_id":"air"`, `"x":1`, 400, []string{"replacement_entry_id or replacement_game_id"}},
		{"no template id", `"x":1`, `"replacement_game_id":"gust"`, 400, []string{"template_entry_id"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			logs := captureLogs(t)
			w := httptest.NewRecorder()
			router.ServeHTTP(w, httptest.NewRequest("POST", "/api/pfsrd2/templates/apply", strings.NewReader(
				`{"creature":{"name":"Sylph","edition":"remastered","stat_block":{"offense":{"offensive_actions":[{"spells":{"spell_list":[
					{"level":1,"spells":[{"name":"fear"}]}]}}]}}},`+tc.tmplIDs+`,
				"selections":[{"id":"c0/e0","spell_swaps":[{"from":"fear",`+tc.spellIDs+`}]}]}`)))
			if w.Code != tc.code {
				t.Fatalf("code %d, want %d: %s", w.Code, tc.code, w.Body)
			}
			for _, s := range tc.want {
				if !strings.Contains(w.Body.String(), s) {
					t.Errorf("no %s in %s", s, w.Body)
				}
			}
			if tc.code == 200 && !strings.Contains(logs.String(), "template engines match") || strings.Contains(logs.String(), "template engines differ") {
				t.Errorf("the engines disagree: %s", logs)
			}
		})
	}
}

func TestSearchPairsRoute(t *testing.T) {
	setupTestDB(t)
	r := newTestRouter()
	const url = "/api/pfsrd2/search?"
	if w := do(r, "GET", url+"q=orc&pairs=true", ""); w.Code != http.StatusServiceUnavailable {
		t.Errorf("an index without entry ids: got %d, want 503", w.Code)
	}
	toEntryIDs(t)

	w := do(r, "GET", url+"q=orc+brute&pairs=true&counts=monsters,npcs&counts=feats&level_min=1&limit=100", "")
	var got struct {
		Total   int
		Counts  map[string]int
		Results []struct {
			Name       string
			Fits       *bool
			Alternates []map[string]any
		}
	}
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil || w.Code != http.StatusOK {
		t.Fatalf("%d %s: %v", w.Code, w.Body, err)
	}
	if got.Total != 1 || len(got.Results) != 1 || got.Results[0].Name != "Orc Scrapper" || got.Results[0].Fits != nil || len(got.Results[0].Alternates) != 1 {
		t.Fatalf("want Orc Scrapper with Orc Brute under it: %s", w.Body)
	}
	alt := got.Results[0].Alternates[0]
	if alt["name"] != "Orc Brute" || alt["source"] != "Bestiary" || alt["attrs"] == nil || alt["fits"] != false {
		t.Errorf("the alternate must be a full row that doesn't fit: %v", alt)
	}
	if fmt.Sprint(got.Counts) != "map[feats:0 monsters,npcs:1]" {
		t.Errorf("counts = %v", got.Counts)
	}
	// The default is as before: both editions, each with the short form of the other.
	if w := do(r, "GET", url+"q=orc&level_min=0&level_max=0", ""); !strings.Contains(w.Body.String(), `"total":1`) || !strings.Contains(w.Body.String(), `"alternates":[{"entry_id"`) {
		t.Errorf("without pairs: %s", w.Body)
	}

	for _, q := range []string{"pairs=yes", "pairs=1&edition=legacy", "pairs=1&applicable_to=legacy", "pairs=1&limit=101", "counts=feats",
		"pairs=1&counts=", "pairs=1&counts=feats,", "pairs=1&counts=feats,spells&counts=spells", "level_min=x", "pairs=1&level_max=1.5"} {
		if w := do(r, "GET", url+q, ""); w.Code != http.StatusBadRequest {
			t.Errorf("%s: got %d %s, want 400", q, w.Code, w.Body)
		}
	}
}
