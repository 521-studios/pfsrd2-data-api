package db

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"testing"
)

// pairsDB is a small index in the entry_id shape. An entry's id is also its entry_id and game_id.
func pairsDB(t *testing.T) *sql.DB {
	t.Helper()
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	db.SetMaxOpenConns(1) // each connection to :memory: is its own database
	t.Cleanup(func() { db.Close() })
	if _, err := db.Exec(`
		CREATE TABLE entries (id INTEGER PRIMARY KEY, entry_id TEXT UNIQUE, game_id TEXT, aonid INTEGER, type TEXT, name TEXT,
			current_schema_version TEXT DEFAULT '1.0', base_path TEXT DEFAULT '', s3_key TEXT DEFAULT '', level INTEGER, source TEXT,
			source_page INTEGER, edition TEXT, image_s3_key TEXT, attrs TEXT DEFAULT '{}', search_text TEXT DEFAULT '', indexed_at TEXT DEFAULT '');
		CREATE TABLE alternates (entry_id TEXT, alternate_entry_id TEXT, alternate_type TEXT, PRIMARY KEY (entry_id, alternate_entry_id));
		CREATE TABLE entry_variants (entry_id TEXT, name TEXT, PRIMARY KEY (entry_id, name));
		CREATE VIRTUAL TABLE entries_fts USING fts5(name, source, search_text, content=entries, content_rowid=id, tokenize='unicode61 remove_diacritics 1');
		CREATE VIRTUAL TABLE entries_trigram USING fts5(name, content=entries, content_rowid=id, tokenize='trigram');
		INSERT INTO entries (id, type, name, edition, level, attrs, search_text) VALUES
			(1, 'spells', 'Magic Missile', 'legacy', 1, '{"traits":["Evocation"]}', ''),
			(2, 'spells', 'Force Barrage', 'remastered', 1, '{"traits":["Concentrate"]}', ''),
			(3, 'spells', 'Wish', 'legacy', 10, '{}', ''),
			(4, 'spells', 'Miracle', 'legacy', 10, '{}', ''),
			(5, 'spells', 'Alter Reality', 'legacy', 10, '{}', ''),
			(6, 'spells', 'Manifestation', 'remastered', 10, '{}', ''),
			(7, 'rituals', 'Wish', 'remastered', NULL, '{}', ''),
			(8, 'spells', 'Metal', 'remastered', 1, '{}', ''),
			(9, 'spells', 'Metal and Toil', 'remastered', 1, '{}', ''),
			(10, 'monsters', 'Red Dragon', 'legacy', 10, '{"traits":["Fire","Dragon"]}', ''),
			(11, 'monsters', 'Cinder Dragon', 'remastered', 12, '{"traits":["Dragon"]}', ''),
			(12, 'monsters', 'Kobold Runt', 'legacy', -1, '{}', 'serves a dragon'),
			(13, 'npcs', 'Dragonkeeper', 'remastered', 5, '{}', ''),
			(14, 'monsters', 'Pseudodragon', 'legacy', 1, '{}', ''),
			(15, 'spells', 'Frostbolt', 'legacy', 1, '{}', ''),
			(16, 'spells', 'Icy Frostbolt Storm', 'remastered', 1, '{}', ''),
			(17, 'spells', 'Frostbolts', 'remastered', 1, '{}', ''),
			(18, 'monsters', 'Orc Brute', 'legacy', 3, '{}', ''),
			(19, 'npcs', 'Orc Scrapper', 'remastered', 3, '{}', ''),
			(20, 'equipment', 'Healing Potion', 'remastered', NULL, '{"price_cp":400}', ''),
			(21, 'equipment', 'Ring of Lies', 'remastered', 10, '{"price_cp":85000}', ''),
			(22, 'equipment', 'Alluring Performance', 'remastered', 3, '{}', ''),
			(23, 'equipment', 'Hunter’s Bane', 'legacy', 2, '{"price_cp":600}', ''),
			(24, 'equipment', '100% Proof', NULL, 1, '{}', ''),
			(25, 'equipment', 'Zinc Ring', 'remastered', 1, '{}', '');
		UPDATE entries SET entry_id = id, game_id = id;
		INSERT INTO alternates VALUES
			('1', '2', 'remastered'), -- only the legacy half carries this link, and only the remastered one the next
			('6', '3', 'legacy'), ('6', '4', 'legacy'), ('4', '6', 'remastered'), ('6', '5', 'legacy'),
			('3', '7', 'remastered'), ('7', '3', 'legacy'), ('4', '7', 'remastered'),
			('8', '9', 'remastered'), ('12', '14', 'legacy'), ('15', '16', 'remastered'), ('18', '19', 'remastered'), ('10', '11', 'remastered'), ('11', '10', 'legacy');
		INSERT INTO entry_variants VALUES ('20', 'Healing Potion (Minor)'), ('20', 'Healing Potion (Lesser)'), ('20', 'Healing Potion (Lesser, Cherry)');
		INSERT INTO entries_fts(entries_fts) VALUES('rebuild');
		INSERT INTO entries_trigram(entries_trigram) VALUES('rebuild');`); err != nil {
		t.Fatal(err)
	}
	return db
}

// show writes results as "Name[Alternate;Alternate]", with (variant) and ! for a half that doesn't fit.
func show(halves []*Half) string {
	out := make([]string, len(halves))
	for i, h := range halves {
		out[i] = h.Name
		if h.MatchedVariant != nil {
			out[i] += "(" + *h.MatchedVariant + ")"
		}
		if h.Fits != nil {
			out[i] += "!"
		}
		if len(h.Alternates) > 0 {
			out[i] += "[" + strings.ReplaceAll(show(h.Alternates), ", ", ";") + "]"
		}
	}
	return strings.Join(out, ", ")
}

func TestSearchPairs(t *testing.T) {
	db := pairsDB(t)
	for name, tc := range map[string]struct {
		p     SearchParams
		want  string
		total int
	}{
		"the legacy name finds the pair":     {SearchParams{Q: "magic missile"}, "Force Barrage[Magic Missile]", 1},
		"the remastered name finds the pair": {SearchParams{Q: "force barrage"}, "Force Barrage[Magic Missile]", 1},
		"a pair ranks by its better half":    {SearchParams{Q: "frostbolt"}, "Icy Frostbolt Storm[Frostbolt], Frostbolts", 2},
		"an empty type is no filter":         {SearchParams{Q: "magic missile", Types: []string{""}}, "Force Barrage[Magic Missile]", 1},
		"case and spaces don't matter":       {SearchParams{Q: "  MAGIC   missile "}, "Force Barrage[Magic Missile]", 1},
		"several counterparts: matched, then the same name, then by name": {SearchParams{Q: "miracle"},
			"Manifestation[Miracle;Alter Reality;Wish], Wish[Miracle;Wish]", 2},
		"a type that isn't asked for doesn't show": {SearchParams{Q: "wish", Types: []string{"spells", ""}}, "Manifestation[Wish;Alter Reality;Miracle]", 1},
		"nor pairs with one that is":               {SearchParams{Q: "wish", Types: []string{"rituals"}}, "Wish", 1},
		"a link within an edition is no pair":      {SearchParams{Q: "metal"}, "Metal, Metal and Toil", 2},

		"names that start with it, then hold a word that does, then hold it, then the text": {SearchParams{Q: "dragon"},
			"Dragonkeeper, Cinder Dragon[Red Dragon], Pseudodragon, Kobold Runt", 4},
		"every short word counts":  {SearchParams{Q: "ring of"}, "Ring of Lies", 1},
		"a short word alone":       {SearchParams{Q: "of"}, "Ring of Lies", 1},
		"a word can be mid-name":   {SearchParams{Q: "ring"}, "Ring of Lies, Zinc Ring, Alluring Performance", 3},
		"either apostrophe":        {SearchParams{Q: "hunter's"}, "Hunter’s Bane", 1},
		"the other one":            {SearchParams{Q: "hunter’s"}, "Hunter’s Bane", 1},
		"a percent is no wildcard": {SearchParams{Q: "100%"}, "100% Proof", 1},
		"nor an underscore":        {SearchParams{Q: "a_b"}, "", 0},
		"only punctuation":         {SearchParams{Q: "& \""}, "", 0},

		"a variant's name":                    {SearchParams{Q: "potion (lesser)"}, "Healing Potion(Healing Potion (Lesser))", 1},
		"its words in any order":              {SearchParams{Q: "lesser healing"}, "Healing Potion(Healing Potion (Lesser))", 1},
		"but the item's own name comes first": {SearchParams{Q: "healing potion"}, "Healing Potion", 1},

		"the query met by one half, the filter by the other": {SearchParams{Q: "cinder", Traits: "fire"}, "Cinder Dragon![Red Dragon]", 1},
		"a half that doesn't fit says so":                    {SearchParams{Types: []string{"monsters"}, LevelMin: intPtr(11)}, "Cinder Dragon[Red Dragon!]", 1},
		"one half must meet all the filters":                 {SearchParams{Traits: "fire", LevelMin: intPtr(11)}, "", 0},
		"levels from -1":                                     {SearchParams{LevelMin: intPtr(-1), LevelMax: intPtr(0)}, "Kobold Runt", 1},
		"level and its bounds both apply":                    {SearchParams{Level: "5-12", LevelMin: intPtr(11)}, "Cinder Dragon[Red Dragon!]", 1},

		"no query lists by name": {SearchParams{Types: []string{"monsters", "npcs"}}, "Cinder Dragon[Red Dragon], Dragonkeeper, Kobold Runt, Orc Scrapper[Orc Brute], Pseudodragon", 5},
		"by price, dearest first": {SearchParams{Types: []string{"equipment"}, SortByPrice: "desc", Limit: 3},
			"Ring of Lies, Hunter’s Bane, Healing Potion", 6},
		"a page":             {SearchParams{Q: "dragon", Limit: 2, Offset: 1}, "Cinder Dragon[Red Dragon], Pseudodragon", 4},
		"past the last page": {SearchParams{Q: "dragon", Offset: 50}, "", 4},
	} {
		res, err := SearchPairs(t.Context(), db, tc.p, nil)
		if err != nil {
			t.Errorf("%s: %v", name, err)
			continue
		}
		if got := show(res.Results); got != tc.want || res.Total != tc.total || res.Counts != nil {
			t.Errorf("%s:\n got %s (total %d, counts %v)\nwant %s (total %d)", name, got, res.Total, res.Counts, tc.want, tc.total)
		}
	}
}

// A count is the total of a search for those types alone, whatever types are asked for.
func TestSearchPairsCounts(t *testing.T) {
	db := pairsDB(t)
	groups := []string{"spells", "rituals", "monsters", "npcs", "equipment", "nothing"}
	for _, p := range []SearchParams{{}, {Q: "orc brute"}, {Q: "wish"}, {Q: "dragon"}, {Traits: "fire"}, {Q: "wish", Types: []string{"feats"}}} {
		res, err := SearchPairs(t.Context(), db, p, groups)
		if err != nil {
			t.Fatal(err)
		}
		for _, g := range groups {
			alone := p
			alone.Types = strings.Split(g, ",")
			one, err := SearchPairs(t.Context(), db, alone, nil)
			if n, ok := res.Counts[g]; err != nil || !ok || n != one.Total {
				t.Errorf("%+v: %s counts %d (%v), alone %d, %v", p, g, n, ok, one.Total, err)
			}
		}
	}
	// Wish the ritual and Wish the spell pair when both are searched, but each is counted.
	res, err := SearchPairs(t.Context(), db, SearchParams{Q: "wish"}, []string{"spells,rituals", "monsters"})
	if err != nil || fmt.Sprint(res.Counts) != "map[monsters:0 spells,rituals:2]" {
		t.Errorf("counts = %v, %v", res, err)
	}
}

func TestSearchPairsOnOlderIndexes(t *testing.T) {
	if _, err := SearchPairs(context.Background(), testDB(t), SearchParams{Q: "dragon"}, nil); !errors.Is(err, ErrNoPairs) {
		t.Errorf("without entry ids: %v, want ErrNoPairs", err)
	}
	db := pairsDB(t)
	if _, err := db.Exec(`DROP TABLE entry_variants`); err != nil {
		t.Fatal(err)
	}
	if res, err := SearchPairs(t.Context(), db, SearchParams{Q: "healing"}, nil); err != nil || show(res.Results) != "Healing Potion" {
		t.Errorf("without variants: %+v, %v", res, err)
	}
}

// /search itself takes the new level bounds too.
func TestSearch_LevelBounds(t *testing.T) {
	res, err := Search(t.Context(), pairsDB(t), SearchParams{Types: []string{"monsters"}, LevelMin: intPtr(-1), LevelMax: intPtr(1)})
	if got := strings.Join(searchNames(t, res, err), ","); got != "Kobold Runt,Pseudodragon" {
		t.Errorf("got %s", got)
	}
}
