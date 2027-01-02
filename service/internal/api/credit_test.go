package api

import (
	"encoding/json"
	"net/http"
	"reflect"
	"strings"
	"testing"
)

// Short licences in the published shape.
const (
	orcBook    = `{"name":"ORC Notice","license":"Open RPG Creative license","text":"o","sections":[{"name":"Attribution","text":"","sections":[{"name":"Monster Core","text":"mc"}]}]}`
	orcOther   = `{"name":"ORC Notice","license":"Open RPG Creative license","text":"other words","sections":[{"name":"Attribution","text":"x","sections":[{"name":"GM Core","text":"gm"}]}]}`
	orcBoth    = `{"name":"ORC Notice","license":"Open RPG Creative license","text":"o","sections":[{"name":"Attribution","text":"","sections":[{"name":"Monster Core","text":"mc"},{"name":"GM Core","text":"gm"}]}]}`
	oglBook    = `{"name":"OPEN GAME LICENSE Version 1.0a","license":"OPEN GAME LICENSE Version 1.0a","text":"g","sections":[{"name":"Bestiary","text":"b1"}]}`
	oglOther   = `{"name":"OPEN GAME LICENSE Version 1.0a","license":"OPEN GAME LICENSE Version 1.0a","text":"g","sections":[{"name":"Bestiary 2","text":"b2"}]}`
	oglBoth    = `{"name":"OPEN GAME LICENSE Version 1.0a","license":"OPEN GAME LICENSE Version 1.0a","text":"g","sections":[{"name":"Bestiary","text":"b1"},{"name":"Bestiary 2","text":"b2"}]}`
	labSection = `{"name":"What is under which licence","text":"","sections":[{"name":"ORC Notice","text":"its base"}]}`
	ownerLine  = `{"name":"My Ghoul","text":"© 2027, Ann"}`
)

// nested is Monster Lab's shape: the second licence inside the first.
func nested(ogl string) string {
	return strings.TrimSuffix(orcBook, `]}`) + `,` + labSection + `,` + ogl + `,` + ownerLine + `]}`
}

func TestCredit(t *testing.T) {
	for _, tc := range []struct{ name, doc, from, want string }{
		{"same licence, another book", `{"license":` + orcBook + `}`, `{"license":` + orcOther + `}`, `{"license":` + orcBoth + `}`},
		{"same licence, same book", `{"license":` + orcBook + `}`, `{"license":` + orcBook + `}`, `{"license":` + orcBook + `}`},
		{"the other licence", `{"license":` + orcBook + `}`, `{"license":` + oglBook + `}`, `{"license":` + orcBook + `,"other_licenses":[` + oglBook + `]}`},
		{"already in other_licenses", `{"license":` + orcBook + `,"other_licenses":[` + oglBook + `]}`, `{"license":` + oglOther + `}`,
			`{"license":` + orcBook + `,"other_licenses":[` + oglBoth + `]}`},
		{"nested, as Monster Lab sends it", `{"license":` + nested(oglBook) + `}`, `{"license":` + oglOther + `}`, `{"license":` + nested(oglBoth) + `}`},
		{"both of a template's licences", `{"license":` + orcBook + `}`, `{"license":` + orcOther + `,"other_licenses":[` + oglBook + `]}`,
			`{"license":` + orcBoth + `,"other_licenses":[` + oglBook + `]}`},
		{"a homemade record", `{"name":"x"}`, `{"license":` + oglBook + `}`, `{"name":"x","other_licenses":[` + oglBook + `]}`},
		{"a licence we can't read", `{"license":"mine"}`, `{"license":` + oglBook + `}`, `{"license":"mine","other_licenses":[` + oglBook + `]}`},
		{"a licence with a part we can't read", `{"license":{"name":"ORC Notice","sections":[1]}}`, `{"license":` + orcBook + `}`,
			`{"license":{"name":"ORC Notice","sections":[1]},"other_licenses":[` + orcBook + `]}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			doc := object(t, tc.doc)
			for range 2 { // crediting again changes nothing
				if err := credit(doc, object(t, tc.from), false); err != nil {
					t.Fatal(err)
				}
				if !reflect.DeepEqual(doc, object(t, tc.want)) {
					got, _ := json.Marshal(doc)
					t.Fatalf("got  %s\nwant %s", got, tc.want)
				}
			}
		})
	}
	for _, from := range []string{`{}`, `{"license":"x"}`, `{"license":{"text":"no name"}}`, `{"license":` + orcBook + `,"other_licenses":{}}`, `{"license":` + orcBook + `,"other_licenses":[1]}`} {
		if err := credit(map[string]any{}, object(t, from), false); err == nil {
			t.Errorf("credited from %s", from)
		}
	}
}

func object(t *testing.T, s string) (o map[string]any) {
	t.Helper()
	if err := json.Unmarshal([]byte(s), &o); err != nil {
		t.Fatalf("%v in %s", err, s)
	}
	return o
}

// Every apply route credits what it applied, and none lists it in the patches.
func TestApplyRoutesCredit(t *testing.T) {
	setupTestDB(t)
	with := func(doc, licence string) []byte {
		return []byte(strings.Replace(doc, `{`, `{"license":`+licence+`,`, 1))
	}
	const elite = `{"name":"Elite","monster_template":{"changes":[]}}`
	mock := applyMock()
	for key, body := range map[string][]byte{
		"c.json": with(`{"name":"Ghoul","stat_block":{}}`, orcBook), "t.json": with(elite, oglBook), "bad.json": with(elite, `"x"`), "none.json": with(elite, `null`),
		"json/weapons/1.3/b/rapier.json": with(rapierJSON, orcBook), "json/equipment/1.3/b/flaming.json": with(flamingJSON, oglBook),
		"json/equipment/1.3/b/unlicensed.json": with(flamingJSON, `null`),
	} {
		mock.objects[key] = body
	}
	r := newTestRouterWithS3(mock)
	insertEntry(t, "ghoul", "monsters", "Ghoul", "c.json", "remastered", `{}`)
	insertEntry(t, "elite1", "monster_templates", "Elite", "t.json", "remastered", `{}`)
	insertEntry(t, "broken", "monster_templates", "Broken", "bad.json", "remastered", `{}`)
	insertEntry(t, "unlicensed", "monster_templates", "Unlicensed", "none.json", "remastered", `{}`)
	insertEntry(t, "flu", "equipment", "Flaming", "json/equipment/1.3/b/unlicensed.json", "remastered", `{"rune_form":"property","rune_host":"weapon"}`)
	insertEntry(t, "rap", "weapons", "Rapier", "json/weapons/1.3/b/rapier.json", "remastered", `{"weapon_types":["Melee"],"weapon_category":"Martial"}`)
	insertEntry(t, "fla", "equipment", "Flaming", "json/equipment/1.3/b/flaming.json", "remastered", `{"rune_form":"property","rune_host":"weapon"}`)
	insertEntry(t, "mat", "equipment", "Dawnsilver Weapon", "json/equipment/1.3/b/flaming.json", "remastered", `{"material_use_host":"weapon"}`)
	const credited, ghoul = `"other_licenses":[{"license":"OPEN GAME LICENSE`, `{"name":"Ghoul","stat_block":{}}`
	for _, c := range []struct {
		method, path, body string
		code, credits      int
	}{
		{"GET", "templates/ghoul/apply/elite1", "", 200, 1},
		{"GET", "templates/ghoul/apply/broken", "", 500, 0},
		{"GET", "templates/ghoul/apply/unlicensed", "", 500, 0},
		{"POST", "templates/apply", `{"creature":` + ghoul + `,"template_game_id":"elite1"}`, 200, 1},
		{"POST", "templates/apply", `{"creature":` + ghoul + `,"template_game_id":"unlicensed"}`, 500, 0},
		{"POST", "templates/apply", `{"creature":` + ghoul + `,"template_game_id":"broken"}`, 500, 0},
		{"POST", "templates/apply", `{"creature":` + ghoul + `,"template":` + elite + `}`, 200, 0}, // a tweak, with no licence of its own
		{"POST", "templates/apply", `{"creature":` + ghoul + `,"template":` + string(with(elite, oglBook)) + `}`, 200, 1},
		{"POST", "templates/apply", `{"creature":` + ghoul + `,"template":` + string(with(elite, `"x"`)) + `}`, 400, 0},
		{"POST", "templates/apply", `{"creature":` + ghoul + `,"template":` + strings.Replace(elite, `{`, `{"other_licenses":[`+oglBook+`],`, 1) + `}`, 200, 1},
		{"POST", "templates/apply", `{"creature":` + ghoul + `,"template":` + strings.Replace(elite, `{`, `{"license":null,"other_licenses":[],`, 1) + `}`, 200, 0},
		{"POST", "templates/apply", `{"creature":{"stat_block":{},"other_licenses":"x"},"template_game_id":"elite1"}`, 400, 0},
		{"GET", "entries/rap/apply/fla?grade=8", "", 200, 1},
		{"POST", "entries/rap/apply/fla?grade=8", rapierJSON, 200, 1},
		{"POST", "entries/rap/apply/fla?grade=8", `{"stat_block":{},"other_licenses":"x"}`, http.StatusBadRequest, 0},
		{"GET", "entries/rap/apply/flu?grade=8", "", 500, 0},
		{"GET", "entries/rap/apply/mat", "", 200, 0},
	} {
		w := do(r, c.method, "/api/pfsrd2/"+c.path, c.body)
		got := w.Body.String()
		if w.Code != c.code || strings.Count(got, credited) != c.credits || strings.Contains(got, `"/other_licenses`) {
			t.Errorf("%s %s %s: got %d, want %d with %d credits: %s", c.method, c.path, c.body, w.Code, c.code, c.credits, got)
		}
	}
}
