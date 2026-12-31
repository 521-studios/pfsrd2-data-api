package api

import (
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"os"
	"slices"
	"strings"
	"testing"

	"github.com/521studios/pfsrd2-data-api/internal/db"
)

const (
	wardenID    = "d45b4c84-0470-4568-9efb-1dbda1c7651f" // family 279
	calistriaID = "45def251-42a2-4701-a616-4a8dacda0316"
	painID      = "c9c19b34-423c-43fe-ae65-48a79fc878bb"
)

// deityIndex puts 521-engine's test/fixtures/choose-deity.json in the index: a family that takes any deity, and the
// deities and domains.
func deityIndex(t *testing.T) *mockS3 {
	t.Helper()
	setupTestDB(t)
	toEntryIDs(t)
	raw, err := os.ReadFile("testdata/choose-deity.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Families map[string]json.RawMessage `json:"families"`
		Records  []json.RawMessage          `json:"records"`
	}
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	mock := &mockS3{objects: map[string][]byte{}}
	for _, doc := range append(slices.Collect(maps.Values(fixture.Families)), fixture.Records...) {
		var e struct {
			EntryID string `json:"entry-id"`
			GameID  string `json:"game-id"`
			GameObj string `json:"game-obj"`
			AonID   int64  `json:"aonid"`
			Name    string `json:"name"`
		}
		if err := json.Unmarshal(doc, &e); err != nil {
			t.Fatal(err)
		}
		typ := map[string]string{"MonsterFamilies": "monster_families", "Deities": "deities", "Domains": "domains"}[e.GameObj]
		key := fmt.Sprintf("json/%s/1.0/b/%s.json", typ, e.EntryID)
		mock.objects[key] = doc
		if _, err := db.Global().Exec(`INSERT INTO entries(entry_id, game_id, aonid, game_obj, type, name, current_schema_version, base_path, s3_key)
			VALUES(?, ?, ?, ?, ?, ?, '1.0', ?, ?)`, e.EntryID, e.GameID, e.AonID, e.GameObj, typ, e.Name, key, key); err != nil {
			t.Fatal(err)
		}
		mustExec(t, db.Global(), `INSERT INTO entry_aliases VALUES('`+e.GameID+`', '`+typ+`', '`+e.EntryID+`', 'game_id')`)
	}
	return mock
}

func pickDeity(record, answers string) string {
	return `{"template_entry_id":"` + wardenID + `","creature":{"name":"Golem","stat_block":{
		"creature_type":{"level":5,"rarity":"Common","creature_types":["Construct"],"traits":[{"name":"Construct","type":"trait"}]},
		"defense":{"ac":{"value":20},"hitpoints":[{"hp":50}],"automatic_abilities":[]},"offense":{"offensive_actions":[]}}},
		"selections":[{"id":"c8/e0","option_indices":[1],"record":` + record + `,"answers":` + answers + `}]}`
}

func TestChooseDeity(t *testing.T) {
	mock := deityIndex(t)
	for name, cfg := range map[string]Config{
		"go": {}, "js": {JSTemplates: true}, "js, comparing": {JSTemplates: true, CompareTemplates: true},
	} {
		cfg.S3Client = mock
		logs := captureLogs(t)
		w := do(NewRouter(cfg), "POST", "/api/pfsrd2/templates/apply",
			pickDeity(`{"entry_id":"`+calistriaID+`","version":"1.0"}`, `{"domains":[{"entry_id":"`+painID+`"}],"font":"nope"}`))
		if w.Code != http.StatusOK || w.Header().Get(versionFallbackHeader) != "" {
			t.Fatalf("%s: %d %s %s", name, w.Code, w.Header().Get(versionFallbackHeader), w.Body)
		}
		body := w.Body.String()
		patches, _ := parseMultipartResponse(t, w)
		b, _ := json.Marshal(patches.Selections)
		var listed []struct {
			ID        string
			Questions []struct {
				ID      string
				Open    bool
				Options []struct{ Name string }
			}
			Dropped []struct{ ID, Answer string } `json:"dropped_answers"`
		}
		if err := json.Unmarshal(b, &listed); err != nil {
			t.Fatal(err)
		}
		for _, l := range listed {
			if l.ID != "c8/e0" {
				continue
			}
			if len(l.Questions) != 2 || l.Questions[0].ID != "font" || !l.Questions[0].Open || l.Questions[1].ID != "domains" ||
				!l.Questions[1].Open || len(l.Questions[1].Options) != 4 || len(l.Dropped) != 1 || l.Dropped[0].Answer != "nope" {
				t.Errorf("%s: listed %+v", name, l)
			}
		}
		if !strings.Contains(string(b), `"c8/e0"`) || !strings.Contains(body, "Divine Warden Domain Spells") {
			t.Errorf("%s: the choice isn't listed or the picked domain gave no spell: %s", name, b)
		}
		if strings.Contains(logs.String(), "template engines") {
			t.Errorf("%s: Go ran too: %s", name, logs)
		}
	}
}

func TestChooseDeityRecords(t *testing.T) {
	mock := deityIndex(t)
	r := NewRouter(Config{S3Client: mock, JSTemplates: true})
	apply := func(record string) (int, string, string) {
		w := do(r, "POST", "/api/pfsrd2/templates/apply", pickDeity(record, `{}`))
		return w.Code, w.Header().Get(versionFallbackHeader), w.Body.String()
	}
	var gameID string
	if err := db.Global().QueryRow(`SELECT game_id FROM entries WHERE entry_id = ?`, calistriaID).Scan(&gameID); err != nil {
		t.Fatal(err)
	}
	// 'twins' is the game_id of two deities.
	mustExec(t, db.Global(), `INSERT INTO entry_aliases VALUES('`+retiredID+`', 'deities', '`+retiredID+`', 'retired'),
		('twins', 'deities', '`+calistriaID+`', 'game_id'), ('twins', 'deities', '3891d44f-9bed-4961-be69-4806881d99ae', 'game_id')`)
	for _, tc := range []struct {
		record   string
		code     int
		fallback string
		want     string
	}{
		{`{"game_id":"` + gameID + `"}`, 200, "", ""},
		{`{"entry_id":"` + eid(999) + `","game_id":"` + gameID + `"}`, 200, "", ""},
		{`{"entry_id":"f84d6ff2-449a-4847-96bb-6413e8f09163"}`, 200, "", `"missing":["alignment"]`}, // The Godclaw
		{`{"entry_id":"` + calistriaID + `","version":"0.7"}`, 200, "record_version=1.0", ""},
		{`{"entry_id":"` + eid(999) + `","name":"Nobody"}`, 400, "", `\"Nobody\" not found`},
		{`{"entry_id":"` + retiredID + `"}`, 400, "", "not found"},
		{`{"game_id":"twins"}`, 400, "", "not found"},
		{`{"entry_id":"` + painID + `"}`, 400, "", "is not a deity"},
		{`{}`, 400, "", "no deity is named"},
		{`{"entry_id":5}`, 400, "", "invalid request body"},
	} {
		if code, fallback, body := apply(tc.record); code != tc.code || fallback != tc.fallback || !strings.Contains(body, tc.want) {
			t.Errorf("%s: %d %q %.300s, want %d %q %s", tc.record, code, fallback, body, tc.code, tc.fallback, tc.want)
		}
	}

	// An older version of the deity is the one that's read.
	mock.objects["old"] = []byte(`{"name":"Old","entry-id":"` + calistriaID + `"}`)
	mustExec(t, db.Global(), `INSERT INTO entry_versions(entry_id, schema_version, s3_key) VALUES('`+calistriaID+`', '0.9', 'old')`)
	if code, _, body := apply(`{"entry_id":"` + calistriaID + `","version":"0.9"}`); code != 400 || !strings.Contains(body, "is not a deity") {
		t.Errorf("version 0.9: %d %.300s, want the old document, which isn't a deity", code, body)
	}

	// The rest are faults on our side.
	good := `{"entry_id":"` + calistriaID + `"}`
	mock.objects["other"] = []byte(`{"name":"Pain","entry-id":"other","domain":{}}`)
	mustExec(t, db.Global(), `INSERT INTO entries(entry_id, game_id, aonid, game_obj, type, name, current_schema_version, base_path, s3_key)
		VALUES('other', 'other', 24, 'Domains', 'domains', 'Pain', '1.0', 'o', 'other')`)
	if code, _, _ := apply(good); code != 500 {
		t.Errorf("a domain link that matches two entries: %d, want 500", code)
	}
	delete(mock.objects, "json/deities/1.0/b/"+calistriaID+".json")
	if code, _, _ := apply(good); code != 500 {
		t.Errorf("an unreadable deity: %d, want 500", code)
	}
}
