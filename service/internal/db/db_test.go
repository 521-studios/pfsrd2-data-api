package db

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"

	_ "modernc.org/sqlite"
)

// testDB creates an in-memory SQLite database with schema and fixture data.
// Returns the db and a cleanup function.
func testDB(t *testing.T) *sql.DB {
	t.Helper()
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	t.Cleanup(func() { db.Close() })

	// Schema — mirrors pfsrd2-automation/pfsrd2/indexer/schema.py
	ddl := `
		CREATE TABLE entries (
			id                     INTEGER PRIMARY KEY,
			game_id                TEXT UNIQUE NOT NULL,
			aonid                  INTEGER,
			game_obj               TEXT,
			type                   TEXT NOT NULL,
			name                   TEXT NOT NULL,
			current_schema_version TEXT NOT NULL,
			base_path              TEXT NOT NULL,
			s3_key                 TEXT NOT NULL,
			level                  INTEGER,
			source                 TEXT,
			source_page            INTEGER,
			edition                TEXT,
			image_s3_key           TEXT,
			attrs                  TEXT NOT NULL DEFAULT '{}',
			search_text            TEXT NOT NULL DEFAULT '',
			indexed_at             TEXT DEFAULT (datetime('now'))
		);
		CREATE TABLE entry_versions (
			id             INTEGER PRIMARY KEY,
			game_id        TEXT NOT NULL REFERENCES entries(game_id),
			schema_version TEXT NOT NULL,
			s3_key         TEXT NOT NULL,
			UNIQUE(game_id, schema_version)
		);
		CREATE TABLE sources (
			id    INTEGER PRIMARY KEY,
			name  TEXT UNIQUE NOT NULL,
			aonid INTEGER
		);
		CREATE VIRTUAL TABLE entries_fts USING fts5(
			name, source, search_text,
			content=entries, content_rowid=id,
			tokenize='unicode61 remove_diacritics 1'
		);
		CREATE VIRTUAL TABLE entries_trigram USING fts5(
			name, content=entries, content_rowid=id,
			tokenize='trigram'
		);
		CREATE TABLE alternates (
			game_id TEXT NOT NULL, alternate_game_id TEXT NOT NULL,
			alternate_type TEXT NOT NULL, PRIMARY KEY (game_id, alternate_game_id)
		);
	`
	if _, err := db.Exec(ddl); err != nil {
		t.Fatalf("schema: %v", err)
	}

	seedFixtures(t, db)
	return db
}

func seedFixtures(t *testing.T, db *sql.DB) {
	t.Helper()

	entries := []struct {
		gameID, typ, name, schema, basePath, s3Key string
		level                                      int
		source, edition                            string
		imagePath                                  *string
	}{
		{"Monsters:100", "monsters", "Adult Red Dragon", "1.3", "monsters/bestiary/adult_red_dragon.json", "json/monsters/1.3/bestiary/adult_red_dragon.json", 14, "Bestiary", "remastered", nil},
		{"Monsters:101", "monsters", "Pseudodragon", "1.3", "monsters/bestiary/pseudodragon.json", "json/monsters/1.3/bestiary/pseudodragon.json", 2, "Bestiary", "remastered", strPtr("images/Monsters/Pseudodragon.webp")},
		{"Monsters:102", "monsters", "Young Blue Dragon", "1.3", "monsters/bestiary/young_blue_dragon.json", "json/monsters/1.3/bestiary/young_blue_dragon.json", 9, "Bestiary", "legacy", nil},
		{"NPCs:200", "npcs", "Dragon Cultist", "1.3", "npcs/gamemastery_guide/dragon_cultist.json", "json/npcs/1.3/gamemastery_guide/dragon_cultist.json", 3, "Gamemastery Guide", "remastered", nil},
		{"Spells:300", "spells", "Dragon Breath", "1.3", "spells/core_rulebook/dragon_breath.json", "json/spells/1.3/core_rulebook/dragon_breath.json", 4, "Core Rulebook", "remastered", nil},
		{"Monsters:400", "monsters", "Orc Brute", "1.3", "monsters/bestiary/orc_brute.json", "json/monsters/1.3/bestiary/orc_brute.json", 0, "Bestiary", "remastered", nil},
		{"Monsters:401", "monsters", "Orc Warchief", "1.3", "monsters/bestiary/orc_warchief.json", "json/monsters/1.3/bestiary/orc_warchief.json", 2, "Bestiary", "remastered", nil},
		{"Monsters:402", "monsters", "Giant Porcupine", "1.3", "monsters/bestiary/giant_porcupine.json", "json/monsters/1.3/bestiary/giant_porcupine.json", 2, "Bestiary", "remastered", nil},
		{"Monsters:403", "monsters", "Orc Warrior", "1.3", "monsters/bestiary/orc_warrior.json", "json/monsters/1.3/bestiary/orc_warrior.json", 1, "Bestiary", "remastered", nil},
		{"Monsters:404", "monsters", "Orc Scrapper", "1.3", "monsters/monster_core/orc_scrapper.json", "json/monsters/1.3/monster_core/orc_scrapper.json", 1, "Monster Core", "remastered", nil},
		{"Monsters:405", "monsters", "Kobold Warrior", "1.3", "monsters/bestiary/kobold_warrior.json", "json/monsters/1.3/bestiary/kobold_warrior.json", -1, "Bestiary", "legacy", nil},
		{"Monsters:406", "monsters", "Kobold Warrior", "1.3", "monsters/monster_core/kobold_warrior.json", "json/monsters/1.3/monster_core/kobold_warrior.json", 0, "Monster Core", "remastered", nil},
		// Items — carry item_category/item_subcategory + traits (attrs set below).
		{"Equipment:900", "equipment", "Striking", "1.0", "equipment/rune/striking.json", "json/equipment/1.0/rune/striking.json", 4, "Player Core", "remastered", nil},
		{"Equipment:901", "equipment", "Frost", "1.0", "equipment/rune/frost.json", "json/equipment/1.0/rune/frost.json", 8, "Player Core", "remastered", nil},
		{"Equipment:902", "equipment", "Healing Potion", "1.0", "equipment/consumable/healing_potion.json", "json/equipment/1.0/consumable/healing_potion.json", 1, "Player Core", "remastered", nil},
		{"Armor:903", "armor", "Leather Armor", "1.0", "armor/base/leather_armor.json", "json/armor/1.0/base/leather_armor.json", 0, "Player Core", "remastered", nil},
		// Hazards — carry complexity in attrs (Simple|Complex), the hazard analogue of item_category.
		{"Hazards:800", "hazards", "Spectral Trap", "1.0", "hazards/gmg/spectral_trap.json", "json/hazards/1.0/gmg/spectral_trap.json", 2, "Gamemastery Guide", "remastered", nil},
		{"Hazards:801", "hazards", "Clockwork Trap", "1.0", "hazards/gmg/clockwork_trap.json", "json/hazards/1.0/gmg/clockwork_trap.json", 2, "Gamemastery Guide", "remastered", nil},
	}

	for _, e := range entries {
		_, err := db.Exec(`
			INSERT INTO entries(game_id, aonid, type, name, current_schema_version,
				base_path, s3_key, level, source, edition, image_s3_key, attrs, search_text)
			VALUES(?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?)`,
			e.gameID, e.typ, e.name, e.schema, e.basePath, e.s3Key,
			e.level, e.source, e.edition, e.imagePath, e.name)
		if err != nil {
			t.Fatalf("insert entry %s: %v", e.gameID, err)
		}
	}

	// Add traits to some entries for Search trait filtering tests
	if _, err := db.Exec(`UPDATE entries SET attrs = '{"traits":["Dragon","Fire"]}' WHERE game_id = 'Monsters:100'`); err != nil {
		t.Fatalf("update attrs: %v", err)
	}
	if _, err := db.Exec(`UPDATE entries SET attrs = '{"traits":["Dragon","Electricity"]}' WHERE game_id = 'Monsters:102'`); err != nil {
		t.Fatalf("update attrs: %v", err)
	}
	if _, err := db.Exec(`UPDATE entries SET attrs = '{"traits":["Orc","Humanoid"]}' WHERE game_id = 'Monsters:400'`); err != nil {
		t.Fatalf("update attrs: %v", err)
	}
	// Item attrs — traits + item_category/item_subcategory for facet/category tests.
	itemAttrs := map[string]string{
		"Equipment:900": `{"traits":["Evocation","Magical"],"item_category":"Runes","item_subcategory":"Fundamental Weapon Runes"}`,
		"Equipment:901": `{"traits":["Cold","Evocation","Magical"],"item_category":"Runes","item_subcategory":"Property Runes"}`,
		"Equipment:902": `{"traits":["Healing","Magical"],"item_category":"Consumables","item_subcategory":"Potions"}`,
		"Armor:903":     `{"traits":["Comfort"],"item_category":"Armor","item_subcategory":"Base Armor"}`,
	}
	for gameID, attrs := range itemAttrs {
		if _, err := db.Exec(`UPDATE entries SET attrs = ? WHERE game_id = ?`, attrs, gameID); err != nil {
			t.Fatalf("update item attrs %s: %v", gameID, err)
		}
	}
	// Hazard attrs — complexity (Simple|Complex), filterable like item_category.
	hazardAttrs := map[string]string{
		"Hazards:800": `{"complexity":"Simple","traits":["Trap"]}`,
		"Hazards:801": `{"complexity":"Complex","traits":["Trap","Mechanical"]}`,
	}
	for gameID, attrs := range hazardAttrs {
		if _, err := db.Exec(`UPDATE entries SET attrs = ? WHERE game_id = ?`, attrs, gameID); err != nil {
			t.Fatalf("update hazard attrs %s: %v", gameID, err)
		}
	}

	// entry_versions: all entries have 1.3, some also have 1.2
	versions := []struct {
		gameID, schema, s3Key string
	}{
		{"Monsters:100", "1.3", "json/monsters/1.3/bestiary/adult_red_dragon.json"},
		{"Monsters:100", "1.2", "json/monsters/1.2/bestiary/adult_red_dragon.json"},
		{"Monsters:101", "1.3", "json/monsters/1.3/bestiary/pseudodragon.json"},
		{"Monsters:101", "1.2", "json/monsters/1.2/bestiary/pseudodragon.json"},
		{"Monsters:102", "1.3", "json/monsters/1.3/bestiary/young_blue_dragon.json"},
		// 102 intentionally has NO 1.2 version
		{"NPCs:200", "1.3", "json/npcs/1.3/gamemastery_guide/dragon_cultist.json"},
		{"NPCs:200", "1.2", "json/npcs/1.2/gamemastery_guide/dragon_cultist.json"},
		{"Spells:300", "1.3", "json/spells/1.3/core_rulebook/dragon_breath.json"},
	}
	for _, v := range versions {
		_, err := db.Exec(`INSERT INTO entry_versions(game_id, schema_version, s3_key) VALUES(?, ?, ?)`,
			v.gameID, v.schema, v.s3Key)
		if err != nil {
			t.Fatalf("insert version %s/%s: %v", v.gameID, v.schema, err)
		}
	}

	// Alternates: Orc Brute (legacy) ↔ Orc Scrapper (remastered), Kobold Warrior ↔ Kobold Warrior
	alternates := []struct{ gameID, altGameID, altType string }{
		{"Monsters:400", "Monsters:404", "remastered"},
		{"Monsters:404", "Monsters:400", "legacy"},
		{"Monsters:405", "Monsters:406", "remastered"},
		{"Monsters:406", "Monsters:405", "legacy"},
	}
	for _, a := range alternates {
		_, err := db.Exec(`INSERT INTO alternates(game_id, alternate_game_id, alternate_type) VALUES(?, ?, ?)`,
			a.gameID, a.altGameID, a.altType)
		if err != nil {
			t.Fatalf("insert alternate %s→%s: %v", a.gameID, a.altGameID, err)
		}
	}

	// Sources table
	sources := []struct {
		name  string
		aonid *int
	}{
		{"Bestiary", intPtr(2)},
		{"Core Rulebook", intPtr(1)},
		{"Gamemastery Guide", intPtr(3)},
		{"Monster Core", nil},
	}
	for _, s := range sources {
		_, err := db.Exec(`INSERT INTO sources(name, aonid) VALUES(?, ?)`, s.name, s.aonid)
		if err != nil {
			t.Fatalf("insert source %s: %v", s.name, err)
		}
	}

	// Rebuild FTS indexes
	if _, err := db.Exec("INSERT INTO entries_fts(entries_fts) VALUES('rebuild')"); err != nil {
		t.Fatalf("rebuild fts: %v", err)
	}
	if _, err := db.Exec("INSERT INTO entries_trigram(entries_trigram) VALUES('rebuild')"); err != nil {
		t.Fatalf("rebuild trigram: %v", err)
	}
}

func strPtr(s string) *string { return &s }
func intPtr(i int) *int       { return &i }

// ---------------------------------------------------------------------------
// Suggest tests
// ---------------------------------------------------------------------------

func TestSuggest_ShortQuery(t *testing.T) {
	db := testDB(t)
	results, err := Suggest(context.Background(), db, SuggestParams{Q: "dr"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(results) != 0 {
		t.Errorf("expected empty results for short query, got %d", len(results))
	}
	if results == nil {
		t.Error("expected non-nil slice, got nil")
	}
}

func TestSuggest_SubstringMatch(t *testing.T) {
	db := testDB(t)
	results, err := Suggest(context.Background(), db, SuggestParams{Q: "dragon"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	// Should match: Adult Red Dragon, Pseudodragon, Young Blue Dragon, Dragon Cultist, Dragon Breath
	if len(results) != 5 {
		t.Errorf("expected 5 results for 'dragon', got %d", len(results))
		for _, r := range results {
			t.Logf("  %s: %s", r.GameID, r.Name)
		}
	}
}

func TestSuggest_CarriesItemCategory(t *testing.T) {
	db := testDB(t)
	// The plain /search/suggest path shares the same SELECT/scan as suggestShortQuery,
	// so this guards both against an off-by-one in the added category columns.
	results, err := Suggest(context.Background(), db, SuggestParams{Q: "striking"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	var s *Suggestion
	for i := range results {
		if results[i].Name == "Striking" {
			s = &results[i]
		}
	}
	if s == nil {
		t.Fatalf("Striking not in results: %+v", results)
	}
	if s.ItemCategory == nil || *s.ItemCategory != "Runes" ||
		s.ItemSubcategory == nil || *s.ItemSubcategory != "Fundamental Weapon Runes" {
		t.Errorf("category=%v subcategory=%v, want Runes / Fundamental Weapon Runes", s.ItemCategory, s.ItemSubcategory)
	}
}

func TestSuggest_TypeFilter(t *testing.T) {
	db := testDB(t)
	results, err := Suggest(context.Background(), db, SuggestParams{
		Q:     "dragon",
		Types: []string{"monsters"},
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	// Only monsters: Adult Red Dragon, Pseudodragon, Young Blue Dragon
	if len(results) != 3 {
		t.Errorf("expected 3 monster results, got %d", len(results))
	}
	for _, r := range results {
		if r.Type != "monsters" {
			t.Errorf("expected type=monsters, got %s for %s", r.Type, r.Name)
		}
	}
}

func TestSuggest_MultiTypeFilter(t *testing.T) {
	db := testDB(t)
	results, err := Suggest(context.Background(), db, SuggestParams{
		Q:     "dragon",
		Types: []string{"monsters", "npcs"},
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	// Monsters (3) + NPCs (1) = 4
	if len(results) != 4 {
		t.Errorf("expected 4 results for monsters+npcs, got %d", len(results))
	}
}

func TestSuggest_VersionFilter(t *testing.T) {
	db := testDB(t)
	results, err := Suggest(context.Background(), db, SuggestParams{
		Q:       "dragon",
		Types:   []string{"monsters"},
		Version: "1.2",
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	// Only monsters with 1.2: Adult Red Dragon, Pseudodragon (Young Blue has no 1.2)
	if len(results) != 2 {
		t.Errorf("expected 2 results with version=1.2, got %d", len(results))
		for _, r := range results {
			t.Logf("  %s: %s", r.GameID, r.Name)
		}
	}
}

func TestSuggest_LimitCap(t *testing.T) {
	db := testDB(t)
	results, err := Suggest(context.Background(), db, SuggestParams{
		Q:     "dragon",
		Limit: 2,
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(results) != 2 {
		t.Errorf("expected 2 results with limit=2, got %d", len(results))
	}
}

func TestSuggest_LimitDefault(t *testing.T) {
	db := testDB(t)
	results, err := Suggest(context.Background(), db, SuggestParams{
		Q:     "dragon",
		Limit: 0, // should default to 15
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	// All 5 entries match, and default limit (15) is higher
	if len(results) != 5 {
		t.Errorf("expected 5 results with default limit, got %d", len(results))
	}
}

func TestSuggest_ImageIncluded(t *testing.T) {
	db := testDB(t)
	results, err := Suggest(context.Background(), db, SuggestParams{
		Q:     "pseudodragon",
		Types: []string{"monsters"},
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(results) != 1 {
		t.Fatalf("expected 1 result, got %d", len(results))
	}
	if results[0].ImageS3Key == nil || *results[0].ImageS3Key != "images/Monsters/Pseudodragon.webp" {
		t.Errorf("expected image key, got %v", results[0].ImageS3Key)
	}
}

func TestSuggest_NoMatch(t *testing.T) {
	db := testDB(t)
	results, err := Suggest(context.Background(), db, SuggestParams{Q: "zzzznothing"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(results) != 0 {
		t.Errorf("expected 0 results, got %d", len(results))
	}
	if results == nil {
		t.Error("expected non-nil empty slice, got nil")
	}
}

func TestSuggest_WordBoundary(t *testing.T) {
	db := testDB(t)
	// "orc" matches substring: Orc Brute, Orc Warchief, Giant Porcupine, Orc Warrior
	results, err := Suggest(context.Background(), db, SuggestParams{
		Q:     "orc",
		Types: []string{"monsters"},
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(results) != 5 {
		t.Errorf("expected 5 results for 'orc' substring, got %d", len(results))
		for _, r := range results {
			t.Logf("  %s", r.Name)
		}
	}

	// "orc " (trailing space) should filter to word-boundary only — no Porcupine
	results, err = Suggest(context.Background(), db, SuggestParams{
		Q:     "orc ",
		Types: []string{"monsters"},
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(results) != 4 {
		t.Errorf("expected 4 results for 'orc ' word-boundary, got %d", len(results))
		for _, r := range results {
			t.Logf("  %s", r.Name)
		}
	}
	for _, r := range results {
		if r.Name == "Giant Porcupine" {
			t.Error("Porcupine should not match word-boundary 'orc '")
		}
	}
}

func TestSuggest_MultiWordPartial(t *testing.T) {
	db := testDB(t)
	// "orc w" — "orc" is complete word, "w" is partial substring
	results, err := Suggest(context.Background(), db, SuggestParams{
		Q:     "orc w",
		Types: []string{"monsters"},
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	// Should match: Orc Warchief, Orc Warrior (orc at word boundary + contains "w")
	if len(results) != 2 {
		t.Errorf("expected 2 results for 'orc w', got %d", len(results))
		for _, r := range results {
			t.Logf("  %s", r.Name)
		}
	}
}

func TestSuggest_PrefixMatchFirst(t *testing.T) {
	db := testDB(t)
	// "dragon" should return prefix matches (Dragon Cultist, Dragon Breath) before
	// substring matches (Adult Red Dragon, Pseudodragon, Young Blue Dragon)
	results, err := Suggest(context.Background(), db, SuggestParams{Q: "dragon"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(results) < 2 {
		t.Fatalf("expected at least 2 results, got %d", len(results))
	}
	// First results should be prefix matches
	for _, r := range results[:2] {
		if r.Name != "Dragon Breath" && r.Name != "Dragon Cultist" {
			t.Errorf("expected prefix match in first 2 results, got %q", r.Name)
		}
	}
}

// ---------------------------------------------------------------------------
// GetEntry tests
// ---------------------------------------------------------------------------

func TestGetEntry_Found(t *testing.T) {
	db := testDB(t)
	entry, err := GetEntry(context.Background(), db, "Monsters:100", "")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if entry == nil {
		t.Fatal("expected entry, got nil")
	}
	if entry.Name != "Adult Red Dragon" {
		t.Errorf("expected 'Adult Red Dragon', got %q", entry.Name)
	}
	if entry.GameID != "Monsters:100" {
		t.Errorf("expected game_id 'Monsters:100', got %q", entry.GameID)
	}
}

func TestGetEntry_NotFound(t *testing.T) {
	db := testDB(t)
	entry, err := GetEntry(context.Background(), db, "Monsters:99999", "")
	if err != nil {
		t.Fatalf("expected nil error for missing entry, got: %v", err)
	}
	if entry != nil {
		t.Errorf("expected nil entry, got %+v", entry)
	}
}

// ---------------------------------------------------------------------------
// GetAlternate tests
// ---------------------------------------------------------------------------

func TestGetAlternate_Found(t *testing.T) {
	db := testDB(t)
	// Orc Brute (400, legacy) → alternate remastered is Orc Scrapper (404)
	alt, err := GetAlternate(context.Background(), db, &Entry{GameID: "Monsters:400"}, "remastered")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if alt == nil || alt.GameID != "Monsters:404" {
		t.Errorf("expected Monsters:404, got %+v", alt)
	}
}

func TestGetAlternate_NotFound(t *testing.T) {
	db := testDB(t)
	// Adult Red Dragon has no alternates
	alt, err := GetAlternate(context.Background(), db, &Entry{GameID: "Monsters:100"}, "legacy")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if alt != nil {
		t.Errorf("expected none, got %+v", alt)
	}
}

func TestGetAlternate_WrongEdition(t *testing.T) {
	db := testDB(t)
	// Orc Brute (400) has a remastered alternate but not a legacy one
	alt, err := GetAlternate(context.Background(), db, &Entry{GameID: "Monsters:400"}, "legacy")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if alt != nil {
		t.Errorf("expected none for wrong edition, got %+v", alt)
	}
}

func TestGetAlternate_NonexistentEntry(t *testing.T) {
	db := testDB(t)
	alt, err := GetAlternate(context.Background(), db, &Entry{GameID: "Monsters:99999"}, "remastered")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if alt != nil {
		t.Errorf("expected none for nonexistent entry, got %+v", alt)
	}
}

// ---------------------------------------------------------------------------
// SuggestUnified tests
// ---------------------------------------------------------------------------

func TestSuggestUnified_WithAlternate(t *testing.T) {
	db := testDB(t)
	results, err := SuggestUnified(context.Background(), db, UnifiedSuggestParams{Q: "orc brute"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(results) != 1 {
		t.Fatalf("expected 1 result, got %d", len(results))
	}
	if results[0].Name != "Orc Brute" {
		t.Errorf("expected 'Orc Brute', got %q", results[0].Name)
	}
	if results[0].Alternate == nil {
		t.Fatal("expected alternate")
	}
	if results[0].Alternate.Name != "Orc Scrapper" {
		t.Errorf("expected alternate 'Orc Scrapper', got %q", results[0].Alternate.Name)
	}
}

// gql1.11: a row and its alternate carry price, price_cp, bulk and traits, so a
// picker on suggest/unified can show prices without a second call.
func TestSuggestUnified_CarriesPriceBulkTraits(t *testing.T) {
	db := testDB(t)
	for id, attrs := range map[string]string{
		"Monsters:400": `{"price":"15 gp","price_cp":1500,"bulk":"1","traits":["Versatile P"]}`,
		"Monsters:404": `{"bulk":"L","traits":[],"price_min":"340 gp","price_min_cp":34000,"price_max":"2,500 gp","price_max_cp":250000,"level_min":7,"level_max":13}`,
	} {
		if _, err := db.Exec(`UPDATE entries SET attrs = ? WHERE game_id = ?`, attrs, id); err != nil {
			t.Fatal(err)
		}
	}
	results, err := SuggestUnified(context.Background(), db, UnifiedSuggestParams{Q: "orc brute"})
	if err != nil || len(results) != 1 || results[0].Alternate == nil {
		t.Fatalf("want Orc Brute with an alternate, got %+v (err %v)", results, err)
	}
	r, alt := results[0], results[0].Alternate
	if deref(r.Price) != "15 gp" || r.PriceCp == nil || *r.PriceCp != 1500 || deref(r.Bulk) != "1" ||
		string(r.Traits) != `["Versatile P"]` {
		t.Errorf("primary: price=%v price_cp=%v bulk=%v traits=%s", r.Price, r.PriceCp, r.Bulk, r.Traits)
	}
	if alt.Price != nil || alt.PriceCp != nil || deref(alt.Bulk) != "L" || string(alt.Traits) != `[]` {
		t.Errorf("alternate: price=%v price_cp=%v bulk=%v traits=%s", alt.Price, alt.PriceCp, alt.Bulk, alt.Traits)
	}
	// zy2l: an item priced only per variant carries the range instead.
	if deref(alt.PriceMin) != "340 gp" || alt.PriceMinCp == nil || *alt.PriceMinCp != 34000 ||
		deref(alt.PriceMax) != "2,500 gp" || alt.PriceMaxCp == nil || *alt.PriceMaxCp != 250000 {
		t.Errorf("alternate range: min=%v/%v max=%v/%v", alt.PriceMin, alt.PriceMinCp, alt.PriceMax, alt.PriceMaxCp)
	}
	if alt.LevelMin == nil || *alt.LevelMin != 7 || alt.LevelMax == nil || *alt.LevelMax != 13 {
		t.Errorf("alternate level range: min=%v max=%v", alt.LevelMin, alt.LevelMax)
	}
	if r.PriceMin != nil || r.PriceMax != nil || r.LevelMin != nil {
		t.Errorf("primary has its own price, want no range: min=%v max=%v", r.PriceMin, r.PriceMax)
	}
}

func TestSuggestUnified_SameNameRemasteredWins(t *testing.T) {
	db := testDB(t)
	results, err := SuggestUnified(context.Background(), db, UnifiedSuggestParams{Q: "kobold warrior"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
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
				t.Errorf("expected legacy alternate, got %v", s.Alternate.Edition)
			}
		}
	}
	if kobolds != 1 {
		t.Errorf("expected 1 Kobold Warrior, got %d", kobolds)
	}
}

func TestDeduplicateUnified_LegacyOnlyMatchSwapsToRemastered(t *testing.T) {
	legacy := "legacy"
	remastered := "remastered"

	// Only the legacy entry appeared in search results (matched the query).
	// The remastered alternate is attached via JOIN but didn't match the query itself.
	rawRows := []unifiedRawRow{
		{
			primary:   UnifiedSuggestion{GameID: "Monsters:OLD", Name: "Orc Brute", Type: "monsters", Edition: &legacy},
			alternate: &UnifiedSuggestion{GameID: "Monsters:NEW", Name: "Orc Scrapper", Type: "monsters", Edition: &remastered},
		},
	}

	results := deduplicateUnified(rawRows, 15)
	if len(results) != 1 {
		t.Fatalf("expected 1 result, got %d", len(results))
	}
	r := results[0]
	if r.Name != "Orc Scrapper" {
		t.Errorf("expected remastered 'Orc Scrapper' as primary, got %q", r.Name)
	}
	if r.Edition == nil || *r.Edition != "remastered" {
		t.Errorf("expected remastered edition, got %v", r.Edition)
	}
	if r.Alternate == nil {
		t.Fatal("expected legacy alternate")
	}
	if r.Alternate.Name != "Orc Brute" {
		t.Errorf("expected legacy 'Orc Brute' as alternate, got %q", r.Alternate.Name)
	}
}

func TestDeduplicateUnified_RemasteredPrimaryUnchanged(t *testing.T) {
	legacy := "legacy"
	remastered := "remastered"

	// Remastered is already primary — should stay unchanged.
	rawRows := []unifiedRawRow{
		{
			primary:   UnifiedSuggestion{GameID: "Monsters:NEW", Name: "Wolf", Type: "monsters", Edition: &remastered},
			alternate: &UnifiedSuggestion{GameID: "Monsters:OLD", Name: "Wolf", Type: "monsters", Edition: &legacy},
		},
	}

	results := deduplicateUnified(rawRows, 15)
	if len(results) != 1 {
		t.Fatalf("expected 1 result, got %d", len(results))
	}
	if results[0].Name != "Wolf" || *results[0].Edition != "remastered" {
		t.Error("remastered primary should be unchanged")
	}
	if results[0].Alternate == nil || *results[0].Alternate.Edition != "legacy" {
		t.Error("legacy alternate should be preserved")
	}
}

// Both editions matched, legacy row first: the promoted remastered primary must
// be its own full row (category, matched_variant), not the bare JOIN stub.
func TestDeduplicateUnified_LegacyFirstKeepsRemasteredFullRow(t *testing.T) {
	legacy, remastered := "legacy", "remastered"
	cat, lesser := "Consumables", "Healing Potion (Lesser)"
	full := UnifiedSuggestion{GameID: "NEW", Name: "Healing Potion", Edition: &remastered, ItemCategory: &cat, MatchedVariant: &lesser}
	rawRows := []unifiedRawRow{
		{
			primary:   UnifiedSuggestion{GameID: "OLD", Name: "Healing Potion", Edition: &legacy, ItemCategory: &cat, MatchedVariant: &lesser},
			alternate: &UnifiedSuggestion{GameID: "NEW", Name: "Healing Potion", Edition: &remastered},
		},
		{primary: full, alternate: &UnifiedSuggestion{GameID: "OLD", Name: "Healing Potion", Edition: &legacy}},
	}

	results := deduplicateUnified(rawRows, 15)
	if len(results) != 1 {
		t.Fatalf("expected 1 result, got %d", len(results))
	}
	r := results[0]
	if r.GameID != "NEW" || r.MatchedVariant == nil || *r.MatchedVariant != lesser || r.ItemCategory == nil {
		t.Errorf("remastered primary lost its row fields: %+v", r)
	}
	if r.Alternate == nil || r.Alternate.GameID != "OLD" || r.Alternate.MatchedVariant == nil || r.Alternate.ItemCategory == nil {
		t.Errorf("expected full legacy alternate, got %+v", r.Alternate)
	}

	// Remastered first: no swap, and the matched legacy alternate is its full row too.
	results = deduplicateUnified([]unifiedRawRow{rawRows[1], rawRows[0]}, 15)
	if len(results) != 1 || results[0].GameID != "NEW" || results[0].MatchedVariant == nil {
		t.Fatalf("remastered-first: unexpected %+v", results)
	}
	if a := results[0].Alternate; a == nil || a.GameID != "OLD" || a.MatchedVariant == nil || a.ItemCategory == nil {
		t.Errorf("remastered-first: expected full legacy alternate, got %+v", a)
	}
}

// Two legacy printings share one remaster: the second is listed on its own, not dropped (154t).
func TestDeduplicateUnified_SharedAlternate(t *testing.T) {
	legacy, remastered := "legacy", "remastered"
	remaster := UnifiedSuggestion{GameID: "NEW", Name: "Shadow Giant", Edition: &remastered}
	first := UnifiedSuggestion{GameID: "OLD1", Name: "Shadow Giant", Edition: &legacy}
	second := UnifiedSuggestion{GameID: "OLD2", Name: "Shadow Giant", Edition: &legacy}
	rawRows := []unifiedRawRow{
		{primary: remaster, alternate: &first},
		{primary: first, alternate: &remaster},
		{primary: second, alternate: &remaster},
	}
	for range rawRows {
		results := deduplicateUnified(rawRows, 15)
		shown := map[string]int{}
		for _, r := range results {
			shown[r.GameID]++
			if r.Alternate != nil {
				shown[r.Alternate.GameID]++
			}
		}
		if len(results) != 2 || len(shown) != 3 || shown["NEW"] != 1 || shown["OLD1"] != 1 || shown["OLD2"] != 1 {
			t.Errorf("starting with %s: each entry should be shown once, got %v in %d rows", rawRows[0].primary.GameID, shown, len(results))
		}
		rawRows = append(rawRows[1:], rawRows[0])
	}
}

// An entry with two partners has a row for each: shown as the first's alternate, it isn't listed again (154t).
func TestDeduplicateUnified_TwoAlternates(t *testing.T) {
	legacy, remastered := "legacy", "remastered"
	old := UnifiedSuggestion{GameID: "OLD", Name: "Python", Edition: &legacy}
	first := UnifiedSuggestion{GameID: "NEW1", Name: "Python", Edition: &remastered}
	second := UnifiedSuggestion{GameID: "NEW2", Name: "Python", Edition: &remastered}
	results := deduplicateUnified([]unifiedRawRow{
		{primary: second},
		{primary: old, alternate: &first},
		{primary: old, alternate: &second},
	}, 15)
	if len(results) != 2 || results[0].GameID != "NEW2" || results[1].GameID != "NEW1" {
		t.Errorf("want NEW2, then NEW1 with OLD, got %+v", results)
	}
}

func TestSuggestUnified_ShortQuery(t *testing.T) {
	db := testDB(t)
	// 2-char query should work via LIKE
	results, err := SuggestUnified(context.Background(), db, UnifiedSuggestParams{Q: "or"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(results) == 0 {
		t.Error("expected results for 2-char query 'or'")
	}
}

func TestSuggestUnified_TypeFilter(t *testing.T) {
	db := testDB(t)
	results, err := SuggestUnified(context.Background(), db, UnifiedSuggestParams{
		Q:     "dragon",
		Types: []string{"spells"},
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	for _, s := range results {
		if s.Type != "spells" {
			t.Errorf("expected type=spells, got %q for %q", s.Type, s.Name)
		}
	}
}

func TestSuggestUnified_CarriesItemCategory(t *testing.T) {
	db := testDB(t)
	// An item row carries item_category/item_subcategory (as first-class as traits).
	results, err := SuggestUnified(context.Background(), db, UnifiedSuggestParams{Q: "striking"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	var striking *UnifiedSuggestion
	for i := range results {
		if results[i].Name == "Striking" {
			striking = &results[i]
		}
	}
	if striking == nil {
		t.Fatalf("Striking not in results: %+v", results)
	}
	if striking.ItemCategory == nil || *striking.ItemCategory != "Runes" {
		t.Errorf("item_category = %v, want Runes", striking.ItemCategory)
	}
	if striking.ItemSubcategory == nil || *striking.ItemSubcategory != "Fundamental Weapon Runes" {
		t.Errorf("item_subcategory = %v, want Fundamental Weapon Runes", striking.ItemSubcategory)
	}

	// A creature has no item_category → nil (omitted from JSON).
	cres, err := SuggestUnified(context.Background(), db, UnifiedSuggestParams{Q: "dragon"})
	if err != nil {
		t.Fatal(err)
	}
	for _, s := range cres {
		if s.Type != "equipment" && s.Type != "armor" && s.ItemCategory != nil {
			t.Errorf("%s (%s) should have nil item_category, got %v", s.Name, s.Type, *s.ItemCategory)
		}
	}
}

func TestSuggestUnified_VersionFilter(t *testing.T) {
	db := testDB(t)
	// Young Blue Dragon (Monsters:102) has no 1.2 version
	results, err := SuggestUnified(context.Background(), db, UnifiedSuggestParams{
		Q:       "dragon",
		Version: "1.2",
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	for _, s := range results {
		if s.GameID == "Monsters:102" {
			t.Error("Young Blue Dragon should be excluded (no 1.2 version)")
		}
	}
}

func TestSuggestUnified_LimitClamping(t *testing.T) {
	db := testDB(t)
	results, err := SuggestUnified(context.Background(), db, UnifiedSuggestParams{Q: "orc", Limit: 0})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(results) > 15 {
		t.Errorf("limit=0 should clamp to 15, got %d results", len(results))
	}

	results, err = SuggestUnified(context.Background(), db, UnifiedSuggestParams{Q: "orc", Limit: 100})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(results) > 15 {
		t.Errorf("limit=100 should clamp to 15, got %d results", len(results))
	}
}

func TestSuggestUnified_EmptyQuery(t *testing.T) {
	db := testDB(t)
	results, err := SuggestUnified(context.Background(), db, UnifiedSuggestParams{Q: ""})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(results) != 0 {
		t.Errorf("expected empty results, got %d", len(results))
	}
}

// ---------------------------------------------------------------------------
// Search tests
// ---------------------------------------------------------------------------

func TestSearch_NoFilters(t *testing.T) {
	db := testDB(t)
	result, err := Search(context.Background(), db, SearchParams{})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if result.Total != 18 {
		t.Errorf("expected 18 total entries, got %d", result.Total)
	}
}

func TestSearch_FTSQuery(t *testing.T) {
	db := testDB(t)
	result, err := Search(context.Background(), db, SearchParams{Q: "dragon"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if result.Total == 0 {
		t.Fatal("expected results for 'dragon'")
	}
	found := false
	for _, e := range result.Results {
		if e.Type == "spells" && e.Name == "Dragon Breath" {
			found = true
			break
		}
	}
	if !found {
		t.Error("expected to find 'Dragon Breath' spell in search results for 'dragon'")
	}
}

// The best match is stored last (9163): the exact name, though BM25 alone puts the name with the word twice first,
// then names holding the word, then a mention, though it repeats the word most.
func TestSearch_RanksByRelevance(t *testing.T) {
	db := testDB(t)
	if _, err := db.Exec(`INSERT INTO entries(id, game_id, type, name, current_schema_version, base_path, s3_key, source, search_text) VALUES
			(901, 'r1', 'monsters', 'Flame Drake', '1.3', '', '', 'Bestiary', 'fire ball fire ball fire ball fire ball fire ball fire ball'),
			(902, 'r2', 'equipment', 'Necklace of Fire Ball Beads', '1.3', '', '', 'Bestiary', ''),
			(903, 'r3', 'feats', 'Fire Ball Fire Ball', '1.3', '', '', 'Bestiary', ''),
			(904, 'r4', 'spells', 'Fire Ball', '1.3', '', '', 'Bestiary', '');
		INSERT INTO entries_fts(entries_fts) VALUES('rebuild')`); err != nil {
		t.Fatal(err)
	}
	const want = "Fire Ball,Fire Ball Fire Ball,Necklace of Fire Ball Beads,Flame Drake"
	for _, q := range []string{"fire ball", "  FIRE   Ball "} {
		var paged []string
		for i := range 4 {
			res, err := Search(context.Background(), db, SearchParams{Q: q, Limit: 1, Offset: i})
			paged = append(paged, searchNames(t, res, err)...)
			if res.Total != 4 {
				t.Errorf("q=%q: total %d", q, res.Total)
			}
		}
		if got := strings.Join(paged, ","); got != want {
			t.Errorf("q=%q:\ngot  %s\nwant %s", q, got, want)
		}
	}
}

// A q of only spaces is no q: every entry, by name.
func TestSearch_BlankQuery(t *testing.T) {
	db := testDB(t)
	res, err := Search(context.Background(), db, SearchParams{Q: "  "})
	none, noneErr := Search(context.Background(), db, SearchParams{})
	if got, want := searchNames(t, res, err), searchNames(t, none, noneErr); !slices.Equal(got, want) {
		t.Errorf("got %v, want %v", got, want)
	}
}

func TestSearch_TypeFilter(t *testing.T) {
	db := testDB(t)
	result, err := Search(context.Background(), db, SearchParams{Types: []string{"monsters"}})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	for _, e := range result.Results {
		if e.Type != "monsters" {
			t.Errorf("expected type=monsters, got %q for %q", e.Type, e.Name)
		}
	}
}

// Repeated types OR together, so one search spans several item tables (vidi).
func TestSearch_MultiTypeFilter(t *testing.T) {
	db := testDB(t)
	result, err := Search(context.Background(), db, SearchParams{Q: "dragon", Types: []string{"npcs", "spells"}})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	got := map[string]bool{}
	for _, e := range result.Results {
		got[e.Type] = true
	}
	if len(got) != 2 || !got["npcs"] || !got["spells"] || result.Total != 2 {
		t.Errorf("want npcs+spells only (2 rows), got types %v total %d", got, result.Total)
	}
}

func TestAfflictionFilter_KeepsOnlyAfflictions(t *testing.T) {
	// agle: affliction=1 keeps rows with attrs.affliction_type and drops the rest of
	// the requested types, so curses, diseases and poisons rank in one search.
	db := testDB(t)
	if _, err := db.Exec(`UPDATE entries SET attrs = json_set(attrs, '$.affliction_type', 'poison',
		'$.save_dc', 17, '$.save_type', 'Fort') WHERE game_id = 'Monsters:400'`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`UPDATE entries SET attrs = json_set(attrs, '$.save_dc', 15, '$.save_type', 'Will')
		WHERE game_id = 'Monsters:404'`); err != nil {
		t.Fatal(err)
	}
	res, err := Search(context.Background(), db, SearchParams{Affliction: true, Limit: 100})
	if err != nil || res.Total != 1 || res.Results[0].GameID != "Monsters:400" {
		t.Fatalf("Search: want only Monsters:400, got total %d (err %v)", res.Total, err)
	}
	rows, err := SuggestUnified(context.Background(), db, UnifiedSuggestParams{Affliction: true})
	if err != nil || len(rows) != 1 {
		t.Fatalf("SuggestUnified browse: want 1 row, got %+v (err %v)", rows, err)
	}
	if r := rows[0]; r.SaveDC == nil || *r.SaveDC != 17 || deref(r.SaveType) != "Fort" {
		t.Errorf("save: dc=%v type=%v", r.SaveDC, r.SaveType)
	}
	rows, err = SuggestUnified(context.Background(), db, UnifiedSuggestParams{Q: "orc brute", Affliction: true})
	if err != nil || len(rows) != 1 || rows[0].GameID != "Monsters:400" {
		t.Fatalf("SuggestUnified q: want Monsters:400 only, got %+v (err %v)", rows, err)
	}
	if alt := rows[0].Alternate; alt == nil || alt.SaveDC == nil || *alt.SaveDC != 15 || deref(alt.SaveType) != "Will" {
		t.Errorf("alternate save: %+v", alt)
	}
}

func TestSuggestUnified_SpellType(t *testing.T) {
	db := testDB(t)
	for id, typ := range map[string]string{"Monsters:400": "focus", "Monsters:404": "cantrip"} {
		if _, err := db.Exec(`UPDATE entries SET attrs = json_set(attrs, '$.spell_type', ?) WHERE game_id = ?`, typ, id); err != nil {
			t.Fatal(err)
		}
	}
	rows, err := SuggestUnified(context.Background(), db, UnifiedSuggestParams{Q: "orc brute"})
	if err != nil || len(rows) != 1 || rows[0].Alternate == nil {
		t.Fatalf("want one row with its alternate, got %+v (err %v)", rows, err)
	}
	got := map[string]string{rows[0].GameID: deref(rows[0].SpellType), rows[0].Alternate.GameID: deref(rows[0].Alternate.SpellType)}
	if got["Monsters:400"] != "focus" || got["Monsters:404"] != "cantrip" {
		t.Errorf("spell_type = %v", got)
	}
}

func TestSearch_SourceFilter(t *testing.T) {
	db := testDB(t)
	result, err := Search(context.Background(), db, SearchParams{Source: "Bestiary"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	for _, e := range result.Results {
		if *e.Source != "Bestiary" {
			t.Errorf("expected source=Bestiary, got %q", *e.Source)
		}
	}
}

func TestSearch_SourceFilterListsReprints(t *testing.T) {
	db := testDB(t)
	names := func(source string) []string {
		result, err := Search(context.Background(), db, SearchParams{Source: source})
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		var out []string
		for _, e := range result.Results {
			out = append(out, e.Name)
		}
		return out
	}
	// An index built before entry_sources: only sources[0] matches.
	firstBook := names("Bestiary")
	if got := names("Bestiary 2"); len(got) != 0 {
		t.Fatalf("without entry_sources, got %v", got)
	}
	if _, err := db.Exec(`CREATE TABLE entry_sources (game_id TEXT NOT NULL, source TEXT NOT NULL, page INTEGER, PRIMARY KEY (game_id, source));
		INSERT INTO entry_sources VALUES ('Monsters:100', 'Bestiary', 10), ('Monsters:100', 'Bestiary 2', 99);`); err != nil {
		t.Fatalf("entry_sources: %v", err)
	}
	if got := names("Bestiary 2"); !slices.Equal(got, []string{"Adult Red Dragon"}) {
		t.Errorf("reprint not listed under its second book: %v", got)
	}
	// Records with no entry_sources rows still match on sources[0].
	if got := names("Bestiary"); !slices.Equal(got, firstBook) {
		t.Errorf("first-book listing changed with entry_sources: %v, want %v", got, firstBook)
	}
}

func TestSearch_EditionFilter(t *testing.T) {
	db := testDB(t)
	result, err := Search(context.Background(), db, SearchParams{Edition: "legacy"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if result.Total == 0 {
		t.Error("expected legacy results")
	}
	for _, e := range result.Results {
		if *e.Edition != "legacy" {
			t.Errorf("expected edition=legacy, got %q", *e.Edition)
		}
	}
}

func TestSearch_LevelExact(t *testing.T) {
	db := testDB(t)
	result, err := Search(context.Background(), db, SearchParams{Level: "14"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if result.Total != 1 {
		t.Fatalf("expected 1 result for level=14, got %d", result.Total)
	}
	if result.Results[0].Name != "Adult Red Dragon" {
		t.Errorf("expected Adult Red Dragon, got %q", result.Results[0].Name)
	}
}

func TestSearch_LevelRange(t *testing.T) {
	db := testDB(t)
	result, err := Search(context.Background(), db, SearchParams{Level: "0-2"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	for _, e := range result.Results {
		if e.Level == nil || *e.Level < 0 || *e.Level > 2 {
			t.Errorf("entry %q level %v outside range 0-2", e.Name, e.Level)
		}
	}
}

func TestSearch_Pagination(t *testing.T) {
	db := testDB(t)
	page1, err := Search(context.Background(), db, SearchParams{Limit: 3, Offset: 0})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	page2, err := Search(context.Background(), db, SearchParams{Limit: 3, Offset: 3})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(page1.Results) != 3 {
		t.Errorf("expected 3 results on page 1, got %d", len(page1.Results))
	}
	if len(page2.Results) != 3 {
		t.Errorf("expected 3 results on page 2, got %d", len(page2.Results))
	}
	// Pages should not overlap
	page1IDs := map[string]bool{}
	for _, r := range page1.Results {
		page1IDs[r.GameID] = true
	}
	for _, r := range page2.Results {
		if page1IDs[r.GameID] {
			t.Errorf("page 2 contains overlapping game ID: %s", r.GameID)
		}
	}
}

func TestSearch_DefaultLimit(t *testing.T) {
	db := testDB(t)
	result, err := Search(context.Background(), db, SearchParams{Limit: 0})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	// Default limit is 20, we have 18 entries
	if len(result.Results) != 18 {
		t.Errorf("expected all 18 entries with default limit, got %d", len(result.Results))
	}
}

// ---------------------------------------------------------------------------
// List tests
// ---------------------------------------------------------------------------

func TestList_ByType(t *testing.T) {
	db := testDB(t)
	result, err := List(context.Background(), db, ListParams{Type: "npcs", Limit: 10})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if result.Total != 1 {
		t.Errorf("expected 1 npc, got %d", result.Total)
	}
	if result.Results[0].Name != "Dragon Cultist" {
		t.Errorf("expected Dragon Cultist, got %q", result.Results[0].Name)
	}
}

func TestList_WithEditionFilter(t *testing.T) {
	db := testDB(t)
	result, err := List(context.Background(), db, ListParams{Type: "monsters", Edition: "legacy", Limit: 20})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	for _, e := range result.Results {
		if *e.Edition != "legacy" {
			t.Errorf("expected legacy edition, got %q for %q", *e.Edition, e.Name)
		}
	}
}

// ---------------------------------------------------------------------------
// GetVersions tests
// ---------------------------------------------------------------------------

func TestGetVersions_Found(t *testing.T) {
	db := testDB(t)
	versions, err := GetVersions(context.Background(), db, &Entry{GameID: "Monsters:100"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(versions) != 2 {
		t.Fatalf("expected 2 versions for Monsters:100, got %d", len(versions))
	}
	// Ordered by schema_version
	if versions[0].SchemaVersion != "1.2" {
		t.Errorf("expected first version 1.2, got %q", versions[0].SchemaVersion)
	}
	if versions[1].SchemaVersion != "1.3" {
		t.Errorf("expected second version 1.3, got %q", versions[1].SchemaVersion)
	}
}

func TestGetVersions_NotFound(t *testing.T) {
	db := testDB(t)
	versions, err := GetVersions(context.Background(), db, &Entry{GameID: "Monsters:99999"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(versions) != 0 {
		t.Errorf("expected 0 versions, got %d", len(versions))
	}
}

func TestGetVersions_SingleVersion(t *testing.T) {
	db := testDB(t)
	// Young Blue Dragon only has 1.3
	versions, err := GetVersions(context.Background(), db, &Entry{GameID: "Monsters:102"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(versions) != 1 {
		t.Fatalf("expected 1 version, got %d", len(versions))
	}
	if versions[0].SchemaVersion != "1.3" {
		t.Errorf("expected 1.3, got %q", versions[0].SchemaVersion)
	}
}

// ---------------------------------------------------------------------------
// Types tests
// ---------------------------------------------------------------------------

func TestTypes(t *testing.T) {
	db := testDB(t)
	types, err := Types(context.Background(), db)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(types) != 6 {
		t.Fatalf("expected 6 types (armor, equipment, hazards, monsters, npcs, spells), got %d", len(types))
	}
	typeMap := map[string]int{}
	for _, tc := range types {
		typeMap[tc.Type] = tc.Count
	}
	if typeMap["monsters"] != 10 {
		t.Errorf("expected 10 monsters, got %d", typeMap["monsters"])
	}
	if typeMap["npcs"] != 1 {
		t.Errorf("expected 1 npc, got %d", typeMap["npcs"])
	}
	if typeMap["spells"] != 1 {
		t.Errorf("expected 1 spell, got %d", typeMap["spells"])
	}
}

// ---------------------------------------------------------------------------
// Sources tests
// ---------------------------------------------------------------------------

func TestSources(t *testing.T) {
	db := testDB(t)
	sources, err := Sources(context.Background(), db)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(sources) != 4 {
		t.Fatalf("expected 4 sources, got %d", len(sources))
	}
	// Verify ordering (alphabetical)
	names := make([]string, len(sources))
	for i, s := range sources {
		name, ok := s["name"].(string)
		if !ok {
			t.Fatalf("source at index %d has missing or invalid name", i)
		}
		names[i] = name
	}
	for i := 1; i < len(names); i++ {
		if names[i] < names[i-1] {
			t.Errorf("sources not sorted: %v", names)
			break
		}
	}
}

// ---------------------------------------------------------------------------
// Search traits filter tests
// ---------------------------------------------------------------------------

func TestSearch_SingleTrait(t *testing.T) {
	db := testDB(t)
	result, err := Search(context.Background(), db, SearchParams{Traits: "Dragon"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if result.Total != 2 {
		t.Errorf("expected 2 results with Dragon trait, got %d", result.Total)
	}
	for _, e := range result.Results {
		if e.Name != "Adult Red Dragon" && e.Name != "Young Blue Dragon" {
			t.Errorf("unexpected entry %q in Dragon trait results", e.Name)
		}
	}
}

func TestSearch_MultipleTraits(t *testing.T) {
	db := testDB(t)
	// Both traits must match (AND logic)
	result, err := Search(context.Background(), db, SearchParams{Traits: "Dragon,Fire"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if result.Total != 1 {
		t.Fatalf("expected 1 result with Dragon+Fire traits, got %d", result.Total)
	}
	if result.Results[0].Name != "Adult Red Dragon" {
		t.Errorf("expected Adult Red Dragon, got %q", result.Results[0].Name)
	}
}

func TestSearch_TraitNoMatch(t *testing.T) {
	db := testDB(t)
	result, err := Search(context.Background(), db, SearchParams{Traits: "Undead"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if result.Total != 0 {
		t.Errorf("expected 0 results for Undead trait, got %d", result.Total)
	}
}

// ---------------------------------------------------------------------------
// Facets + trait-suggest + attr-filter tests
// ---------------------------------------------------------------------------

func TestFacets_CategoriesAndSubcategories(t *testing.T) {
	db := testDB(t)
	facets, err := Facets(context.Background(), db, []string{"equipment", "armor"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	want := map[string][]string{
		"Runes":       {"Fundamental Weapon Runes", "Property Runes"}, // sorted
		"Consumables": {"Potions"},
		"Armor":       {"Base Armor"},
	}
	if len(facets) != len(want) {
		t.Fatalf("expected %d categories, got %d (%v)", len(want), len(facets), facets)
	}
	for cat, subs := range want {
		if !slices.Equal(facets[cat], subs) {
			t.Errorf("category %q: want %v, got %v", cat, subs, facets[cat])
		}
	}
}

func TestFacets_TypeFilter(t *testing.T) {
	db := testDB(t)
	facets, err := Facets(context.Background(), db, []string{"armor"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(facets) != 1 || !slices.Equal(facets["Armor"], []string{"Base Armor"}) {
		t.Errorf("expected only Armor->[Base Armor], got %v", facets)
	}
}

func TestFacets_ExcludesCreatures(t *testing.T) {
	db := testDB(t)
	facets, err := Facets(context.Background(), db, nil)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	// Creatures carry no item_category, so only the 3 item categories appear.
	if len(facets) != 3 {
		t.Errorf("expected 3 item categories, got %d (%v)", len(facets), facets)
	}
}

func TestSuggestTraits_Base(t *testing.T) {
	db := testDB(t)
	traits, err := SuggestTraits(context.Background(), db, TraitSuggestParams{Types: []string{"equipment"}})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	// Distinct traits across the 3 equipment items (armor "Comfort" excluded), sorted.
	if !slices.Equal(traits, []string{"Cold", "Evocation", "Healing", "Magical"}) {
		t.Errorf("unexpected traits: %v", traits)
	}
}

func TestSuggestTraits_CoOccurrence(t *testing.T) {
	db := testDB(t)
	// Only Frost carries Cold → co-occurring traits are Evocation, Magical.
	traits, err := SuggestTraits(context.Background(), db, TraitSuggestParams{Types: []string{"equipment"}, Selected: []string{"Cold"}})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !slices.Equal(traits, []string{"Evocation", "Magical"}) {
		t.Errorf("want [Evocation Magical], got %v", traits)
	}
}

func TestSuggestTraits_ExcludesSelectedCaseInsensitive(t *testing.T) {
	db := testDB(t)
	// Lowercase "magical" must match + be excluded from the output.
	traits, err := SuggestTraits(context.Background(), db, TraitSuggestParams{Types: []string{"equipment"}, Selected: []string{"magical"}})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	for _, tr := range traits {
		if strings.EqualFold(tr, "magical") {
			t.Fatalf("selected trait must be excluded, got %v", traits)
		}
	}
	if !slices.Equal(traits, []string{"Cold", "Evocation", "Healing"}) {
		t.Errorf("unexpected traits: %v", traits)
	}
}

func TestSuggestTraits_Prefix(t *testing.T) {
	db := testDB(t)
	traits, err := SuggestTraits(context.Background(), db, TraitSuggestParams{Types: []string{"equipment"}, Q: "ev"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !slices.Equal(traits, []string{"Evocation"}) {
		t.Errorf("want [Evocation], got %v", traits)
	}
}

func TestSuggest_CategoryFilter(t *testing.T) {
	db := testDB(t)
	got, err := Suggest(context.Background(), db, SuggestParams{Q: "frost", Category: "Runes"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(got) != 1 || got[0].Name != "Frost" {
		t.Errorf("want [Frost], got %v", got)
	}
	none, err := Suggest(context.Background(), db, SuggestParams{Q: "frost", Category: "Armor"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(none) != 0 {
		t.Errorf("want no results for Frost filtered to Armor, got %v", none)
	}
}

func TestSuggest_ComplexityFilter(t *testing.T) {
	db := testDB(t)
	// Both hazards match "trap"; the complexity filter must split them.
	simple, err := Suggest(context.Background(), db, SuggestParams{Q: "trap", Complexity: "Simple"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(simple) != 1 || simple[0].Name != "Spectral Trap" {
		t.Errorf("want [Spectral Trap] for Simple, got %v", simple)
	}
	complex, err := Suggest(context.Background(), db, SuggestParams{Q: "trap", Complexity: "Complex"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(complex) != 1 || complex[0].Name != "Clockwork Trap" {
		t.Errorf("want [Clockwork Trap] for Complex, got %v", complex)
	}
}

func TestSearch_ComplexityFilter(t *testing.T) {
	db := testDB(t)
	// Filter-only (no q): "Simple hazards of level 2" — complexity + level together.
	res, err := Search(context.Background(), db, SearchParams{Types: []string{"hazards"}, Complexity: "Simple", Level: ""})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if res.Total != 1 || len(res.Results) != 1 || res.Results[0].Name != "Spectral Trap" {
		t.Errorf("want [Spectral Trap], got total=%d %v", res.Total, res.Results)
	}
}

func TestSuggest_TraitFilterCaseInsensitive(t *testing.T) {
	db := testDB(t)
	got, err := Suggest(context.Background(), db, SuggestParams{Q: "frost", Traits: "cold"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(got) != 1 || got[0].Name != "Frost" {
		t.Errorf("want [Frost] for trait 'cold', got %v", got)
	}
}

func TestSearch_CategorySubcategoryFilter(t *testing.T) {
	db := testDB(t)
	res, err := Search(context.Background(), db, SearchParams{Category: "Runes", Subcategory: "Property Runes"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if res.Total != 1 || len(res.Results) != 1 || res.Results[0].Name != "Frost" {
		t.Errorf("want [Frost], got total=%d %v", res.Total, res.Results)
	}
}

func TestSuggestTraits_LimitCap(t *testing.T) {
	db := testDB(t)
	// Seed one entry carrying 51 distinct traits (isolated via a unique type) so
	// the >50 clamp is load-bearing: without it this returns 51 and the test fails.
	names := make([]string, 51)
	for i := range names {
		names[i] = fmt.Sprintf("t%02d", i)
	}
	attrs, err := json.Marshal(map[string][]string{"traits": names})
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	if _, err := db.Exec(`INSERT INTO entries(game_id, type, name, current_schema_version, base_path, s3_key, source, edition, attrs, search_text)
		VALUES('Gadget:1','gadget','Widget','1.0','g/w.json','json/g/1.0/w.json','Player Core','remastered',?,'Widget')`, string(attrs)); err != nil {
		t.Fatalf("insert: %v", err)
	}
	traits, err := SuggestTraits(context.Background(), db, TraitSuggestParams{Types: []string{"gadget"}, Limit: 100})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(traits) != 50 {
		t.Errorf("51 distinct traits with Limit:100 must clamp to 50, got %d", len(traits))
	}
}

func TestFacets_CategoryWithoutSubcategory(t *testing.T) {
	db := testDB(t)
	// An item with item_category set but no item_subcategory must still list,
	// with an empty subcategory slice.
	if _, err := db.Exec(`INSERT INTO entries(game_id, type, name, current_schema_version, base_path, s3_key, source, edition, attrs, search_text)
		VALUES('Equipment:910','equipment','Bag of Holding','1.0','equipment/gear/bag.json','json/equipment/1.0/gear/bag.json','Player Core','remastered','{"item_category":"Adventuring Gear"}','Bag of Holding')`); err != nil {
		t.Fatalf("insert: %v", err)
	}
	facets, err := Facets(context.Background(), db, []string{"equipment"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	subs, ok := facets["Adventuring Gear"]
	if !ok {
		t.Fatalf("expected 'Adventuring Gear' category to list, got %v", facets)
	}
	if len(subs) != 0 {
		t.Errorf("expected empty subcategory slice, got %v", subs)
	}
}

func TestSuggest_ShortQueryWithFilter(t *testing.T) {
	db := testDB(t)
	// The <3-char path uses exact name match (no trigram) — insert a short-named
	// item so we can drive it with a filter. Exact match needs no FTS rebuild.
	if _, err := db.Exec(`INSERT INTO entries(game_id, type, name, current_schema_version, base_path, s3_key, source, edition, attrs, search_text)
		VALUES('Equipment:920','equipment','Xy','1.0','equipment/rune/xy.json','json/equipment/1.0/rune/xy.json','Player Core','remastered','{"traits":["Magical"],"item_category":"Runes","item_subcategory":"Property Runes"}','Xy')`); err != nil {
		t.Fatalf("insert: %v", err)
	}
	got, err := Suggest(context.Background(), db, SuggestParams{Q: "Xy", Category: "Runes"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(got) != 1 || got[0].Name != "Xy" {
		t.Errorf("want [Xy] for short query + Category=Runes, got %v", got)
	}
	none, err := Suggest(context.Background(), db, SuggestParams{Q: "Xy", Category: "Armor"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(none) != 0 {
		t.Errorf("want no results for Xy filtered to Armor, got %v", none)
	}
}

func TestSuggestUnified_AttrFilter(t *testing.T) {
	db := testDB(t)
	got, err := SuggestUnified(context.Background(), db, UnifiedSuggestParams{Q: "frost", Category: "Runes"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(got) != 1 || got[0].Name != "Frost" {
		t.Errorf("want [Frost], got %v", got)
	}
	none, err := SuggestUnified(context.Background(), db, UnifiedSuggestParams{Q: "frost", Category: "Armor"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(none) != 0 {
		t.Errorf("want no results for Frost filtered to Armor, got %v", none)
	}
}

func TestSuggestTraits_FacetNarrows(t *testing.T) {
	db := testDB(t)
	// Category narrows co-occurrence: Consumables → only Healing Potion's traits.
	byCat, err := SuggestTraits(context.Background(), db, TraitSuggestParams{Types: []string{"equipment"}, Category: "Consumables"})
	if err != nil {
		t.Fatalf("err: %v", err)
	}
	if !slices.Equal(byCat, []string{"Healing", "Magical"}) {
		t.Errorf("want [Healing Magical] under Consumables, got %v", byCat)
	}
	// Subcategory narrows further: Fundamental Weapon Runes → only Striking, so
	// from the full equipment base [Cold Evocation Healing Magical], Cold (Frost,
	// a Property Rune) and Healing (a Consumable) both drop.
	bySub, err := SuggestTraits(context.Background(), db, TraitSuggestParams{Types: []string{"equipment"}, Subcategory: "Fundamental Weapon Runes"})
	if err != nil {
		t.Fatalf("err: %v", err)
	}
	if !slices.Equal(bySub, []string{"Evocation", "Magical"}) {
		t.Errorf("want [Evocation Magical] under Fundamental Weapon Runes, got %v", bySub)
	}
}

func TestSuggestUnified_FilterOnly(t *testing.T) {
	db := testDB(t)
	// Empty query + a category filter lists the matching entries in name order,
	// so a picker populates without typing.
	byCat, err := SuggestUnified(context.Background(), db, UnifiedSuggestParams{Types: []string{"equipment"}, Category: "Runes"})
	if err != nil {
		t.Fatalf("err: %v", err)
	}
	names := make([]string, len(byCat))
	for i, s := range byCat {
		names[i] = s.Name
	}
	if !slices.Equal(names, []string{"Frost", "Striking"}) {
		t.Errorf("want [Frost Striking] for empty q + Category=Runes, got %v", names)
	}
	// Empty query + a trait filter narrows to the co-matching entry.
	byTrait, err := SuggestUnified(context.Background(), db, UnifiedSuggestParams{Types: []string{"equipment"}, Traits: "Cold"})
	if err != nil {
		t.Fatalf("err: %v", err)
	}
	if len(byTrait) != 1 || byTrait[0].Name != "Frost" {
		t.Errorf("want [Frost] for empty q + Traits=Cold, got %v", byTrait)
	}
	// Empty query + a subcategory filter narrows to that subcategory (Frost is a
	// Property Rune; Striking is a Fundamental Weapon Rune).
	bySub, err := SuggestUnified(context.Background(), db, UnifiedSuggestParams{Types: []string{"equipment"}, Category: "Runes", Subcategory: "Property Runes"})
	if err != nil {
		t.Fatalf("err: %v", err)
	}
	if len(bySub) != 1 || bySub[0].Name != "Frost" {
		t.Errorf("want [Frost] for empty q + Property Runes, got %v", bySub)
	}
	// A degenerate filter that yields no real condition (traits=",") must not dump
	// the catalog — it's treated as no filter.
	degenerate, err := SuggestUnified(context.Background(), db, UnifiedSuggestParams{Types: []string{"equipment"}, Traits: ","})
	if err != nil {
		t.Fatalf("err: %v", err)
	}
	if len(degenerate) != 0 {
		t.Errorf("want [] for a degenerate empty-token filter, got %v", degenerate)
	}
	// Empty query + NO filter → nothing (don't dump the catalog on type alone).
	none, err := SuggestUnified(context.Background(), db, UnifiedSuggestParams{Types: []string{"equipment"}})
	if err != nil {
		t.Fatalf("err: %v", err)
	}
	if len(none) != 0 {
		t.Errorf("want no results for empty q + no filter, got %v", none)
	}
}

func TestSuggestUnified_LevelFilter(t *testing.T) {
	db := testDB(t)
	names := func(rs []UnifiedSuggestion) []string {
		out := make([]string, len(rs))
		for i, r := range rs {
			out[i] = r.Name
		}
		return out
	}
	// Dragons (type=monsters, no alternates): Adult Red Dragon(14), Pseudodragon(2),
	// Young Blue Dragon(9).
	min9, err := SuggestUnified(context.Background(), db, UnifiedSuggestParams{Q: "dragon", Types: []string{"monsters"}, LevelMin: "9"})
	if err != nil {
		t.Fatalf("err: %v", err)
	}
	if !slices.Equal(names(min9), []string{"Adult Red Dragon", "Young Blue Dragon"}) {
		t.Errorf("level>=9: want [Adult Red Dragon, Young Blue Dragon], got %v", names(min9))
	}
	max9, _ := SuggestUnified(context.Background(), db, UnifiedSuggestParams{Q: "dragon", Types: []string{"monsters"}, LevelMax: "9"})
	if !slices.Equal(names(max9), []string{"Pseudodragon", "Young Blue Dragon"}) {
		t.Errorf("level<=9: want [Pseudodragon, Young Blue Dragon], got %v", names(max9))
	}
	exact, _ := SuggestUnified(context.Background(), db, UnifiedSuggestParams{Q: "dragon", Types: []string{"monsters"}, LevelMin: "9", LevelMax: "9"})
	if !slices.Equal(names(exact), []string{"Young Blue Dragon"}) {
		t.Errorf("level 9-9: want [Young Blue Dragon], got %v", names(exact))
	}
	// A negative bound parses and applies: no dragon is level <= -2.
	none, _ := SuggestUnified(context.Background(), db, UnifiedSuggestParams{Q: "dragon", Types: []string{"monsters"}, LevelMax: "-2"})
	if len(none) != 0 {
		t.Errorf("level<=-2: want [], got %v", names(none))
	}
	// Filter-only browse: a level bound alone (no query) lists matches.
	browse, _ := SuggestUnified(context.Background(), db, UnifiedSuggestParams{Types: []string{"monsters"}, LevelMin: "14"})
	if !slices.Equal(names(browse), []string{"Adult Red Dragon"}) {
		t.Errorf("filter-only level>=14: want [Adult Red Dragon], got %v", names(browse))
	}
}

func TestEquipmentByAttr_HostAndEditionScoped(t *testing.T) {
	d := testDB(t)
	ins := func(gameID, edition, attrs string) {
		if _, err := d.Exec(`INSERT INTO entries(game_id, type, name, current_schema_version,
			base_path, s3_key, edition, attrs) VALUES(?,?,?,?,?,?,?,?)`,
			gameID, "equipment", gameID, "1.3", "equipment/b/x.json", "json/equipment/1.3/b/x.json", edition, attrs); err != nil {
			t.Fatalf("insert %s: %v", gameID, err)
		}
	}
	ins("re", "remastered", `{"rune_host":"weapon"}`)
	ins("leg", "legacy", `{"rune_host":"weapon"}`)
	ins("armor", "remastered", `{"rune_host":"armor"}`)
	// A rune with no cross-edition counterpart (edition-agnostic).
	if _, err := d.Exec(`INSERT INTO entries(game_id, type, name, current_schema_version,
		base_path, s3_key, edition, attrs) VALUES(?,?,?,?,?,?,NULL,?)`,
		"agnostic", "equipment", "agnostic", "1.3", "equipment/b/x.json", "json/equipment/1.3/b/x.json",
		`{"rune_host":"weapon"}`); err != nil {
		t.Fatalf("insert agnostic: %v", err)
	}

	got, err := EquipmentByAttr(context.Background(), d, "$.rune_host", "weapon", "remastered")
	if err != nil {
		t.Fatal(err)
	}
	// Host filter drops the armor rune; edition filter drops the legacy one; the
	// edition-agnostic (NULL) rune is INCLUDED.
	ids := map[string]bool{}
	for _, e := range got {
		ids[e.GameID] = true
	}
	if len(got) != 2 || !ids["re"] || !ids["agnostic"] {
		t.Fatalf("got %v, want {re, agnostic} (NULL-edition included, legacy/armor excluded)", ids)
	}

	// Empty edition = no edition filter → all three weapon-host runes.
	all, err := EquipmentByAttr(context.Background(), d, "$.rune_host", "weapon", "")
	if err != nil {
		t.Fatal(err)
	}
	if len(all) != 3 {
		t.Fatalf("unfiltered got %d, want 3", len(all))
	}
}

// pricedTestDB is testDB with attrs.price_cp on three items. Frost stays unpriced.
func pricedTestDB(t *testing.T) *sql.DB {
	t.Helper()
	db := testDB(t)
	for gameID, cp := range map[string]int{"Equipment:902": 400, "Equipment:900": 6500, "Armor:903": 200} {
		if _, err := db.Exec(`UPDATE entries SET attrs = json_set(attrs, '$.price_cp', ?) WHERE game_id = ?`, cp, gameID); err != nil {
			t.Fatalf("set price_cp: %v", err)
		}
	}
	return db
}

func searchNames(t *testing.T, res *SearchResult, err error) []string {
	t.Helper()
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	names := make([]string, len(res.Results))
	for i, e := range res.Results {
		names[i] = e.Name
	}
	return names
}

func TestSearch_PriceRange(t *testing.T) {
	db := pricedTestDB(t)
	lo, hi := 300, 6500
	res, err := Search(context.Background(), db, SearchParams{PriceMinCp: &lo, PriceMaxCp: &hi})
	// Inclusive at both ends; Leather Armor (200), unpriced Frost and every monster are out.
	if got := searchNames(t, res, err); strings.Join(got, ",") != "Healing Potion,Striking" || res.Total != 2 {
		t.Errorf("want [Healing Potion Striking] total 2, got %v total %d", got, res.Total)
	}
}

func TestSearch_SortByPrice(t *testing.T) {
	db := pricedTestDB(t)
	for _, tc := range []struct{ dir, want string }{
		{"asc", "Healing Potion,Striking,Frost"},
		{"desc", "Striking,Healing Potion,Frost"},
	} {
		res, err := Search(context.Background(), db, SearchParams{Types: []string{"equipment"}, SortByPrice: tc.dir})
		if got := strings.Join(searchNames(t, res, err), ","); got != tc.want {
			t.Errorf("sort %s: want %s (unpriced last), got %s", tc.dir, tc.want, got)
		}
	}
}

func TestSearch_SortByPriceOverridesRank(t *testing.T) {
	db := pricedTestDB(t)
	res, err := Search(context.Background(), db, SearchParams{Q: "player", Types: []string{"equipment"}, SortByPrice: "desc"})
	if got := strings.Join(searchNames(t, res, err), ","); got != "Striking,Healing Potion,Frost" {
		t.Errorf("sort with q: want price order, not bm25, got %s", got)
	}
}

// nsav: typeahead finds an item by a variant's name and says which variant
// matched; a base-name match carries no matched_variant; a DB without
// entry_variants (older index) still answers by base name.
func TestSuggestUnified_MatchesVariantNames(t *testing.T) {
	db := testDB(t)
	ctx := context.Background()
	if _, err := db.Exec(`CREATE TABLE entry_variants (game_id TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY (game_id, name));
		INSERT INTO entry_variants VALUES ('Equipment:902','Healing Potion (Minor)'), ('Equipment:902','Healing Potion (Lesser)'),
			('Equipment:902','Healing Potion (Improved Lesser)')`); err != nil {
		t.Fatalf("seed variants: %v", err)
	}

	res, err := SuggestUnified(ctx, db, UnifiedSuggestParams{Q: "lesser healing"})
	if err != nil {
		t.Fatalf("suggest: %v", err)
	}
	if len(res) != 1 || res[0].GameID != "Equipment:902" {
		t.Fatalf("want Healing Potion via its variant, got %+v", res)
	}
	// Two variants match; the shortest name wins (alphabetical order alone would
	// pick "(Improved Lesser)").
	if res[0].MatchedVariant == nil || *res[0].MatchedVariant != "Healing Potion (Lesser)" {
		t.Errorf("matched_variant = %v, want Healing Potion (Lesser)", res[0].MatchedVariant)
	}

	// Trailing-space and filter-only (empty q) paths with the table present.
	if res, err := SuggestUnified(ctx, db, UnifiedSuggestParams{Q: "lesser "}); err != nil || len(res) != 1 {
		t.Errorf("trailing-space variant query: %v %+v", err, res)
	}
	if _, err := SuggestUnified(ctx, db, UnifiedSuggestParams{Q: "", Category: "Runes"}); err != nil {
		t.Errorf("filter-only browse with entry_variants present: %v", err)
	}

	res, err = SuggestUnified(ctx, db, UnifiedSuggestParams{Q: "healing potion", Types: []string{"equipment"}})
	if err != nil {
		t.Fatalf("suggest: %v", err)
	}
	if len(res) != 1 || res[0].MatchedVariant != nil {
		t.Errorf("base-name match should carry no matched_variant, got %+v", res)
	}

	res, err = SuggestUnified(ctx, db, UnifiedSuggestParams{Q: "orc brute", Types: []string{"monsters"}})
	if err != nil || len(res) != 1 {
		t.Errorf("non-item query with entry_variants present: %v %+v", err, res)
	}
}

func TestSuggestUnified_NoVariantTableStillWorks(t *testing.T) {
	res, err := SuggestUnified(context.Background(), testDB(t), UnifiedSuggestParams{Q: "lesser healing"})
	if err != nil {
		t.Fatalf("older DB must not error: %v", err)
	}
	if len(res) != 0 {
		t.Errorf("no entry_variants → no variant match, got %+v", res)
	}
}

// Punctuation in a query is text, not FTS5 syntax: "charau-ka" used to 500
// with "no such column: ka" from every search route.
func TestSearchAndSuggest_PunctuationIsLiteral(t *testing.T) {
	db := testDB(t)
	if _, err := db.Exec(`INSERT INTO entries(game_id, type, name, current_schema_version, base_path, s3_key, source, edition, search_text)
		VALUES('NPCs:900','npcs','Charau-ka Butcher','1.4','npcs/x/charau-ka_butcher.json','json/npcs/1.4/x/charau-ka_butcher.json','Pathfinder #146','legacy','Charau-ka Butcher')`); err != nil {
		t.Fatalf("insert: %v", err)
	}
	for _, tbl := range []string{"entries_fts", "entries_trigram"} {
		if _, err := db.Exec("INSERT INTO " + tbl + "(" + tbl + ") VALUES('rebuild')"); err != nil {
			t.Fatalf("rebuild %s: %v", tbl, err)
		}
	}
	ctx := context.Background()
	for _, q := range []string{"charau-ka", "charau-ka butch", "Charau-ka Butcher"} {
		sr, err := Search(ctx, db, SearchParams{Q: q})
		if err != nil || sr.Total != 1 || sr.Results[0].GameID != "NPCs:900" {
			t.Errorf("Search %q: err=%v result=%+v", q, err, sr)
		}
		sg, err := Suggest(ctx, db, SuggestParams{Q: q})
		if err != nil || len(sg) != 1 || sg[0].GameID != "NPCs:900" {
			t.Errorf("Suggest %q: err=%v got=%+v", q, err, sg)
		}
		us, err := SuggestUnified(ctx, db, UnifiedSuggestParams{Q: q})
		if err != nil || len(us) != 1 {
			t.Errorf("SuggestUnified %q: err=%v got=%+v", q, err, us)
		}
	}
	// Quotes, parentheses and stray operators must not error either.
	for _, q := range []string{`a"b`, `(fiendish`, `vessel)`, `x OR`, `NOT`, `-`, `"`, `*`} {
		if _, err := Search(ctx, db, SearchParams{Q: q}); err != nil {
			t.Errorf("Search %q: %v", q, err)
		}
		if _, err := Suggest(ctx, db, SuggestParams{Q: q}); err != nil {
			t.Errorf("Suggest %q: %v", q, err)
		}
		if _, err := SuggestUnified(ctx, db, UnifiedSuggestParams{Q: q}); err != nil {
			t.Errorf("SuggestUnified %q: %v", q, err)
		}
	}
}

// Names are stored with either apostrophe, and either may be typed (dr2j).
func TestSuggest_EitherApostrophe(t *testing.T) {
	db := testDB(t)
	if _, err := db.Exec(`INSERT INTO entries(game_id, type, name, current_schema_version, base_path, s3_key, source, search_text) VALUES
			('t:straight','equipment','Zeno''s Fire','1.4','a','a','x',''),
			('t:curly','feats','Zeno’s Claim','1.4','b','b','x',''),
			('t:decoy','feats','Zenobia Claim','1.4','c','c','x',''),
			('t:short','feats','Q’','1.4','d','d','x',''),
			('t:variant','equipment','Plain Belt','1.4','e','e','x','');
		INSERT INTO entries_trigram(entries_trigram) VALUES('rebuild');
		CREATE TABLE entry_variants (game_id TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY (game_id, name));
		INSERT INTO entry_variants VALUES ('t:variant','Yara’s Belt')`); err != nil {
		t.Fatalf("seed: %v", err)
	}
	ctx := context.Background()
	for _, tc := range []struct {
		q, want     string
		unifiedOnly bool
	}{
		{"zeno's fire", "t:straight", false},
		{"zeno's claim", "t:curly", false},
		{"claim zeno's", "t:curly", false}, // last word partial: trigram only
		{"claim zeno's ", "t:curly", false},
		{"q'", "t:short", false},
		{"claim o'", "t:curly", false},     // short partial word beside a long one
		{"yara's belt", "t:variant", true}, // Suggest doesn't search variants
	} {
		for _, typed := range []string{"'", "’", "‘"} {
			q := strings.ReplaceAll(tc.q, "'", typed)
			us, err := SuggestUnified(ctx, db, UnifiedSuggestParams{Q: q})
			if err != nil || len(us) != 1 || us[0].GameID != tc.want {
				t.Errorf("SuggestUnified %q: err=%v got=%+v, want only %s", q, err, us, tc.want)
			}
			if tc.unifiedOnly {
				continue
			}
			sg, err := Suggest(ctx, db, SuggestParams{Q: q})
			if err != nil || len(sg) != 1 || sg[0].GameID != tc.want {
				t.Errorf("Suggest %q: err=%v got=%+v, want only %s", q, err, sg, tc.want)
			}
		}
	}

	// Names that start with the query sort first, whichever apostrophe they use.
	if _, err := db.Exec(`INSERT INTO entries(game_id, type, name, current_schema_version, base_path, s3_key, source, search_text)
			VALUES ('t:later','feats','A Zeno''s Tale','1.4','f','f','x','');
		INSERT INTO entries_trigram(entries_trigram) VALUES('rebuild')`); err != nil {
		t.Fatalf("seed: %v", err)
	}
	us, err := SuggestUnified(ctx, db, UnifiedSuggestParams{Q: "zeno’s"})
	if err != nil || len(us) != 3 || us[2].GameID != "t:later" {
		t.Errorf("SuggestUnified order: err=%v got=%+v", err, us)
	}
	sg, err := Suggest(ctx, db, SuggestParams{Q: "zeno’s"})
	if err != nil || len(sg) != 3 || sg[2].GameID != "t:later" {
		t.Errorf("Suggest order: err=%v got=%+v", err, sg)
	}
}

// A finished word matches wherever it sits in the name, but not inside another.
func TestSuggest_CompleteWordAnyPosition(t *testing.T) {
	db := testDB(t)
	if _, err := db.Exec(`INSERT INTO entries(game_id, type, name, current_schema_version, base_path, s3_key, source, search_text) VALUES
			('t:first','feats','Zeno’s Claim','1.4','a','a','x',''),
			('t:middle','feats','A Zeno’s Tale','1.4','b','b','x',''),
			('t:last','feats','Claim of Zeno’s','1.4','c','c','x',''),
			('t:only','feats','Zeno’s','1.4','d','d','x',''),
			('t:inside','feats','Ozeno’s Claim','1.4','e','e','x','');
		INSERT INTO entries_trigram(entries_trigram) VALUES('rebuild')`); err != nil {
		t.Fatalf("seed: %v", err)
	}
	sg, err := Suggest(context.Background(), db, SuggestParams{Q: "zeno's "})
	if err != nil {
		t.Fatalf("suggest: %v", err)
	}
	var got []string
	for _, s := range sg {
		got = append(got, s.GameID)
	}
	slices.Sort(got)
	if want := []string{"t:first", "t:last", "t:middle", "t:only"}; !slices.Equal(got, want) {
		t.Errorf("got %v, want %v", got, want)
	}
}

// gql1.9: the book prints "Frost Rune"; the index (following AoN) names it
// "Frost". "rune" also matches any Runes-category item, in both suggest paths.
func TestSuggest_PrintedRuneName(t *testing.T) {
	db := testDB(t)
	ctx := context.Background()
	for _, q := range []string{"frost rune", "Frost Rune", "frost runes", "frost rune "} {
		s, err := Suggest(ctx, db, SuggestParams{Q: q})
		if err != nil || len(s) != 1 || s[0].Name != "Frost" {
			t.Errorf("Suggest(%q) = %+v, %v; want only Frost", q, s, err)
		}
		u, err := SuggestUnified(ctx, db, UnifiedSuggestParams{Q: q})
		if err != nil || len(u) != 1 || u[0].Name != "Frost" {
			t.Errorf("SuggestUnified(%q) = %+v, %v; want only Frost", q, u, err)
		}
	}
	// "rune" never widens to a non-rune: the other words still have to match.
	if s, _ := Suggest(ctx, db, SuggestParams{Q: "healing rune"}); len(s) != 0 {
		t.Errorf(`Suggest("healing rune") = %+v; want none`, s)
	}
}
