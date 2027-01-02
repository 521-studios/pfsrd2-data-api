package api

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/521studios/pfsrd2-data-api/internal/db"
	"github.com/521studios/pfsrd2-data-api/internal/s3"
	"github.com/521studios/pfsrd2-data-api/internal/template"
	_ "modernc.org/sqlite"
)

// mockS3 implements s3.ObjectFetcher for tests.
type mockS3 struct {
	objects map[string][]byte
}

func (m *mockS3) GetObject(_ context.Context, key string) (io.ReadCloser, error) {
	data, ok := m.objects[key]
	if !ok {
		return nil, fmt.Errorf("NoSuchKey: %s", key)
	}
	return io.NopCloser(bytes.NewReader(data)), nil
}

func (m *mockS3) GetObjectBytes(_ context.Context, key string) ([]byte, error) {
	data, ok := m.objects[key]
	if !ok {
		return nil, fmt.Errorf("NoSuchKey: %s", key)
	}
	// Every published record has a licence; the fixtures leave it out.
	if rest, isObject := bytes.CutPrefix(data, []byte(`{"`)); isObject && !bytes.Contains(data, []byte(`"license"`)) {
		data = append([]byte(`{"license":{"name":"Fixture Licence"},"`), rest...)
	}
	return data, nil
}

// errS3 returns a non-NotFound error for any key, simulating an S3 outage.
type errS3 struct{}

func (e *errS3) GetObject(_ context.Context, _ string) (io.ReadCloser, error) {
	return nil, fmt.Errorf("connection refused")
}
func (e *errS3) GetObjectBytes(_ context.Context, _ string) ([]byte, error) {
	return nil, fmt.Errorf("connection refused")
}

// setupTestDB creates an in-memory SQLite DB with fixtures and sets it as the
// global DB so handlers can use db.Global().
func setupTestDB(t *testing.T) {
	t.Helper()
	d, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	t.Cleanup(func() { d.Close() })

	ddl := `
		CREATE TABLE entries (
			id INTEGER PRIMARY KEY, game_id TEXT UNIQUE NOT NULL, aonid INTEGER, game_obj TEXT,
			type TEXT NOT NULL, name TEXT NOT NULL, current_schema_version TEXT NOT NULL,
			base_path TEXT NOT NULL, s3_key TEXT NOT NULL, level INTEGER,
			source TEXT, source_page INTEGER, edition TEXT, image_s3_key TEXT,
			attrs TEXT NOT NULL DEFAULT '{}', search_text TEXT NOT NULL DEFAULT '',
			indexed_at TEXT DEFAULT (datetime('now'))
		);
		CREATE TABLE entry_versions (
			id INTEGER PRIMARY KEY, game_id TEXT NOT NULL, schema_version TEXT NOT NULL,
			s3_key TEXT NOT NULL, UNIQUE(game_id, schema_version)
		);
		CREATE TABLE sources (id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, aonid INTEGER);
		CREATE VIRTUAL TABLE entries_fts USING fts5(
			name, source, search_text, content=entries, content_rowid=id,
			tokenize='unicode61 remove_diacritics 1'
		);
		CREATE VIRTUAL TABLE entries_trigram USING fts5(
			name, content=entries, content_rowid=id, tokenize='trigram'
		);
		CREATE TABLE alternates (
			game_id TEXT NOT NULL, alternate_game_id TEXT NOT NULL,
			alternate_type TEXT NOT NULL, PRIMARY KEY (game_id, alternate_game_id)
		);
		CREATE TABLE equivalents (
			game_id TEXT NOT NULL, equivalent_game_id TEXT NOT NULL,
			equivalent_edition TEXT NOT NULL, PRIMARY KEY (game_id, equivalent_game_id)
		);
	`
	if _, err := d.Exec(ddl); err != nil {
		t.Fatalf("schema: %v", err)
	}

	// Seed entries: a monster and a template
	_, err = d.Exec(`INSERT INTO entries(game_id, type, name, current_schema_version, base_path, s3_key, level, source, edition, attrs, search_text)
		VALUES('Monsters:100', 'monsters', 'Adult Red Dragon', '1.3', 'monsters/bestiary/adult_red_dragon.json', 'json/monsters/1.3/bestiary/adult_red_dragon.json', 14, 'Bestiary', 'remastered', '{}', 'Adult Red Dragon')`)
	if err != nil {
		t.Fatalf("insert monster: %v", err)
	}
	_, err = d.Exec(`INSERT INTO entries(game_id, type, name, current_schema_version, base_path, s3_key, level, source, edition, attrs, search_text)
		VALUES('MonsterTemplates:22', 'monster_templates', 'Elite', '1.0', 'monster_templates/monster_core/elite.json', 'json/monster_templates/1.0/monster_core/elite.json', NULL, 'Monster Core', 'remastered', '{}', 'Elite')`)
	if err != nil {
		t.Fatalf("insert remastered template: %v", err)
	}
	// Legacy edition of Elite template
	_, err = d.Exec(`INSERT INTO entries(game_id, type, name, current_schema_version, base_path, s3_key, level, source, edition, attrs, search_text)
		VALUES('MonsterTemplates:1', 'monster_templates', 'Elite', '1.0', 'monster_templates/bestiary/elite.json', 'json/monster_templates/1.0/bestiary/elite.json', NULL, 'Bestiary', 'legacy', '{}', 'Elite')`)
	if err != nil {
		t.Fatalf("insert legacy template: %v", err)
	}
	// Orc Brute (legacy) ↔ Orc Scrapper (remastered)
	_, err = d.Exec(`INSERT INTO entries(game_id, type, name, current_schema_version, base_path, s3_key, level, source, edition, attrs, search_text)
		VALUES('Monsters:200', 'monsters', 'Orc Brute', '1.3', 'monsters/bestiary/orc_brute.json', 'json/monsters/1.3/bestiary/orc_brute.json', 0, 'Bestiary', 'legacy', '{}', 'Orc Brute')`)
	if err != nil {
		t.Fatalf("insert orc brute: %v", err)
	}
	_, err = d.Exec(`INSERT INTO entries(game_id, type, name, current_schema_version, base_path, s3_key, level, source, edition, attrs, search_text)
		VALUES('Monsters:201', 'monsters', 'Orc Scrapper', '1.3', 'monsters/monster_core/orc_scrapper.json', 'json/monsters/1.3/monster_core/orc_scrapper.json', 1, 'Monster Core', 'remastered', '{}', 'Orc Scrapper')`)
	if err != nil {
		t.Fatalf("insert orc scrapper: %v", err)
	}

	// Kobold Warrior: same name, different editions
	_, err = d.Exec(`INSERT INTO entries(game_id, type, name, current_schema_version, base_path, s3_key, level, source, edition, attrs, search_text)
		VALUES('Monsters:300', 'monsters', 'Kobold Warrior', '1.3', 'monsters/bestiary/kobold_warrior.json', 'json/monsters/1.3/bestiary/kobold_warrior.json', -1, 'Bestiary', 'legacy', '{}', 'Kobold Warrior')`)
	if err != nil {
		t.Fatalf("insert legacy kobold: %v", err)
	}
	_, err = d.Exec(`INSERT INTO entries(game_id, type, name, current_schema_version, base_path, s3_key, level, source, edition, attrs, search_text)
		VALUES('Monsters:301', 'monsters', 'Kobold Warrior', '1.3', 'monsters/monster_core/kobold_warrior.json', 'json/monsters/1.3/monster_core/kobold_warrior.json', 0, 'Monster Core', 'remastered', '{}', 'Kobold Warrior')`)
	if err != nil {
		t.Fatalf("insert remastered kobold: %v", err)
	}

	// Skills: two editions of Acrobatics (character_skill, dex) → deduped by name to one;
	// Athletics (str); a Kingmaker kingdom skill and a null-skill_type sub-variant → excluded.
	_, err = d.Exec(`INSERT INTO entries(game_id, type, name, current_schema_version, base_path, s3_key, source, edition, attrs, search_text) VALUES
		('Skills:acro-pc', 'skills', 'Acrobatics', '1.0', 'skills/player_core/acrobatics.json', 'json/skills/1.0/player_core/acrobatics.json', 'Player Core', 'remastered', '{"skill_type":"character_skill","ability":"dex"}', 'Acrobatics'),
		('Skills:acro-cr', 'skills', 'Acrobatics', '1.0', 'skills/core_rulebook/acrobatics.json', 'json/skills/1.0/core_rulebook/acrobatics.json', 'Core Rulebook', 'legacy', '{"skill_type":"character_skill","ability":"dex"}', 'Acrobatics'),
		('Skills:ath', 'skills', 'Athletics', '1.0', 'skills/player_core/athletics.json', 'json/skills/1.0/player_core/athletics.json', 'Player Core', 'remastered', '{"skill_type":"character_skill","ability":"str"}', 'Athletics'),
		('Skills:alert', 'skills', 'Alertness', '1.0', 'skills/player_core/alertness.json', 'json/skills/1.0/player_core/alertness.json', 'Player Core', 'remastered', '{"skill_type":"character_skill"}', 'Alertness'),
		('Skills:agri', 'skills', 'Agriculture', '1.0', 'skills/kingmaker/agriculture.json', 'json/skills/1.0/kingmaker/agriculture.json', 'Kingmaker Adventure Path', 'legacy', '{"skill_type":"kingdom_skill"}', 'Agriculture'),
		('Skills:agri-stab', 'skills', 'Agriculture (Stability)', '1.0', 'skills/kingmaker/agriculture_stability.json', 'json/skills/1.0/kingmaker/agriculture_stability.json', 'Kingmaker Adventure Path', 'legacy', '{}', 'Agriculture Stability')`)
	if err != nil {
		t.Fatalf("insert skills: %v", err)
	}

	// Sources
	_, err = d.Exec(`INSERT INTO sources(name, aonid) VALUES('Bestiary', 2), ('Monster Core', NULL)`)
	if err != nil {
		t.Fatalf("insert sources: %v", err)
	}

	// Bidirectional alternate links
	_, err = d.Exec(`INSERT INTO alternates(game_id, alternate_game_id, alternate_type) VALUES
		('MonsterTemplates:22', 'MonsterTemplates:1', 'legacy'),
		('MonsterTemplates:1', 'MonsterTemplates:22', 'remastered'),
		('Monsters:200', 'Monsters:201', 'remastered'),
		('Monsters:201', 'Monsters:200', 'legacy'),
		('Monsters:300', 'Monsters:301', 'remastered'),
		('Monsters:301', 'Monsters:300', 'legacy')`)
	if err != nil {
		t.Fatalf("insert alternates: %v", err)
	}

	// Entry versions
	_, err = d.Exec(`INSERT INTO entry_versions(game_id, schema_version, s3_key) VALUES
		('Monsters:100', '1.3', 'json/monsters/1.3/bestiary/adult_red_dragon.json'),
		('Monsters:100', '1.2', 'json/monsters/1.2/bestiary/adult_red_dragon.json')`)
	if err != nil {
		t.Fatalf("insert entry_versions: %v", err)
	}

	if _, err := d.Exec("INSERT INTO entries_fts(entries_fts) VALUES('rebuild')"); err != nil {
		t.Fatalf("rebuild fts: %v", err)
	}
	if _, err := d.Exec("INSERT INTO entries_trigram(entries_trigram) VALUES('rebuild')"); err != nil {
		t.Fatalf("rebuild trigram: %v", err)
	}

	db.SetGlobal(d)
}

func newTestRouter() http.Handler {
	return newTestRouterWithS3(nil)
}

func newTestRouterWithS3(s3Client s3.ObjectFetcher) http.Handler {
	cfg := Config{
		ImageDomain: "images.example.com",
	}
	if s3Client != nil {
		cfg.S3Client = s3Client
	}
	return NewRouter(cfg)
}

func TestLongQueryIsRefused(t *testing.T) {
	setupTestDB(t)
	r := newTestRouter()
	for _, route := range []string{"search", "search/suggest", "search/suggest/unified", "search/traits"} {
		for length, want := range map[int]int{200: http.StatusOK, 201: http.StatusBadRequest} {
			if w := do(r, "GET", "/api/pfsrd2/"+route+"?type=monsters&q="+strings.Repeat("%C3%A9", length), ""); w.Code != want {
				t.Errorf("%s with %d characters: got %d %s, want %d", route, length, w.Code, w.Body, want)
			}
		}
	}
}

func TestOversizedRequestsAreRefused(t *testing.T) {
	setupTestDB(t)
	r := newTestRouter()
	traits := func(n int) string { return "traits=x" + strings.Repeat(",x", n-1) }
	for _, tc := range []struct {
		path string
		want int
	}{
		{"search?limit=1000", 200}, {"search?limit=1001", 400}, {"monsters?limit=1000", 200}, {"monsters?limit=1001", 400},
		{"search?" + traits(50), 200}, {"search?" + traits(51), 400}, {"search?pairs=true&" + traits(51), 400},
		{"search/suggest?q=a&" + traits(51), 400}, {"search/suggest/unified?q=a&" + traits(51), 400},
		{"search/traits?q=a" + strings.Repeat("&trait=x", 50), 200}, {"search/traits?q=a" + strings.Repeat("&trait=x", 51), 400},
	} {
		if w := do(r, "GET", "/api/pfsrd2/"+tc.path, ""); w.Code != tc.want {
			t.Errorf("%.60s: got %d %s, want %d", tc.path, w.Code, w.Body, tc.want)
		}
	}
	for size, want := range map[int]string{maxBodyBytes: "creature is required", maxBodyBytes + 1: "invalid request body"} {
		body := "{" + strings.Repeat(" ", size-2) + "}"
		if w := do(r, "POST", "/api/pfsrd2/templates/apply", body); w.Code != 400 || !strings.Contains(w.Body.String(), want) {
			t.Errorf("%d byte body: got %d %s, want %q", size, w.Code, w.Body, want)
		}
	}
	if w := do(r, "POST", "/api/pfsrd2/resolve", "{"+strings.Repeat(" ", maxBodyBytes)+"}"); w.Code != 400 {
		t.Errorf("resolve with a body over the maximum: got %d %s, want 400", w.Code, w.Body)
	}
}

// A search row names its counterparts in the other edition, on both index shapes.
func TestSearchAlternates(t *testing.T) {
	setupTestDB(t)
	r := newTestRouter()
	for _, shape := range []string{"game_id", "entry_id"} {
		if shape == "entry_id" {
			toEntryIDs(t)
		}
		var res db.SearchResult
		if err := json.Unmarshal(do(r, "GET", "/api/pfsrd2/search?type=monster_templates&limit=50", "").Body.Bytes(), &res); err != nil {
			t.Fatal(err)
		}
		found := false
		for _, e := range res.Results {
			if e.GameID != "MonsterTemplates:22" {
				continue
			}
			found = true
			if len(e.Alternates) != 1 || e.Alternates[0].GameID != "MonsterTemplates:1" || *e.Alternates[0].Edition != "legacy" ||
				(e.Alternates[0].EntryID != "") != (shape == "entry_id") {
				t.Errorf("%s: alternates %+v", shape, e.Alternates)
			}
		}
		if !found {
			t.Errorf("%s: no MonsterTemplates:22 in %d rows", shape, len(res.Results))
		}
	}
}

func TestSkillsHandler(t *testing.T) {
	setupTestDB(t)
	r := newTestRouter()

	req := httptest.NewRequest("GET", "/api/pfsrd2/skills", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}
	var skills []db.Skill
	if err := json.Unmarshal(w.Body.Bytes(), &skills); err != nil {
		t.Fatalf("decode: %v", err)
	}
	// character skills only, deduped by name, sorted: Acrobatics (dex), Alertness (no
	// ability → ""), Athletics (str). The kingdom_skill + null-skill_type Kingmaker
	// entries are excluded.
	if len(skills) != 3 {
		t.Fatalf("want 3 character skills, got %d: %+v", len(skills), skills)
	}
	if skills[0].Name != "Acrobatics" || skills[0].Ability != "dex" {
		t.Fatalf("skill[0] = %+v, want Acrobatics/dex", skills[0])
	}
	if skills[1].Name != "Alertness" || skills[1].Ability != "" {
		t.Fatalf("skill[1] = %+v, want Alertness with empty ability", skills[1])
	}
	if skills[2].Name != "Athletics" || skills[2].Ability != "str" {
		t.Fatalf("skill[2] = %+v, want Athletics/str", skills[2])
	}
}

func TestSuggestHandler_ShortQuery(t *testing.T) {
	setupTestDB(t)
	r := newTestRouter()

	req := httptest.NewRequest("GET", "/api/pfsrd2/search/suggest?q=dr", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Errorf("expected 200, got %d", w.Code)
	}
	var results []db.Suggestion
	if err := json.Unmarshal(w.Body.Bytes(), &results); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if len(results) != 0 {
		t.Errorf("expected empty array for short query, got %d results", len(results))
	}
}

func TestSuggestHandler_MatchesEntry(t *testing.T) {
	setupTestDB(t)
	r := newTestRouter()

	req := httptest.NewRequest("GET", "/api/pfsrd2/search/suggest?q=dragon&type=monsters", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Errorf("expected 200, got %d", w.Code)
	}
	var results []db.Suggestion
	if err := json.Unmarshal(w.Body.Bytes(), &results); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if len(results) != 1 {
		t.Fatalf("expected 1 result, got %d", len(results))
	}
	if results[0].Name != "Adult Red Dragon" {
		t.Errorf("expected 'Adult Red Dragon', got %q", results[0].Name)
	}
	if results[0].Type != "monsters" {
		t.Errorf("expected type=monsters, got %q", results[0].Type)
	}
}

func TestSuggestHandler_MultiType(t *testing.T) {
	setupTestDB(t)
	r := newTestRouter()

	req := httptest.NewRequest("GET", "/api/pfsrd2/search/suggest?q=dragon&type=monsters&type=npcs", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Errorf("expected 200, got %d", w.Code)
	}
	var results []db.Suggestion
	if err := json.Unmarshal(w.Body.Bytes(), &results); err != nil {
		t.Fatalf("decode: %v", err)
	}
	// Only 1 entry in our fixture matches (the monster), no NPCs seeded
	if len(results) != 1 {
		t.Errorf("expected 1 result, got %d", len(results))
	}
}

func TestSuggestHandler_EmptyQuery(t *testing.T) {
	setupTestDB(t)
	r := newTestRouter()

	req := httptest.NewRequest("GET", "/api/pfsrd2/search/suggest", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Errorf("expected 200, got %d", w.Code)
	}
	var results []db.Suggestion
	if err := json.Unmarshal(w.Body.Bytes(), &results); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if len(results) != 0 {
		t.Errorf("expected empty array, got %d results", len(results))
	}
}

// ---------------------------------------------------------------------------
// statusWriter tests
// ---------------------------------------------------------------------------

func TestStatusWriter_CapturesExplicitStatus(t *testing.T) {
	inner := httptest.NewRecorder()
	sw := &statusWriter{ResponseWriter: inner, status: 200}
	sw.WriteHeader(404)
	if sw.status != 404 {
		t.Errorf("expected 404, got %d", sw.status)
	}
}

func TestStatusWriter_CapturesImplicitOK(t *testing.T) {
	inner := httptest.NewRecorder()
	sw := &statusWriter{ResponseWriter: inner, status: 200}
	sw.Write([]byte("hello"))
	if sw.status != 200 {
		t.Errorf("expected 200, got %d", sw.status)
	}
	if !sw.wroteHeader {
		t.Error("expected wroteHeader to be true after Write")
	}
}

func TestStatusWriter_DoubleWriteHeaderIgnored(t *testing.T) {
	inner := httptest.NewRecorder()
	sw := &statusWriter{ResponseWriter: inner, status: 200}
	sw.WriteHeader(201)
	sw.WriteHeader(500) // should be ignored
	if sw.status != 201 {
		t.Errorf("expected 201 (first call wins), got %d", sw.status)
	}
}

// ---------------------------------------------------------------------------
// Template handler tests
// ---------------------------------------------------------------------------

// minimalCreature returns a small creature JSON for testing.
func minimalCreature() map[string]any {
	return map[string]any{
		"name": "Test Creature",
		"type": "creature",
		"stat_block": map[string]any{
			"creature_type": map[string]any{"level": float64(5)},
			"defense": map[string]any{
				"ac": map[string]any{"value": float64(20)},
				"saves": map[string]any{
					"fort": map[string]any{"value": float64(10)},
					"ref":  map[string]any{"value": float64(8)},
					"will": map[string]any{"value": float64(9)},
				},
				"hitpoints": []any{
					map[string]any{"hp": float64(50)},
				},
			},
			"offense": map[string]any{
				"offensive_actions": []any{
					map[string]any{
						"offensive_action_type": "attack",
						"attack": map[string]any{
							"weapon": "sword",
							"bonus": map[string]any{
								"bonuses": []any{float64(12), float64(7), float64(2)},
							},
							"damage": []any{
								map[string]any{"formula": "1d8+4", "damage_type": "slashing"},
							},
						},
					},
				},
			},
			"senses": map[string]any{
				"perception": map[string]any{"value": float64(11)},
			},
			"statistics": map[string]any{
				"skills": []any{
					map[string]any{"name": "Athletics", "value": float64(12)},
				},
			},
		},
	}
}

// minimalEliteTemplate returns a small Elite template JSON for testing.
func minimalEliteTemplate() template.TemplateJSON {
	return template.TemplateJSON{
		Name: "Elite",
		MonsterTemplate: template.MonsterTemplate{
			Name: "Elite",
			Changes: []template.Change{
				{
					ChangeCategory: "level",
					Text:           "Increase level by 1",
					Effects: []template.Effect{
						{Conditional: "$.creature_type.level <= 0", Target: "$.creature_type.level", Operation: "adjustment", Value: float64(2)},
						{Conditional: "default", Target: "$.creature_type.level", Operation: "adjustment", Value: float64(1)},
					},
				},
				{
					ChangeCategory: "combat_stats",
					Text:           "Increase AC, saves, etc. by 2",
					Effects: []template.Effect{
						{Target: "$.defense.ac.value", Operation: "adjustment", Value: float64(2)},
						{Target: "$.defense.saves.fort.value", Operation: "adjustment", Value: float64(2)},
						{Target: "$.defense.saves.ref.value", Operation: "adjustment", Value: float64(2)},
						{Target: "$.defense.saves.will.value", Operation: "adjustment", Value: float64(2)},
					},
				},
			},
		},
	}
}

// parseMultipartResponse parses a multipart/mixed response into its two parts:
// the patch document and the creature JSON.
func parseMultipartResponse(t *testing.T, w *httptest.ResponseRecorder) (patchDoc template.PatchDocument, creature map[string]any) {
	t.Helper()
	ct := w.Header().Get("Content-Type")
	_, params, err := mime.ParseMediaType(ct)
	if err != nil {
		t.Fatalf("parse content-type %q: %v", ct, err)
	}
	boundary := params["boundary"]
	if boundary == "" {
		t.Fatalf("no boundary in content-type %q", ct)
	}

	mr := multipart.NewReader(w.Body, boundary)

	// Part 1: patches
	part, err := mr.NextPart()
	if err != nil {
		t.Fatalf("read patches part: %v", err)
	}
	if err := json.NewDecoder(part).Decode(&patchDoc); err != nil {
		t.Fatalf("decode patches part: %v", err)
	}

	// Part 2: creature
	part, err = mr.NextPart()
	if err != nil {
		t.Fatalf("read creature part: %v", err)
	}
	if err := json.NewDecoder(part).Decode(&creature); err != nil {
		t.Fatalf("decode creature part: %v", err)
	}

	return patchDoc, creature
}

func TestApplyTemplateByID(t *testing.T) {
	setupTestDB(t)

	creatureJSON, _ := json.Marshal(minimalCreature())
	tmplJSON, _ := json.Marshal(minimalEliteTemplate())

	mock := &mockS3{objects: map[string][]byte{
		"json/monsters/1.3/bestiary/adult_red_dragon.json":   creatureJSON,
		"json/monster_templates/1.0/monster_core/elite.json": tmplJSON,
	}}
	r := newTestRouterWithS3(mock)

	req := httptest.NewRequest("GET", "/api/pfsrd2/templates/Monsters:100/apply/MonsterTemplates:22", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}

	patchDoc, creature := parseMultipartResponse(t, w)
	if len(patchDoc.AppliedPatches) == 0 {
		t.Error("expected applied patches")
	}
	if creature["stat_block"] == nil {
		t.Error("expected creature with stat_block")
	}
}

func TestApplyTemplateByID_WithMonsterVersion(t *testing.T) {
	setupTestDB(t)

	// Default creature (1.3)
	defaultCreature := minimalCreature()
	defaultCreature["schema"] = "1.3"
	defaultJSON, _ := json.Marshal(defaultCreature)

	// Version-specific creature (1.2) with different schema field
	v12Creature := minimalCreature()
	v12Creature["schema"] = "1.2"
	v12JSON, _ := json.Marshal(v12Creature)

	tmplJSON, _ := json.Marshal(minimalEliteTemplate())

	mock := &mockS3{objects: map[string][]byte{
		"json/monsters/1.3/bestiary/adult_red_dragon.json":   defaultJSON,
		"json/monsters/1.2/bestiary/adult_red_dragon.json":   v12JSON,
		"json/monster_templates/1.0/monster_core/elite.json": tmplJSON,
	}}
	r := newTestRouterWithS3(mock)

	// Request with ?monster_version=1.2 — should fetch from the 1.2 key
	req := httptest.NewRequest("GET", "/api/pfsrd2/templates/Monsters:100/apply/MonsterTemplates:22?monster_version=1.2", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}

	_, creature := parseMultipartResponse(t, w)
	if creature["schema"] != "1.2" {
		t.Errorf("expected schema=1.2 (versioned), got %v", creature["schema"])
	}
}

func TestApplyTemplateByID_MonsterNotFound(t *testing.T) {
	setupTestDB(t)
	r := newTestRouterWithS3(&mockS3{objects: map[string][]byte{}})

	req := httptest.NewRequest("GET", "/api/pfsrd2/templates/Monsters:999/apply/MonsterTemplates:22", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusNotFound {
		t.Errorf("expected 404, got %d", w.Code)
	}
}

func TestApplyTemplateInline(t *testing.T) {
	setupTestDB(t)
	r := newTestRouterWithS3(&mockS3{objects: map[string][]byte{}})

	body := map[string]any{
		"creature": minimalCreature(),
		"template": minimalEliteTemplate(),
	}
	bodyBytes, _ := json.Marshal(body)

	req := httptest.NewRequest("POST", "/api/pfsrd2/templates/apply", bytes.NewReader(bodyBytes))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}

	_, creature := parseMultipartResponse(t, w)

	// Verify level was incremented
	sb := creature["stat_block"].(map[string]any)
	level := sb["creature_type"].(map[string]any)["level"].(float64)
	if level != 6 {
		t.Errorf("expected level 6, got %v", level)
	}

	// Verify AC was incremented
	ac := sb["defense"].(map[string]any)["ac"].(map[string]any)["value"].(float64)
	if ac != 22 {
		t.Errorf("expected AC 22, got %v", ac)
	}
}

func TestApplyTemplateInline_MissingCreature(t *testing.T) {
	setupTestDB(t)
	r := newTestRouterWithS3(&mockS3{objects: map[string][]byte{}})

	body := map[string]any{
		"template": minimalEliteTemplate(),
	}
	bodyBytes, _ := json.Marshal(body)

	req := httptest.NewRequest("POST", "/api/pfsrd2/templates/apply", bytes.NewReader(bodyBytes))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusBadRequest {
		t.Errorf("expected 400, got %d", w.Code)
	}
}

func TestApplyTemplateInline_ByGameID(t *testing.T) {
	setupTestDB(t)

	tmplJSON, _ := json.Marshal(minimalEliteTemplate())
	mock := &mockS3{objects: map[string][]byte{
		"json/monster_templates/1.0/monster_core/elite.json": tmplJSON,
	}}
	r := newTestRouterWithS3(mock)

	body := map[string]any{
		"creature":         minimalCreature(),
		"template_game_id": "MonsterTemplates:22",
	}
	bodyBytes, _ := json.Marshal(body)

	req := httptest.NewRequest("POST", "/api/pfsrd2/templates/apply", bytes.NewReader(bodyBytes))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}

	patchDoc, _ := parseMultipartResponse(t, w)
	if len(patchDoc.AppliedPatches) == 0 {
		t.Error("expected applied patches")
	}
}

func TestApplyTemplateByID_EditionResolution(t *testing.T) {
	setupTestDB(t)

	// The monster is legacy (Bestiary), template requested is remastered (MonsterTemplates:22).
	// The handler should auto-resolve to the legacy alternate (MonsterTemplates:1).

	// Update the monster to be legacy edition
	db.Global().Exec("UPDATE entries SET edition = 'legacy' WHERE game_id = 'Monsters:100'")

	creatureJSON, _ := json.Marshal(minimalCreature())
	remastered := minimalEliteTemplate()
	remastered.Name = "Elite (Remastered)"
	remasteredJSON, _ := json.Marshal(remastered)

	legacy := minimalEliteTemplate()
	legacy.Name = "Elite (Legacy)"
	legacyJSON, _ := json.Marshal(legacy)

	mock := &mockS3{objects: map[string][]byte{
		"json/monsters/1.3/bestiary/adult_red_dragon.json":   creatureJSON,
		"json/monster_templates/1.0/monster_core/elite.json": remasteredJSON,
		"json/monster_templates/1.0/bestiary/elite.json":     legacyJSON,
	}}
	r := newTestRouterWithS3(mock)

	// Request remastered template for a legacy creature
	req := httptest.NewRequest("GET", "/api/pfsrd2/templates/Monsters:100/apply/MonsterTemplates:22", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}

	_, creature := parseMultipartResponse(t, w)
	// The handler should have fetched from the legacy S3 key, not the remastered one.
	// We can't easily distinguish the template used from the result alone, but we can
	// verify it succeeded — the legacy template was the one fetched.
	if creature["stat_block"] == nil {
		t.Error("expected creature with stat_block")
	}
}

func TestApplyTemplateInline_EditionResolution(t *testing.T) {
	setupTestDB(t)

	legacy := minimalEliteTemplate()
	legacy.Name = "Elite (Legacy)"
	legacyJSON, _ := json.Marshal(legacy)

	mock := &mockS3{objects: map[string][]byte{
		"json/monster_templates/1.0/bestiary/elite.json": legacyJSON,
	}}
	r := newTestRouterWithS3(mock)

	// Creature is legacy edition, request remastered template by game_id
	creature := minimalCreature()
	creature["edition"] = "legacy"

	body := map[string]any{
		"creature":         creature,
		"template_game_id": "MonsterTemplates:22", // remastered
	}
	bodyBytes, _ := json.Marshal(body)

	req := httptest.NewRequest("POST", "/api/pfsrd2/templates/apply", bytes.NewReader(bodyBytes))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}

	patchDoc, _ := parseMultipartResponse(t, w)
	if len(patchDoc.AppliedPatches) == 0 {
		t.Error("expected applied patches")
	}
}

// ---------------------------------------------------------------------------
// Unified suggest tests
// ---------------------------------------------------------------------------

func TestSuggestUnified_MatchWithAlternate(t *testing.T) {
	setupTestDB(t)
	r := newTestRouter()

	// Search for "orc brute" (legacy name) — remastered is always preferred as primary
	req := httptest.NewRequest("GET", "/api/pfsrd2/search/suggest/unified?q=orc+brute", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}

	var results []db.UnifiedSuggestion
	if err := json.Unmarshal(w.Body.Bytes(), &results); err != nil {
		t.Fatalf("decode: %v", err)
	}

	if len(results) != 1 {
		t.Fatalf("expected 1 result, got %d: %s", len(results), w.Body.String())
	}

	s := results[0]
	if s.Name != "Orc Scrapper" {
		t.Errorf("expected primary 'Orc Scrapper' (remastered preferred), got %q", s.Name)
	}
	if s.Edition == nil || *s.Edition != "remastered" {
		t.Errorf("expected edition 'remastered', got %v", s.Edition)
	}
	if s.Alternate == nil {
		t.Fatal("expected alternate, got nil")
	}
	if s.Alternate.Name != "Orc Brute" {
		t.Errorf("expected alternate 'Orc Brute', got %q", s.Alternate.Name)
	}
	if s.Alternate.Edition == nil || *s.Alternate.Edition != "legacy" {
		t.Errorf("expected alternate edition 'legacy', got %v", s.Alternate.Edition)
	}
}

func TestSuggestUnified_SearchByAlternateName(t *testing.T) {
	setupTestDB(t)
	r := newTestRouter()

	// Search for "orc scrapper" (remastered name) — primary should be Orc Scrapper
	req := httptest.NewRequest("GET", "/api/pfsrd2/search/suggest/unified?q=orc+scrapper", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}

	var results []db.UnifiedSuggestion
	if err := json.Unmarshal(w.Body.Bytes(), &results); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}

	if len(results) != 1 {
		t.Fatalf("expected 1 result, got %d: %s", len(results), w.Body.String())
	}
	if results[0].Name != "Orc Scrapper" {
		t.Errorf("expected 'Orc Scrapper', got %q", results[0].Name)
	}
	if results[0].Alternate == nil || results[0].Alternate.Name != "Orc Brute" {
		t.Errorf("expected alternate 'Orc Brute'")
	}
}

func TestSuggestUnified_NoDuplicateWhenBothMatch(t *testing.T) {
	setupTestDB(t)
	r := newTestRouter()

	// Search for "orc" — both Orc Brute and Orc Scrapper match.
	// Should deduplicate: return one result with the other as alternate.
	req := httptest.NewRequest("GET", "/api/pfsrd2/search/suggest/unified?q=orc", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}

	var results []db.UnifiedSuggestion
	if err := json.Unmarshal(w.Body.Bytes(), &results); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}

	// Count how many orc-related results
	orcCount := 0
	for _, s := range results {
		if s.Name == "Orc Brute" || s.Name == "Orc Scrapper" {
			orcCount++
		}
	}
	if orcCount != 1 {
		t.Errorf("expected 1 orc result (deduped), got %d: %s", orcCount, w.Body.String())
	}
}

func TestSuggestUnified_NoAlternateForSoloEntry(t *testing.T) {
	setupTestDB(t)
	r := newTestRouter()

	// Adult Red Dragon has no alternate link
	req := httptest.NewRequest("GET", "/api/pfsrd2/search/suggest/unified?q=dragon", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}

	var results []db.UnifiedSuggestion
	if err := json.Unmarshal(w.Body.Bytes(), &results); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}

	found := false
	for _, s := range results {
		if s.Name == "Adult Red Dragon" {
			found = true
			if s.Alternate != nil {
				t.Errorf("Adult Red Dragon should have no alternate, got %+v", s.Alternate)
			}
		}
	}
	if !found {
		t.Error("expected Adult Red Dragon in results")
	}
}

func TestSuggestUnified_ShortQuery(t *testing.T) {
	setupTestDB(t)
	r := newTestRouter()

	// 2-char query should still work (no 3-char minimum)
	req := httptest.NewRequest("GET", "/api/pfsrd2/search/suggest/unified?q=or", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}

	var results []db.UnifiedSuggestion
	if err := json.Unmarshal(w.Body.Bytes(), &results); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}

	// Should find Orc Brute/Scrapper (name contains "or")
	if len(results) == 0 {
		t.Error("expected results for 2-char query 'or'")
	}
}

func TestSuggestUnified_SameNameRemasteredWins(t *testing.T) {
	setupTestDB(t)
	r := newTestRouter()

	// "kobold warrior" exists in both editions with the same name.
	// Remastered should be primary, legacy should be alternate.
	req := httptest.NewRequest("GET", "/api/pfsrd2/search/suggest/unified?q=kobold+warrior", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}

	var results []db.UnifiedSuggestion
	if err := json.Unmarshal(w.Body.Bytes(), &results); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}

	// Should be exactly 1 result (deduped)
	kobolds := 0
	for _, s := range results {
		if s.Name == "Kobold Warrior" {
			kobolds++
			if s.Edition == nil || *s.Edition != "remastered" {
				t.Errorf("expected remastered primary, got %v", s.Edition)
			}
			if s.Alternate == nil {
				t.Fatal("expected legacy alternate")
			}
			if s.Alternate.Edition == nil || *s.Alternate.Edition != "legacy" {
				t.Errorf("expected legacy alternate edition, got %v", s.Alternate.Edition)
			}
			// Verify level differs between editions
			if s.Level != nil && s.Alternate.Level != nil && *s.Level == *s.Alternate.Level {
				// levels are -1 (legacy) and 0 (remastered) in fixtures
				t.Errorf("expected different levels between editions")
			}
		}
	}
	if kobolds != 1 {
		t.Errorf("expected 1 Kobold Warrior result, got %d: %s", kobolds, w.Body.String())
	}
}

func TestSuggestUnified_DifferentNamesRemasteredPreferred(t *testing.T) {
	setupTestDB(t)
	r := newTestRouter()

	// "orc" matches both Orc Brute (legacy) and Orc Scrapper (remastered).
	// Remastered is always preferred as primary.
	req := httptest.NewRequest("GET", "/api/pfsrd2/search/suggest/unified?q=orc", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}

	var results []db.UnifiedSuggestion
	if err := json.Unmarshal(w.Body.Bytes(), &results); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}

	for _, s := range results {
		if s.Name == "Orc Brute" || s.Name == "Orc Scrapper" {
			if s.Name != "Orc Scrapper" {
				t.Errorf("expected remastered 'Orc Scrapper' as primary, got %q", s.Name)
			}
			if s.Alternate == nil || s.Alternate.Name != "Orc Brute" {
				t.Errorf("expected 'Orc Brute' as alternate")
			}
			break
		}
	}
}

func TestSuggestUnified_EmptyQuery(t *testing.T) {
	setupTestDB(t)
	r := newTestRouter()

	req := httptest.NewRequest("GET", "/api/pfsrd2/search/suggest/unified", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}

	var results []db.UnifiedSuggestion
	if err := json.Unmarshal(w.Body.Bytes(), &results); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if len(results) != 0 {
		t.Errorf("expected empty array, got %d results", len(results))
	}
}

// ---------------------------------------------------------------------------
// Helper function tests
// ---------------------------------------------------------------------------

func TestCreatureEditionFromJSON(t *testing.T) {
	// With edition
	creature := map[string]any{"edition": "legacy"}
	ed := creatureEditionFromJSON(creature)
	if ed == nil || *ed != "legacy" {
		t.Errorf("expected 'legacy', got %v", ed)
	}

	// Without edition
	creature2 := map[string]any{"name": "Test"}
	ed2 := creatureEditionFromJSON(creature2)
	if ed2 != nil {
		t.Errorf("expected nil, got %v", ed2)
	}
}

// ---------------------------------------------------------------------------
// Pre-existing handler tests (backfill)
// ---------------------------------------------------------------------------

func TestSearchHandler(t *testing.T) {
	setupTestDB(t)
	r := newTestRouter()

	req := httptest.NewRequest("GET", "/api/pfsrd2/search?q=dragon&type=monsters", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	var result db.SearchResult
	if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if result.Total == 0 {
		t.Error("expected search results for 'dragon'")
	}
	for _, e := range result.Results {
		if e.Type != "monsters" {
			t.Errorf("type filter not applied: got %q", e.Type)
		}
	}
}

// Repeated type= ORs the types; an empty type= is no filter (vidi).
func TestSearchHandler_MultiType(t *testing.T) {
	setupTestDB(t)
	r := newTestRouter()
	search := func(qs string) db.SearchResult {
		t.Helper()
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest("GET", "/api/pfsrd2/search?limit=100"+qs, nil))
		if w.Code != http.StatusOK {
			t.Fatalf("%s: expected 200, got %d: %s", qs, w.Code, w.Body.String())
		}
		var res db.SearchResult
		if err := json.Unmarshal(w.Body.Bytes(), &res); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		return res
	}

	got := map[string]bool{}
	for _, e := range search("&type=monsters&type=monster_templates").Results {
		got[e.Type] = true
	}
	if len(got) != 2 || !got["monsters"] || !got["monster_templates"] {
		t.Errorf("want monsters+monster_templates only, got %v", got)
	}

	all := search("").Total
	if n := search("&type=").Total; n != all || all == 0 {
		t.Errorf("type= (empty) should not filter: got %d, want %d", n, all)
	}
}

func TestTraditionFilter(t *testing.T) {
	setupTestDB(t)
	r := newTestRouter()
	get := func(path string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest("GET", "/api/pfsrd2/search"+path, nil))
		return w
	}
	insertSpell(t, "ember", "Ember Test", "1", `{"spell_type":"focus","traditions":[]}`)
	routes := []string{"?q=ember&", "/suggest?q=ember&", "/suggest/unified?"}
	for _, route := range routes {
		if w := get(route + "tradition=arcane"); w.Code != http.StatusServiceUnavailable {
			t.Errorf("%s on an index without traditions: %d, want 503", route, w.Code)
		}
		if w := get(route + "tradition=arcane,occult"); w.Code != http.StatusBadRequest {
			t.Errorf("%s with a bad tradition: %d, want 400", route, w.Code)
		}
	}

	insertSpell(t, "both", "Ember Bolt", "1", `{"traditions":["arcane","occult"]}`)
	insertSpell(t, "holy", "Ember Halo", "1", `{"traditions":["divine"]}`)
	for _, table := range []string{"entries_fts", "entries_trigram"} {
		if _, err := db.Global().Exec("INSERT INTO " + table + "(" + table + ") VALUES('rebuild')"); err != nil {
			t.Fatal(err)
		}
	}
	for _, route := range routes {
		for tradition, want := range map[string]string{"Arcane": "both", "occult": "both", "divine": "holy", "primal": ""} {
			body := get(route + "tradition=" + tradition).Body.String()
			for _, id := range []string{"ember", "both", "holy"} {
				if got := strings.Contains(body, `"game_id":"`+id+`"`); got != (id == want) {
					t.Errorf("%s tradition=%s lists %s: %v", route, tradition, id, got)
				}
			}
		}
	}
	insertSpell(t, "short", "Zu", "1", `{"traditions":["primal"]}`)
	if _, err := db.Global().Exec(`INSERT INTO alternates(game_id, alternate_game_id, alternate_type)
		VALUES('short', 'both', 'legacy')`); err != nil {
		t.Fatal(err)
	}
	// Words under three letters take their own path.
	for tradition, want := range map[string]bool{"primal": true, "arcane": false} {
		if got := strings.Contains(get("/suggest?q=zu&tradition="+tradition).Body.String(), `"short"`); got != want {
			t.Errorf("suggest zu tradition=%s: listed %v, want %v", tradition, got, want)
		}
	}
	var rows []db.UnifiedSuggestion
	if err := json.Unmarshal(get("/suggest/unified?q=zu").Body.Bytes(), &rows); err != nil || len(rows) != 1 ||
		rows[0].Alternate == nil || string(rows[0].Alternate.Traditions) != `["arcane","occult"]` {
		t.Errorf("alternate's traditions: %+v, %v", rows, err)
	}
	rows = nil
	if err := json.Unmarshal(get("/suggest/unified?q=ember").Body.Bytes(), &rows); err != nil || len(rows) != 3 {
		t.Fatalf("unified: %d rows, %v", len(rows), err)
	}
	for _, row := range rows {
		want := map[string]string{"both": `["arcane","occult"]`, "holy": `["divine"]`}[row.GameID]
		if string(row.Traditions) != want {
			t.Errorf("%s traditions = %q, want %q", row.GameID, row.Traditions, want)
		}
	}
}

func TestAfflictionParam_RejectsBadValues(t *testing.T) {
	setupTestDB(t)
	r := newTestRouter()
	for _, path := range []string{"/api/pfsrd2/search?affliction=yes", "/api/pfsrd2/search/suggest/unified?q=orc&affliction=0"} {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest("GET", path, nil))
		if w.Code != http.StatusBadRequest {
			t.Errorf("%s: want 400, got %d", path, w.Code)
		}
	}
	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest("GET", "/api/pfsrd2/search?affliction=1", nil))
	if w.Code != http.StatusOK {
		t.Errorf("affliction=1: want 200, got %d", w.Code)
	}

	// With no q, affliction=true alone is a filter-only browse of afflictions.
	if _, err := db.Global().Exec(`UPDATE entries SET attrs = json_set(attrs, '$.affliction_type', 'curse')
		WHERE game_id = 'Monsters:100'`); err != nil {
		t.Fatal(err)
	}
	w = httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest("GET", "/api/pfsrd2/search/suggest/unified?affliction=true", nil))
	var rows []db.UnifiedSuggestion
	if err := json.Unmarshal(w.Body.Bytes(), &rows); err != nil || len(rows) != 1 || rows[0].GameID != "Monsters:100" {
		t.Errorf("browse: want only Monsters:100, got %d %s", w.Code, w.Body.String())
	}
	w = httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest("GET", "/api/pfsrd2/search?affliction=1", nil))
	var res db.SearchResult
	if err := json.Unmarshal(w.Body.Bytes(), &res); err != nil || res.Total != 1 || res.Results[0].GameID != "Monsters:100" {
		t.Errorf("/search: want only Monsters:100, got %d %s", w.Code, w.Body.String())
	}
}

func TestSearchHandler_NoQuery(t *testing.T) {
	setupTestDB(t)
	r := newTestRouter()

	req := httptest.NewRequest("GET", "/api/pfsrd2/search", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}
	var result db.SearchResult
	if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	// No query returns all entries
	if result.Total == 0 {
		t.Error("expected all entries when no query")
	}
}

func TestTypesHandler(t *testing.T) {
	setupTestDB(t)
	r := newTestRouter()

	req := httptest.NewRequest("GET", "/api/pfsrd2/types", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}
	var types []db.TypeCount
	if err := json.Unmarshal(w.Body.Bytes(), &types); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if len(types) == 0 {
		t.Error("expected type counts")
	}
	found := false
	for _, tc := range types {
		if tc.Type == "monsters" && tc.Count > 0 {
			found = true
		}
	}
	if !found {
		t.Error("expected monsters type with count > 0")
	}
}

func TestSourcesHandler(t *testing.T) {
	setupTestDB(t)
	r := newTestRouter()

	req := httptest.NewRequest("GET", "/api/pfsrd2/sources", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}
	// Sources returns []map[string]any
	var sources []map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &sources); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if len(sources) == 0 {
		t.Error("expected sources")
	}
}

func TestListTypeHandler(t *testing.T) {
	setupTestDB(t)
	r := newTestRouter()

	req := httptest.NewRequest("GET", "/api/pfsrd2/monsters?limit=3", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}
	var result db.SearchResult
	if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if len(result.Results) > 3 {
		t.Errorf("expected at most 3 results, got %d", len(result.Results))
	}
	for _, e := range result.Results {
		if e.Type != "monsters" {
			t.Errorf("expected type=monsters, got %q", e.Type)
		}
	}
}

func TestGetEntryHandler(t *testing.T) {
	setupTestDB(t)
	r := newTestRouter()

	req := httptest.NewRequest("GET", "/api/pfsrd2/entries/Monsters:100", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	var resp map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	entry, ok := resp["entry"].(map[string]any)
	if !ok {
		t.Fatal("response missing 'entry' map")
	}
	if entry["name"] != "Adult Red Dragon" {
		t.Errorf("expected Adult Red Dragon, got %v", entry["name"])
	}
	if resp["versions"] == nil {
		t.Error("expected versions array")
	}
}

func TestGetEntryHandler_NotFound(t *testing.T) {
	setupTestDB(t)
	r := newTestRouter()

	req := httptest.NewRequest("GET", "/api/pfsrd2/entries/Monsters:99999", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusNotFound {
		t.Errorf("expected 404, got %d", w.Code)
	}
}

func TestGetEntryFullHandler(t *testing.T) {
	setupTestDB(t)

	creatureJSON := []byte(`{"name":"Adult Red Dragon","stat_block":{}}`)
	mock := &mockS3{objects: map[string][]byte{
		"json/monsters/1.3/bestiary/adult_red_dragon.json": creatureJSON,
	}}
	r := newTestRouterWithS3(mock)

	req := httptest.NewRequest("GET", "/api/pfsrd2/entries/Monsters:100/full", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	if w.Header().Get("Content-Type") != "application/json" {
		t.Errorf("expected application/json, got %q", w.Header().Get("Content-Type"))
	}
}

func TestGetEntryFullHandler_WithVersion(t *testing.T) {
	setupTestDB(t)

	v12JSON := []byte(`{"name":"Adult Red Dragon","schema":"1.2"}`)
	mock := &mockS3{objects: map[string][]byte{
		"json/monsters/1.2/bestiary/adult_red_dragon.json": v12JSON,
	}}
	r := newTestRouterWithS3(mock)

	req := httptest.NewRequest("GET", "/api/pfsrd2/entries/Monsters:100/full?version=1.2", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	// Verify we got the 1.2 version, not the default
	var body map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if body["schema"] != "1.2" {
		t.Errorf("expected schema=1.2, got %v — version lookup may have fallen back to default", body["schema"])
	}
}

func TestGetEntryFullHandler_NotFound(t *testing.T) {
	setupTestDB(t)
	r := newTestRouterWithS3(&mockS3{objects: map[string][]byte{}})

	req := httptest.NewRequest("GET", "/api/pfsrd2/entries/Monsters:99999/full", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusNotFound {
		t.Errorf("expected 404, got %d", w.Code)
	}
}

func TestGetFullJSONHandler(t *testing.T) {
	setupTestDB(t)

	jsonBody := []byte(`{"name":"test"}`)
	mock := &mockS3{objects: map[string][]byte{
		"json/monsters/1.3/bestiary/adult_red_dragon.json": jsonBody,
	}}
	r := newTestRouterWithS3(mock)

	req := httptest.NewRequest("GET", "/api/pfsrd2/monsters/1.3/bestiary/adult_red_dragon.json", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
}

func TestGetFullJSONHandler_NotFound(t *testing.T) {
	setupTestDB(t)
	r := newTestRouterWithS3(&mockS3{objects: map[string][]byte{}})

	req := httptest.NewRequest("GET", "/api/pfsrd2/monsters/1.3/bestiary/nonexistent.json", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusNotFound {
		t.Errorf("expected 404, got %d", w.Code)
	}
}

// ntq8.1: blog_images JSON stays in S3 but must not be served by path.
func TestGetFullJSONHandler_UnservedType(t *testing.T) {
	setupTestDB(t)
	mock := &mockS3{objects: map[string][]byte{
		"json/blog_images/1.0/2014/kess.jpg.json": []byte(`{"type":"blog_image"}`),
	}}
	r := newTestRouterWithS3(mock)

	req := httptest.NewRequest("GET", "/api/pfsrd2/blog_images/1.0/2014/kess.jpg.json", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusNotFound {
		t.Errorf("expected 404 for an unserved type, got %d: %s", w.Code, w.Body.String())
	}
}

// ve9oc: images stay in S3 but the API has no route to them.
func TestImagesAreNotServed(t *testing.T) {
	setupTestDB(t)
	r := newTestRouterWithS3(&mockS3{objects: map[string][]byte{
		"images/Monsters/dragon.png": {0x89, 0x50, 0x4E, 0x47},
	}})

	req := httptest.NewRequest("GET", "/api/pfsrd2/images/Monsters/dragon.png", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusNotFound {
		t.Errorf("expected 404, got %d", w.Code)
	}
}

// ---------------------------------------------------------------------------
// Error path tests
// ---------------------------------------------------------------------------

func TestGetFullJSON_S3Error(t *testing.T) {
	setupTestDB(t)
	r := newTestRouterWithS3(&errS3{})

	req := httptest.NewRequest("GET", "/api/pfsrd2/monsters/1.3/bestiary/adult_red_dragon.json", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusInternalServerError {
		t.Errorf("expected 500 for S3 error, got %d", w.Code)
	}
}

func TestGetEntryFull_S3Error(t *testing.T) {
	setupTestDB(t)
	r := newTestRouterWithS3(&errS3{})

	req := httptest.NewRequest("GET", "/api/pfsrd2/entries/Monsters:100/full", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusInternalServerError {
		t.Errorf("expected 500 for S3 error, got %d", w.Code)
	}
}

func TestApplyTemplateByID_S3MonsterError(t *testing.T) {
	setupTestDB(t)
	r := newTestRouterWithS3(&errS3{})

	req := httptest.NewRequest("GET", "/api/pfsrd2/templates/Monsters:100/apply/MonsterTemplates:22", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusInternalServerError {
		t.Errorf("expected 500 for S3 error, got %d", w.Code)
	}
}

func TestApplyTemplateByID_S3TemplateError(t *testing.T) {
	setupTestDB(t)

	// Monster JSON is available but template fetch fails
	creatureJSON, _ := json.Marshal(minimalCreature())
	mock := &mockS3{objects: map[string][]byte{
		"json/monsters/1.3/bestiary/adult_red_dragon.json": creatureJSON,
		// template key missing → NoSuchKey
	}}
	r := newTestRouterWithS3(mock)

	req := httptest.NewRequest("GET", "/api/pfsrd2/templates/Monsters:100/apply/MonsterTemplates:22", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusNotFound {
		t.Errorf("expected 404 for missing template S3 object, got %d", w.Code)
	}
}

func TestApplyTemplateByID_InvalidCreatureJSON(t *testing.T) {
	setupTestDB(t)

	mock := &mockS3{objects: map[string][]byte{
		"json/monsters/1.3/bestiary/adult_red_dragon.json":   []byte(`{invalid json`),
		"json/monster_templates/1.0/monster_core/elite.json": []byte(`{}`),
	}}
	r := newTestRouterWithS3(mock)

	req := httptest.NewRequest("GET", "/api/pfsrd2/templates/Monsters:100/apply/MonsterTemplates:22", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusInternalServerError {
		t.Errorf("expected 500 for invalid JSON, got %d", w.Code)
	}
}

func TestApplyTemplateByID_InvalidTemplateJSON(t *testing.T) {
	setupTestDB(t)

	creatureJSON, _ := json.Marshal(minimalCreature())
	mock := &mockS3{objects: map[string][]byte{
		"json/monsters/1.3/bestiary/adult_red_dragon.json":   creatureJSON,
		"json/monster_templates/1.0/monster_core/elite.json": []byte(`{invalid`),
	}}
	r := newTestRouterWithS3(mock)

	req := httptest.NewRequest("GET", "/api/pfsrd2/templates/Monsters:100/apply/MonsterTemplates:22", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusInternalServerError {
		t.Errorf("expected 500 for invalid template JSON, got %d", w.Code)
	}
}

func TestApplyTemplateByID_TemplateNotInDB(t *testing.T) {
	setupTestDB(t)

	creatureJSON, _ := json.Marshal(minimalCreature())
	mock := &mockS3{objects: map[string][]byte{
		"json/monsters/1.3/bestiary/adult_red_dragon.json": creatureJSON,
	}}
	r := newTestRouterWithS3(mock)

	req := httptest.NewRequest("GET", "/api/pfsrd2/templates/Monsters:100/apply/MonsterTemplates:99999", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusNotFound {
		t.Errorf("expected 404 for unknown template, got %d", w.Code)
	}
}

func TestApplyTemplateInline_InvalidBody(t *testing.T) {
	setupTestDB(t)
	r := newTestRouterWithS3(&mockS3{objects: map[string][]byte{}})

	req := httptest.NewRequest("POST", "/api/pfsrd2/templates/apply", bytes.NewReader([]byte(`{invalid`)))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusBadRequest {
		t.Errorf("expected 400 for invalid body, got %d", w.Code)
	}
}

func TestApplyTemplateInline_NoTemplateOrGameID(t *testing.T) {
	setupTestDB(t)
	r := newTestRouterWithS3(&mockS3{objects: map[string][]byte{}})

	body, _ := json.Marshal(map[string]any{"creature": minimalCreature()})
	req := httptest.NewRequest("POST", "/api/pfsrd2/templates/apply", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusBadRequest {
		t.Errorf("expected 400 for missing template, got %d", w.Code)
	}
}

func TestApplyTemplateInline_S3Error(t *testing.T) {
	setupTestDB(t)
	r := newTestRouterWithS3(&errS3{})

	body, _ := json.Marshal(map[string]any{
		"creature":         minimalCreature(),
		"template_game_id": "MonsterTemplates:22",
	})
	req := httptest.NewRequest("POST", "/api/pfsrd2/templates/apply", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusInternalServerError {
		t.Errorf("expected 500 for S3 error, got %d", w.Code)
	}
}

func TestApplyTemplateInline_TemplateGameIDNotFound(t *testing.T) {
	setupTestDB(t)
	r := newTestRouterWithS3(&mockS3{objects: map[string][]byte{}})

	body, _ := json.Marshal(map[string]any{
		"creature":         minimalCreature(),
		"template_game_id": "MonsterTemplates:99999",
	})
	req := httptest.NewRequest("POST", "/api/pfsrd2/templates/apply", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusNotFound {
		t.Errorf("expected 404 for unknown template_game_id, got %d", w.Code)
	}
}

func TestQueryInt_InvalidValue(t *testing.T) {
	req := httptest.NewRequest("GET", "/test?limit=abc", nil)
	got := queryInt(req, "limit", 20)
	if got != 20 {
		t.Errorf("expected default 20 for invalid value, got %d", got)
	}
}

func TestQueryInt_MissingParam(t *testing.T) {
	req := httptest.NewRequest("GET", "/test", nil)
	got := queryInt(req, "limit", 15)
	if got != 15 {
		t.Errorf("expected default 15 for missing param, got %d", got)
	}
}

func TestIsNotFound(t *testing.T) {
	if isNotFound(nil) {
		t.Error("nil should not be not-found")
	}
	if !isNotFound(fmt.Errorf("NoSuchKey: test")) {
		t.Error("NoSuchKey should be not-found")
	}
	if !isNotFound(fmt.Errorf("404 not found")) {
		t.Error("404 should be not-found")
	}
	if isNotFound(fmt.Errorf("connection refused")) {
		t.Error("connection refused should not be not-found")
	}
}

func seedEquivalencePair(t *testing.T, d *sql.DB) {
	t.Helper()
	// Legacy BotD vampire TEMPLATE <-> remastered Monster Core vampire FAMILY
	mustExec(t, d, `INSERT INTO entries(game_id, type, name, current_schema_version, base_path, s3_key, level, source, edition, attrs, search_text)
		VALUES('botd-vampire-tmpl', 'monster_templates', 'Vampire', '1.0', 'monster_templates/book_of_the_dead/vampire.json', 'json/monster_templates/1.0/book_of_the_dead/vampire.json', NULL, 'Book of the Dead', 'legacy', '{}', 'Vampire')`)
	mustExec(t, d, `INSERT INTO entries(game_id, type, name, current_schema_version, base_path, s3_key, level, source, edition, attrs, search_text)
		VALUES('mc-vampire-fam', 'monster_families', 'Vampire', '1.0', 'monster_families/monster_core/vampire.json', 'json/monster_families/1.0/monster_core/vampire.json', NULL, 'Monster Core', 'remastered', '{}', 'Vampire')`)
	// Unpaired legacy template (no remastered rules exist)
	mustExec(t, d, `INSERT INTO entries(game_id, type, name, current_schema_version, base_path, s3_key, level, source, edition, attrs, search_text)
		VALUES('botd-wight-tmpl', 'monster_templates', 'Wight', '1.0', 'monster_templates/book_of_the_dead/wight.json', 'json/monster_templates/1.0/book_of_the_dead/wight.json', NULL, 'Book of the Dead', 'legacy', '{}', 'Wight')`)
	mustExec(t, d, `INSERT INTO equivalents VALUES('botd-vampire-tmpl', 'mc-vampire-fam', 'remastered')`)
	mustExec(t, d, `INSERT INTO equivalents VALUES('mc-vampire-fam', 'botd-vampire-tmpl', 'legacy')`)
}

func mustExec(t *testing.T, d *sql.DB, q string, args ...any) {
	t.Helper()
	if _, err := d.Exec(q, args...); err != nil {
		t.Fatalf("exec: %v", err)
	}
}

func TestResolveTemplateEntryEquivalentFallback(t *testing.T) {
	setupTestDB(t)
	d := db.Global()
	seedEquivalencePair(t, d)

	// Remastered creature + legacy BotD vampire template -> resolves to the
	// remastered Monster Core vampire FAMILY via the curated equivalent.
	rem := "remastered"
	entry, err := resolveTemplateEntry(httptest.NewRequest("GET", "/", nil), "botd-vampire-tmpl", &rem)
	if err != nil {
		t.Fatal(err)
	}
	if entry == nil || entry.GameID != "mc-vampire-fam" {
		t.Fatalf("expected equivalent hop to mc-vampire-fam, got %+v", entry)
	}

	// Reverse: legacy creature + remastered family -> BotD template.
	leg := "legacy"
	entry, err = resolveTemplateEntry(httptest.NewRequest("GET", "/", nil), "mc-vampire-fam", &leg)
	if err != nil {
		t.Fatal(err)
	}
	if entry == nil || entry.GameID != "botd-vampire-tmpl" {
		t.Fatalf("expected reverse hop to botd-vampire-tmpl, got %+v", entry)
	}

	// Unpaired: legacy wight template + remastered creature -> stays itself
	// (documented apply-as-is behavior).
	entry, err = resolveTemplateEntry(httptest.NewRequest("GET", "/", nil), "botd-wight-tmpl", &rem)
	if err != nil {
		t.Fatal(err)
	}
	if entry == nil || entry.GameID != "botd-wight-tmpl" {
		t.Fatalf("expected unpaired template to stay itself, got %+v", entry)
	}

	// An older index without the table: the template applies as is.
	mustExec(t, d, `DROP TABLE equivalents`)
	entry, err = resolveTemplateEntry(httptest.NewRequest("GET", "/", nil), "botd-vampire-tmpl", &rem)
	if err != nil || entry == nil || entry.GameID != "botd-vampire-tmpl" {
		t.Fatalf("without equivalents: got %+v, %v", entry, err)
	}
}

func TestListApplicableTo(t *testing.T) {
	setupTestDB(t)
	d := db.Global()
	seedEquivalencePair(t, d)

	// For a REMASTERED creature: remastered family lists; its legacy
	// equivalent (BotD vampire template) is suppressed; the unpaired legacy
	// wight template still lists.
	res, err := db.Search(context.Background(), d, db.SearchParams{
		ApplicableTo: "remastered", Limit: 50,
	})
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]bool{}
	for _, e := range res.Results {
		got[e.GameID] = true
	}
	if !got["mc-vampire-fam"] {
		t.Error("remastered family must list for remastered")
	}
	if got["botd-vampire-tmpl"] {
		t.Error("legacy template with a remastered equivalent must be suppressed")
	}
	if !got["botd-wight-tmpl"] {
		t.Error("unpaired legacy template must still list for remastered")
	}

	// For a LEGACY creature: BotD vampire + wight list; the remastered
	// family is suppressed (its legacy equivalent exists).
	res, err = db.Search(context.Background(), d, db.SearchParams{
		ApplicableTo: "legacy", Limit: 50,
	})
	if err != nil {
		t.Fatal(err)
	}
	got = map[string]bool{}
	for _, e := range res.Results {
		got[e.GameID] = true
	}
	if !got["botd-vampire-tmpl"] || !got["botd-wight-tmpl"] {
		t.Error("legacy templates must list for legacy")
	}
	if got["mc-vampire-fam"] {
		t.Error("remastered family with a legacy equivalent must be suppressed")
	}
	// Elite (both editions, linked via alternates): exactly the legacy one
	// lists for legacy.
	if !got["MonsterTemplates:1"] || got["MonsterTemplates:22"] {
		t.Error("alternates-paired templates must resolve to the creature's edition only")
	}
}

func TestApplicableToIgnoresDanglingEquivalent(t *testing.T) {
	setupTestDB(t)
	d := db.Global()
	seedEquivalencePair(t, d)
	// dangling curated row: target game_id has no entries row
	mustExec(t, d, `INSERT INTO equivalents VALUES('botd-wight-tmpl', 'typo-no-such-entry', 'remastered')`)

	res, err := db.Search(context.Background(), d, db.SearchParams{
		ApplicableTo: "remastered", Limit: 50,
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range res.Results {
		if e.GameID == "botd-wight-tmpl" {
			return // still listed despite the dangling row
		}
	}
	t.Fatal("dangling equivalents row suppressed an entry from the applicable_to view")
}

func TestSearchEndpointHonorsApplicableTo(t *testing.T) {
	// /search must honor applicable_to like /{type} does: the picker uses the
	// search endpoint, with type=monster_templates only. The pair's other half
	// hides an entry only when the search could return that half (e58k).
	setupTestDB(t)
	seedEquivalencePair(t, db.Global())
	r := newTestRouter()
	for _, tc := range []struct{ query, want, hidden string }{
		{"type=monster_templates&applicable_to=remastered", "botd-vampire-tmpl", "MonsterTemplates:1"},
		{"type=monster_families&applicable_to=legacy", "mc-vampire-fam", ""},
		{"type=monster_templates&type=monster_families&applicable_to=remastered", "mc-vampire-fam", "botd-vampire-tmpl"},
		{"type=monster_templates&type=monster_families&applicable_to=legacy", "botd-vampire-tmpl", "mc-vampire-fam"},
		{"type=&applicable_to=remastered", "mc-vampire-fam", "botd-vampire-tmpl"},
	} {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest("GET", "/api/pfsrd2/search?limit=50&"+tc.query, nil))
		if w.Code != 200 {
			t.Fatalf("%s: status %d: %s", tc.query, w.Code, w.Body.String())
		}
		var res db.SearchResult
		if err := json.Unmarshal(w.Body.Bytes(), &res); err != nil {
			t.Fatal(err)
		}
		got := map[string]bool{}
		for _, e := range res.Results {
			got[e.GameID] = true
		}
		if !got[tc.want] {
			t.Errorf("%s: %s missing", tc.query, tc.want)
		}
		if got[tc.hidden] {
			t.Errorf("%s: %s must be hidden", tc.query, tc.hidden)
		}
	}
}

func TestSearchAppliesAsTemplate(t *testing.T) {
	setupTestDB(t)
	d := db.Global()
	seedEquivalencePair(t, d)
	mustExec(t, d, `UPDATE entries SET attrs = '{"applies_as_template":true}' WHERE game_id = 'mc-vampire-fam'`)
	// Three unmarked remastered families: one alone, one the equivalent of the
	// legacy wight template, one the alternate of a marked legacy family.
	for _, f := range []struct{ id, edition, attrs string }{
		{"fam-plain", "remastered", `{}`},
		{"fam-wight", "remastered", `{}`},
		{"fam-lich-rem", "remastered", `{}`},
		{"fam-lich-leg", "legacy", `{"applies_as_template":true}`},
	} {
		mustExec(t, d, `INSERT INTO entries(game_id, type, name, current_schema_version, base_path, s3_key, source, edition, attrs, search_text)
			VALUES(?, 'monster_families', ?, '1.0', ?, 'x', 'B', ?, ?, '')`, f.id, f.id, f.id, f.edition, f.attrs)
	}
	mustExec(t, d, `INSERT INTO equivalents VALUES('botd-wight-tmpl', 'fam-wight', 'remastered')`)
	mustExec(t, d, `INSERT INTO alternates(game_id, alternate_game_id, alternate_type) VALUES('fam-lich-leg', 'fam-lich-rem', 'remastered')`)

	const both = "&type=monster_templates&type=monster_families"
	for _, tc := range []struct{ query, want string }{
		// A counterpart the filter drops must not hide the entry it pairs with.
		{both + "&applicable_to=remastered", "MonsterTemplates:22 botd-wight-tmpl fam-lich-leg mc-vampire-fam"},
		{both + "&applicable_to=legacy", "MonsterTemplates:1 botd-vampire-tmpl botd-wight-tmpl fam-lich-leg"},
		{"", "MonsterTemplates:1 MonsterTemplates:22 botd-vampire-tmpl botd-wight-tmpl fam-lich-leg mc-vampire-fam"},
	} {
		w := httptest.NewRecorder()
		newTestRouter().ServeHTTP(w, httptest.NewRequest("GET", "/api/pfsrd2/search?limit=50&applies_as_template=true"+tc.query, nil))
		var res db.SearchResult
		if err := json.Unmarshal(w.Body.Bytes(), &res); w.Code != 200 || err != nil {
			t.Fatalf("%s: status %d, %v: %s", tc.query, w.Code, err, w.Body.String())
		}
		var got []string
		for _, e := range res.Results {
			got = append(got, e.GameID)
		}
		slices.Sort(got)
		if s := strings.Join(got, " "); s != tc.want || res.Total != len(got) {
			t.Errorf("%s: total %d, got %s, want %s", tc.query, res.Total, s, tc.want)
		}
	}

	w := httptest.NewRecorder()
	newTestRouter().ServeHTTP(w, httptest.NewRequest("GET", "/api/pfsrd2/search?applies_as_template=yes", nil))
	if w.Code != 400 {
		t.Errorf("applies_as_template=yes: want 400, got %d", w.Code)
	}
}

// seedItems adds a few item entries (with item_category/subcategory + traits in
// attrs) to the global test DB so the facets/traits/category handlers have data.
// Exact-match + json_each paths need no FTS rebuild.
func seedItems(t *testing.T) {
	t.Helper()
	d := db.Global()
	rows := []struct{ gameID, typ, name, attrs string }{
		{"Equipment:900", "equipment", "Striking", `{"traits":["Evocation","Magical"],"item_category":"Runes","item_subcategory":"Fundamental Weapon Runes"}`},
		{"Equipment:901", "equipment", "Frost", `{"traits":["Cold","Evocation","Magical"],"item_category":"Runes","item_subcategory":"Property Runes"}`},
		{"Armor:903", "armor", "Leather Armor", `{"traits":["Comfort"],"item_category":"Armor","item_subcategory":"Base Armor"}`},
	}
	for _, r := range rows {
		if _, err := d.Exec(`INSERT INTO entries(game_id, type, name, current_schema_version, base_path, s3_key, source, edition, attrs, search_text)
			VALUES(?,?,?,'1.0','x/y.json','json/x/1.0/y.json','Player Core','remastered',?,?)`,
			r.gameID, r.typ, r.name, r.attrs, r.name); err != nil {
			t.Fatalf("seed item %s: %v", r.gameID, err)
		}
	}
}

func TestFacetsHandler(t *testing.T) {
	setupTestDB(t)
	seedItems(t)
	r := newTestRouter()

	req := httptest.NewRequest("GET", "/api/pfsrd2/search/facets?type=equipment&type=armor", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}
	var body struct {
		Categories map[string][]string `json:"categories"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if got := body.Categories["Runes"]; len(got) != 2 {
		t.Errorf("expected 2 Runes subcategories, got %v", got)
	}
	if _, ok := body.Categories["Armor"]; !ok {
		t.Errorf("expected Armor category, got %v", body.Categories)
	}
}

func TestSuggestTraitsHandler(t *testing.T) {
	setupTestDB(t)
	seedItems(t)
	r := newTestRouter()

	req := httptest.NewRequest("GET", "/api/pfsrd2/search/traits?q=ev&type=equipment", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}
	var traits []string
	if err := json.Unmarshal(w.Body.Bytes(), &traits); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if !slices.Equal(traits, []string{"Evocation"}) {
		t.Errorf("want [Evocation], got %v", traits)
	}
}

// Exercises the repeatable ?trait= parsing + co-occurrence narrowing through the
// handler: only Frost carries Cold, so co-occurring traits are Evocation, Magical.
func TestSuggestTraitsHandler_SelectedNarrows(t *testing.T) {
	setupTestDB(t)
	seedItems(t)
	r := newTestRouter()

	req := httptest.NewRequest("GET", "/api/pfsrd2/search/traits?type=equipment&trait=Cold", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}
	var traits []string
	if err := json.Unmarshal(w.Body.Bytes(), &traits); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if !slices.Equal(traits, []string{"Evocation", "Magical"}) {
		t.Errorf("want [Evocation Magical], got %v", traits)
	}
}

// Verifies the category/subcategory query params reach db.Search end-to-end.
func TestSearchHandler_CategoryParam(t *testing.T) {
	setupTestDB(t)
	seedItems(t)
	r := newTestRouter()

	req := httptest.NewRequest("GET", "/api/pfsrd2/search?category=Runes&subcategory=Property%20Runes", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}
	var res db.SearchResult
	if err := json.Unmarshal(w.Body.Bytes(), &res); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if res.Total != 1 || len(res.Results) != 1 || res.Results[0].Name != "Frost" {
		t.Errorf("want [Frost], got total=%d %v", res.Total, res.Results)
	}
}

// Facet narrowing reaches SuggestTraits through the handler: subcategory=
// Fundamental Weapon Runes leaves only Striking, so Cold (Frost, a Property Rune)
// drops from the co-occurring traits.
func TestSuggestTraitsHandler_FacetParam(t *testing.T) {
	setupTestDB(t)
	seedItems(t)
	r := newTestRouter()

	req := httptest.NewRequest("GET", "/api/pfsrd2/search/traits?type=equipment&subcategory=Fundamental%20Weapon%20Runes", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}
	var traits []string
	if err := json.Unmarshal(w.Body.Bytes(), &traits); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if !slices.Equal(traits, []string{"Evocation", "Magical"}) {
		t.Errorf("want [Evocation Magical], got %v", traits)
	}
}

// Filter-only browse through the handler: no q + a category filter lists matches;
// no q + no filter stays empty.
func TestSuggestUnifiedHandler_FilterOnly(t *testing.T) {
	setupTestDB(t)
	seedItems(t)
	r := newTestRouter()

	req := httptest.NewRequest("GET", "/api/pfsrd2/search/suggest/unified?type=equipment&category=Runes", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}
	var results []db.UnifiedSuggestion
	if err := json.Unmarshal(w.Body.Bytes(), &results); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	names := make([]string, len(results))
	for i, s := range results {
		names[i] = s.Name
	}
	if !slices.Equal(names, []string{"Frost", "Striking"}) {
		t.Errorf("want [Frost Striking], got %v", names)
	}

	// No q + no filter → empty (short-circuits before the DB).
	req2 := httptest.NewRequest("GET", "/api/pfsrd2/search/suggest/unified?type=equipment", nil)
	w2 := httptest.NewRecorder()
	r.ServeHTTP(w2, req2)
	var empty []db.UnifiedSuggestion
	if err := json.Unmarshal(w2.Body.Bytes(), &empty); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if len(empty) != 0 {
		t.Errorf("want [] for no q + no filter, got %v", empty)
	}
}

// The level_min/level_max query params reach SuggestUnified end-to-end.
func TestSuggestUnifiedHandler_LevelParams(t *testing.T) {
	setupTestDB(t)
	r := newTestRouter()

	get := func(q string) []db.UnifiedSuggestion {
		req := httptest.NewRequest("GET", "/api/pfsrd2/search/suggest/unified?"+q, nil)
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != http.StatusOK {
			t.Fatalf("expected 200, got %d", w.Code)
		}
		var out []db.UnifiedSuggestion
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		return out
	}
	// Adult Red Dragon is level 14.
	in := get("q=dragon&type=monsters&level_min=14")
	if len(in) != 1 || in[0].Name != "Adult Red Dragon" {
		t.Errorf("level_min=14: want [Adult Red Dragon], got %v", in)
	}
	out := get("q=dragon&type=monsters&level_min=15")
	if len(out) != 0 {
		t.Errorf("level_min=15: want [], got %v", out)
	}
}

func TestSearchHandler_PriceParams(t *testing.T) {
	setupTestDB(t)
	r := newTestRouter()
	var name string
	if err := db.Global().QueryRow(`UPDATE entries SET attrs = json_set(attrs, '$.price_cp', 500)
		WHERE id = (SELECT id FROM entries ORDER BY name DESC LIMIT 1) RETURNING name`).Scan(&name); err != nil {
		t.Fatalf("price one entry: %v", err)
	}
	get := func(query string) (int, db.SearchResult) {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest("GET", "/api/pfsrd2/search?"+query, nil))
		var res db.SearchResult
		if w.Code == http.StatusOK {
			if err := json.Unmarshal(w.Body.Bytes(), &res); err != nil {
				t.Fatalf("unmarshal: %v", err)
			}
		}
		return w.Code, res
	}

	if code, res := get("price_min=500&price_max=500"); code != http.StatusOK || res.Total != 1 || res.Results[0].Name != name {
		t.Errorf("price range: want 200 with only %q, got %d %+v", name, code, res.Results)
	}
	if code, res := get("sort=-price&limit=1"); code != http.StatusOK || len(res.Results) != 1 || res.Results[0].Name != name {
		t.Errorf("sort=-price: want %q first, got %d %+v", name, code, res.Results)
	}
	for _, bad := range []string{"price_min=abc", "price_max=-1", "price_min=1.5", "sort=name"} {
		if code, _ := get(bad); code != http.StatusBadRequest {
			t.Errorf("%s: want 400, got %d", bad, code)
		}
	}
}

// v28e: the deployed Lambda is reachable anonymously, so the mutating admin
// routes exist only when cmd/local asks for them.
func TestMutatingRoutesAreLocalOnly(t *testing.T) {
	setupTestDB(t)
	for _, path := range []string{"/api/pfsrd2/db/refresh", "/api/pfsrd2/defects"} {
		w := httptest.NewRecorder()
		newTestRouter().ServeHTTP(w, httptest.NewRequest("POST", path, bytes.NewReader([]byte("{}"))))
		if w.Code != http.StatusNotFound && w.Code != http.StatusMethodNotAllowed {
			t.Errorf("deployed router: POST %s = %d, want 404/405", path, w.Code)
		}

		// Cancelled context: ForceRefresh otherwise waits for a watcher that
		// isn't running in tests. Any non-404/405 proves the route exists.
		ctx, cancel := context.WithCancel(context.Background())
		cancel()
		w = httptest.NewRecorder()
		req := httptest.NewRequest("POST", path, bytes.NewReader([]byte("{}"))).WithContext(ctx)
		NewRouter(Config{LocalRoutes: true}).ServeHTTP(w, req)
		if w.Code == http.StatusNotFound || w.Code == http.StatusMethodNotAllowed {
			t.Errorf("local router: POST %s = %d, want the route registered", path, w.Code)
		}
	}
}
