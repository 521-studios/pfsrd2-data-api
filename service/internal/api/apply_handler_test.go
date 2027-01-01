package api

import (
	"cmp"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"strings"
	"testing"

	"github.com/521studios/pfsrd2-data-api/internal/db"
	"github.com/521studios/pfsrd2-data-api/internal/s3"
)

// A base weapon with a modifier-less strike, so the potency rune's add_modifier has
// to create the target array (the documented behaviour).
const rapierJSON = `{"name":"Rapier","stat_block":{"traits":[],"offense":{"weapon_modes":[
	{"weapon_type":"Melee","damage":[{"damage_type":"piercing","dice_count":1,"die_size":6,"formula":"1d6"}]}]}}}`

// Weapon Potency: fundamental, two grades; +1 grants an item attack bonus.
const potencyJSON = `{"name":"Weapon Potency","stat_block":{"variants":[
	{"level":2,"name":"Weapon Potency (+1)","effects":[{"operation":"add_modifier",
	 "target":"$.stat_block.offense.weapon_modes[*].modifiers",
	 "modifier":{"type":"bonus","subtype":"attack","bonus_type":"item","bonus_value":1}}]}]}}`

// Flaming: a property rune; its mechanics are prose, so no variant has effects.
const flamingJSON = `{"name":"Flaming","stat_block":{"rune":{"form":"property"},"variants":[
	{"level":8,"name":"Flaming","price":{"text":"500 gp","value":500}}]}}`

func applyMock() *mockS3 {
	return &mockS3{objects: map[string][]byte{
		"json/weapons/1.3/b/rapier.json":    []byte(rapierJSON),
		"json/equipment/1.3/b/potency.json": []byte(potencyJSON),
		"json/equipment/1.3/b/flaming.json": []byte(flamingJSON),
	}}
}

func insertEntry(t *testing.T, gameID, typ, name, s3key, edition, attrs string) {
	t.Helper()
	if _, err := db.Global().Exec(`INSERT INTO entries(game_id, type, name, current_schema_version,
		base_path, s3_key, edition, attrs) VALUES(?,?,?,?,?,?,?,?)`,
		gameID, typ, name, "1.3", typ+"/b/x.json", s3key, edition, attrs); err != nil {
		t.Fatalf("insert %s: %v", gameID, err)
	}
}

func TestApplyRuneToItem(t *testing.T) {
	setupTestDB(t)
	r := newTestRouterWithS3(applyMock())
	insertEntry(t, "rap", "weapons", "Rapier", "json/weapons/1.3/b/rapier.json", "remastered",
		`{"weapon_types":["Melee"],"damage_types":["piercing"],"weapon_category":"Martial"}`)
	insertEntry(t, "pot", "equipment", "Weapon Potency", "json/equipment/1.3/b/potency.json", "remastered",
		`{"rune_form":"fundamental","rune_slot":"weapon_potency","rune_host":"weapon"}`)

	req := httptest.NewRequest("GET", "/api/pfsrd2/entries/rap/apply/pot?grade=2", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("code %d: %s", w.Code, w.Body)
	}
	// Uniform JSON contract {item, applied, patches} for every effect kind.
	body := w.Body.String()
	if !strings.Contains(body, `"applied":"Weapon Potency (+1)"`) {
		t.Fatalf("missing applied label: %s", body)
	}
	// The engine emitted an add op that puts an item attack modifier on the strike.
	if !strings.Contains(body, `"add"`) || !strings.Contains(body, `"attack"`) || !strings.Contains(body, "modifiers") {
		t.Fatalf("expected an add-modifier patch, got: %s", body)
	}
}

func TestApplyRune_NoMatchingGrade422(t *testing.T) {
	setupTestDB(t)
	r := newTestRouterWithS3(applyMock())
	insertEntry(t, "rap", "weapons", "Rapier", "json/weapons/1.3/b/rapier.json", "remastered",
		`{"weapon_types":["Melee"],"damage_types":["piercing"],"weapon_category":"Martial"}`)
	insertEntry(t, "pot", "equipment", "Weapon Potency", "json/equipment/1.3/b/potency.json", "remastered",
		`{"rune_form":"fundamental","rune_slot":"weapon_potency","rune_host":"weapon"}`)
	// potencyJSON only has a level-2 grade; asking for grade 7 must not silently
	// downgrade — it's a 422.
	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest("GET", "/api/pfsrd2/entries/rap/apply/pot?grade=7", nil))
	if w.Code != http.StatusUnprocessableEntity {
		t.Fatalf("code %d, want 422 for a non-existent grade", w.Code)
	}
}

func TestApply_UnreadableFile(t *testing.T) {
	setupTestDB(t)
	notJSON := &mockS3{objects: map[string][]byte{
		"json/weapons/1.3/b/rapier.json":    []byte("{ not json"),
		"json/equipment/1.3/b/potency.json": []byte("{ not json"),
	}}
	insertEntry(t, "rap", "weapons", "Rapier", "json/weapons/1.3/b/rapier.json", "remastered",
		`{"weapon_types":["Melee"]}`)
	insertEntry(t, "pot", "equipment", "Weapon Potency", "json/equipment/1.3/b/potency.json", "remastered",
		`{"rune_form":"fundamental","rune_slot":"weapon_potency","rune_host":"weapon"}`)
	const path = "/api/pfsrd2/entries/rap/apply/pot"
	for name, c := range map[string]struct {
		store s3.ObjectFetcher
		req   *http.Request
	}{
		"item, S3 down":  {&errS3{}, httptest.NewRequest("GET", path, nil)},
		"rune, S3 down":  {&errS3{}, httptest.NewRequest("POST", path, strings.NewReader(rapierJSON))},
		"item, not JSON": {notJSON, httptest.NewRequest("GET", path, nil)},
		"rune, not JSON": {notJSON, httptest.NewRequest("POST", path, strings.NewReader(rapierJSON))},
	} {
		w := httptest.NewRecorder()
		newTestRouterWithS3(c.store).ServeHTTP(w, c.req)
		if w.Code != http.StatusBadGateway {
			t.Fatalf("%s: code %d, want 502", name, w.Code)
		}
		if got := strings.TrimSpace(w.Body.String()); got != `{"error":"entry data unavailable"}` {
			t.Errorf("%s: body %s, want no S3 key or cause", name, got)
		}
	}
}

func TestApply_NotFoundAndUnknownKind(t *testing.T) {
	setupTestDB(t)
	r := newTestRouterWithS3(applyMock())
	insertEntry(t, "rap", "weapons", "Rapier", "json/weapons/1.3/b/rapier.json", "remastered",
		`{"weapon_types":["Melee"]}`)

	// A missing effect game_id → 404.
	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest("GET", "/api/pfsrd2/entries/rap/apply/nope", nil))
	if w.Code != http.StatusNotFound {
		t.Fatalf("missing effect: code %d, want 404", w.Code)
	}

	// A plain equipment entry (not a rune/material/spell) → 400.
	insertEntry(t, "plain", "equipment", "Backpack", "json/equipment/1.3/b/x.json", "remastered",
		`{"item_category":"Adventuring Gear"}`)
	w = httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest("GET", "/api/pfsrd2/entries/rap/apply/plain", nil))
	if w.Code != http.StatusBadRequest {
		t.Fatalf("unknown effect kind: code %d, want 400", w.Code)
	}
}

func TestApplyRune_BoundaryRefusesIneligible(t *testing.T) {
	setupTestDB(t)
	r := newTestRouterWithS3(applyMock())
	insertEntry(t, "rap", "weapons", "Rapier", "json/weapons/1.3/b/rapier.json", "remastered",
		`{"weapon_types":["Melee"],"damage_types":["piercing"]}`)
	// An armor rune — not eligible for a weapon; the API must refuse it.
	insertEntry(t, "arm", "equipment", "Armor Potency", "json/equipment/1.3/b/potency.json", "remastered",
		`{"rune_form":"fundamental","rune_slot":"armor_potency","rune_host":"armor"}`)

	req := httptest.NewRequest("GET", "/api/pfsrd2/entries/rap/apply/arm", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusConflict {
		t.Fatalf("code %d, want 409 (ineligible rune refused)", w.Code)
	}
}

// The POST form applies to the item in the body, so a customize panel can stack
// several modifications: each apply chains onto the previous result, not the S3 base.
func TestApplyToItemPost_ChainsOnBodyItem(t *testing.T) {
	setupTestDB(t)
	r := newTestRouterWithS3(applyMock())
	insertEntry(t, "rap", "weapons", "Rapier", "json/weapons/1.3/b/rapier.json", "remastered",
		`{"weapon_types":["Melee"],"damage_types":["piercing"],"weapon_category":"Martial"}`)
	insertEntry(t, "pot", "equipment", "Weapon Potency", "json/equipment/1.3/b/potency.json", "remastered",
		`{"rune_form":"fundamental","rune_slot":"weapon_potency","rune_host":"weapon"}`)

	// An in-progress item: renamed + already Striking'd (dice_count 2). Potency must
	// land on THIS, leaving the custom name and the earlier dice bump intact.
	body := `{"name":"Custom Blade","stat_block":{"traits":[],"offense":{"weapon_modes":[
		{"weapon_type":"Melee","damage":[{"damage_type":"piercing","dice_count":2,"die_size":6,"formula":"2d6"}]}]}}}`
	req := httptest.NewRequest("POST", "/api/pfsrd2/entries/rap/apply/pot?grade=2", strings.NewReader(body))
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("code %d: %s", w.Code, w.Body)
	}
	var res struct {
		Item    map[string]any `json:"item"`
		Applied string         `json:"applied"`
	}
	json.Unmarshal(w.Body.Bytes(), &res)
	if res.Item["name"] != "Custom Blade" {
		t.Fatalf("name = %v, want the body item preserved (not the S3 base rapier)", res.Item["name"])
	}
	dmg := res.Item["stat_block"].(map[string]any)["offense"].(map[string]any)["weapon_modes"].([]any)[0].(map[string]any)["damage"].([]any)[0].(map[string]any)
	if dmg["dice_count"] != float64(2) {
		t.Fatalf("dice_count = %v, want 2 (the earlier Striking preserved)", dmg["dice_count"])
	}
	if !strings.Contains(w.Body.String(), `"attack"`) {
		t.Fatalf("potency not applied to the body item: %s", w.Body)
	}
}

func TestApplyToItemPost_InvalidBody400(t *testing.T) {
	setupTestDB(t)
	r := newTestRouterWithS3(applyMock())
	insertEntry(t, "rap", "weapons", "Rapier", "json/weapons/1.3/b/rapier.json", "remastered", `{"weapon_types":["Melee"]}`)
	insertEntry(t, "pot", "equipment", "Weapon Potency", "json/equipment/1.3/b/potency.json", "remastered",
		`{"rune_form":"fundamental","rune_slot":"weapon_potency","rune_host":"weapon"}`)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest("POST", "/api/pfsrd2/entries/rap/apply/pot", strings.NewReader("{ not json")))
	if w.Code != http.StatusBadRequest {
		t.Fatalf("code %d, want 400 on a malformed item body", w.Code)
	}
}

func TestApplyToItemPost_NullBody400(t *testing.T) {
	setupTestDB(t)
	r := newTestRouterWithS3(applyMock())
	insertEntry(t, "rap", "weapons", "Rapier", "json/weapons/1.3/b/rapier.json", "remastered", `{"weapon_types":["Melee"]}`)
	insertEntry(t, "pot", "equipment", "Weapon Potency", "json/equipment/1.3/b/potency.json", "remastered",
		`{"rune_form":"fundamental","rune_slot":"weapon_potency","rune_host":"weapon"}`)
	// Valid JSON `null` decodes to a nil map — the "item body required" guard, distinct
	// from the malformed-JSON branch above.
	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest("POST", "/api/pfsrd2/entries/rap/apply/pot", strings.NewReader("null")))
	if w.Code != http.StatusBadRequest {
		t.Fatalf("code %d, want 400 on a null item body", w.Code)
	}
}

func TestApplyToItemPost_BoundaryStillEnforced(t *testing.T) {
	setupTestDB(t)
	r := newTestRouterWithS3(applyMock())
	insertEntry(t, "rap", "weapons", "Rapier", "json/weapons/1.3/b/rapier.json", "remastered", `{"weapon_types":["Melee"]}`)
	insertEntry(t, "arm", "equipment", "Armor Potency", "json/equipment/1.3/b/potency.json", "remastered",
		`{"rune_form":"fundamental","rune_slot":"armor_potency","rune_host":"armor"}`)
	body := `{"name":"Custom Blade","stat_block":{"traits":[],"offense":{"weapon_modes":[{"weapon_type":"Melee"}]}}}`
	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest("POST", "/api/pfsrd2/entries/rap/apply/arm", strings.NewReader(body)))
	if w.Code != http.StatusConflict {
		t.Fatalf("code %d, want 409 (armor rune on a weapon, via POST)", w.Code)
	}
}

func TestApplyMaterialAndSpell(t *testing.T) {
	setupTestDB(t)
	mock := &mockS3{objects: map[string][]byte{
		"json/weapons/1.3/b/rapier.json": []byte(rapierJSON),
		"json/equipment/1.3/b/wand.json": []byte(`{"name":"Magic Wand","stat_block":{"spell_slots":{"holder":"wand"}}}`),
	}}
	r := newTestRouterWithS3(mock)
	insertEntry(t, "rap", "weapons", "Rapier", "json/weapons/1.3/b/rapier.json", "remastered",
		`{"weapon_types":["Melee"],"weapon_category":"Martial"}`)
	insertEntry(t, "mat", "equipment", "Dawnsilver Weapon", "json/equipment/1.3/b/x.json", "remastered",
		`{"material_use_host":"weapon","material_grants_traits":["Rare"]}`)

	// Material apply → 200 with the item now carrying the granted rarity.
	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest("GET", "/api/pfsrd2/entries/rap/apply/mat", nil))
	if w.Code != http.StatusOK {
		t.Fatalf("material apply %d: %s", w.Code, w.Body)
	}
	var mres struct {
		Applied string         `json:"applied"`
		Item    map[string]any `json:"item"`
	}
	json.Unmarshal(w.Body.Bytes(), &mres)
	if mres.Applied != "Dawnsilver Weapon" {
		t.Fatalf("applied = %q", mres.Applied)
	}
	if m := mres.Item["stat_block"].(map[string]any)["material"]; !reflect.DeepEqual(m, map[string]any{"name": "Dawnsilver", "game-id": "mat"}) {
		t.Errorf("material = %v", m) // he5ov
	}

	// Spell apply on a wand → 200; over-rank → 409.
	insertEntry(t, "wand", "equipment", "Magic Wand", "json/equipment/1.3/b/wand.json", "remastered",
		`{"spell_holder":"wand","spell_max_rank":9,"spell_excluded_types":["cantrip"]}`)
	lvl5 := `5`
	insertSpell(t, "fireball", "Fireball", lvl5, `{"traits":["Fire"]}`)
	insertSpell(t, "wish", "Wish", `10`, `{"traits":["Concentrate"]}`)
	insertSpell(t, "horde", "Horde of Underlings", `3`, `{"traits":["Rare","Concentrate"]}`)

	w = httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest("GET", "/api/pfsrd2/entries/wand/apply/fireball", nil))
	if w.Code != http.StatusOK {
		t.Fatalf("spell apply %d: %s", w.Code, w.Body)
	}
	w = httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest("GET", "/api/pfsrd2/entries/wand/apply/wish", nil))
	if w.Code != http.StatusConflict {
		t.Fatalf("over-rank spell %d, want 409", w.Code)
	}

	// The wand takes its spell's rarity (ppy8m).
	w = httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest("GET", "/api/pfsrd2/entries/wand/apply/horde", nil))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"traits":[{"name":"Rare"}]`) {
		t.Errorf("rare spell %d, want 200 and a rare wand: %s", w.Code, w.Body)
	}

	// rank holds the spell above its own rank (rfvm).
	for q, want := range map[string]int{
		"7": http.StatusOK, "": http.StatusOK, "4": http.StatusConflict, "10": http.StatusConflict,
		"0": http.StatusBadRequest, "-1": http.StatusBadRequest, "x": http.StatusBadRequest,
	} {
		w = httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest("GET", "/api/pfsrd2/entries/wand/apply/fireball?rank="+q, nil))
		if w.Code != want {
			t.Errorf("rank=%q: %d, want %d: %s", q, w.Code, want, w.Body)
		}
		if q == "7" && !strings.Contains(w.Body.String(), `"rank":7`) {
			t.Errorf("rank=7 not written: %s", w.Body)
		}
	}

	// No wand holds a cantrip or a focus spell (zyvyb).
	insertSpell(t, "light", "Light", `1`, `{"traits":["Cantrip","Concentrate"],"spell_type":"cantrip"}`)
	insertSpell(t, "lore", "Access Lore", `3`, `{"traits":["Uncommon","Oracle"],"spell_type":"focus"}`)
	for _, id := range []string{"light", "lore"} {
		w = httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest("GET", "/api/pfsrd2/entries/wand/apply/"+id, nil))
		if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), "can't hold a cantrip, focus spell or ritual") {
			t.Errorf("%s in a wand: %d %s, want 409 with the reason", id, w.Code, w.Body)
		}
	}

	// A staff's spells are fixed (wmaa).
	insertEntry(t, "staff", "equipment", "Staff of Fire", "json/equipment/1.3/b/wand.json", "remastered", `{"spell_holder":"staff"}`)
	w = httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest("GET", "/api/pfsrd2/entries/staff/apply/fireball", nil))
	if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), "only a scroll or wand takes a chosen spell") {
		t.Fatalf("spell on a staff: %d %s, want 409 with the reason", w.Code, w.Body)
	}
}

func insertSpell(t *testing.T, gameID, name, level, attrs string) {
	t.Helper()
	if _, err := db.Global().Exec(`INSERT INTO entries(game_id, type, name, current_schema_version,
		base_path, s3_key, level, edition, attrs) VALUES(?,?,?,?,?,?,?,?,?)`,
		gameID, "spells", name, "1.3", "spells/b/x.json", "json/spells/1.3/b/x.json", level, "remastered", attrs); err != nil {
		t.Fatalf("insert spell %s: %v", gameID, err)
	}
}

func TestApplyPropertyRune_RecordsInsteadOf422(t *testing.T) {
	setupTestDB(t)
	r := newTestRouterWithS3(applyMock())
	insertEntry(t, "rap", "weapons", "Rapier", "json/weapons/1.3/b/rapier.json", "remastered",
		`{"weapon_types":["Melee"],"damage_types":["piercing"],"weapon_category":"Martial"}`)
	insertEntry(t, "fla", "equipment", "Flaming", "json/equipment/1.3/b/flaming.json", "remastered",
		`{"rune_form":"property","rune_slot":"property","rune_host":"weapon"}`)

	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest("GET", "/api/pfsrd2/entries/rap/apply/fla?grade=8", nil))
	if w.Code != http.StatusOK {
		t.Fatalf("code %d, want 200 (6cpk): %s", w.Code, w.Body)
	}
	var got struct {
		Item    map[string]any   `json:"item"`
		Applied string           `json:"applied"`
		Patches []map[string]any `json:"patches"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.Applied != "Flaming" {
		t.Errorf("applied = %q", got.Applied)
	}
	runes, _ := got.Item["stat_block"].(map[string]any)["runes"].([]any)
	if len(runes) != 1 || runes[0].(map[string]any)["name"] != "Flaming" {
		t.Fatalf("stat_block.runes = %v", runes)
	}
	// The record is a patch group, so the card can highlight it.
	// The record is its own patch group, valid against the input item: the first
	// rune adds the whole list (the base weapon has no runes key).
	if len(got.Patches) != 1 || !strings.Contains(w.Body.String(), `"path":"/stat_block/runes"`) {
		t.Fatalf("patches = %v", got.Patches)
	}
}

func TestApplyEffectRune_AlsoRecorded(t *testing.T) {
	setupTestDB(t)
	r := newTestRouterWithS3(applyMock())
	insertEntry(t, "rap", "weapons", "Rapier", "json/weapons/1.3/b/rapier.json", "remastered",
		`{"weapon_types":["Melee"],"damage_types":["piercing"],"weapon_category":"Martial"}`)
	insertEntry(t, "pot", "equipment", "Weapon Potency", "json/equipment/1.3/b/potency.json", "remastered",
		`{"rune_form":"fundamental","rune_slot":"weapon_potency","rune_host":"weapon"}`)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest("GET", "/api/pfsrd2/entries/rap/apply/pot?grade=2", nil))
	if w.Code != http.StatusOK {
		t.Fatalf("code %d: %s", w.Code, w.Body)
	}
	body := w.Body.String()
	if !strings.Contains(body, `"runes":[{"game-id":"pot","level":2,"name":"Weapon Potency (+1)"}]`) {
		t.Fatalf("potency not recorded in stat_block.runes: %s", body)
	}
}

func TestApplyRune_StacksAndRejectsBadItem(t *testing.T) {
	setupTestDB(t)
	r := newTestRouterWithS3(applyMock())
	insertEntry(t, "rap", "weapons", "Rapier", "json/weapons/1.3/b/rapier.json", "remastered",
		`{"weapon_types":["Melee"],"damage_types":["piercing"],"weapon_category":"Martial"}`)
	insertEntry(t, "fla", "equipment", "Flaming", "json/equipment/1.3/b/flaming.json", "remastered",
		`{"rune_form":"property","rune_slot":"property","rune_host":"weapon"}`)
	post := func(body string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest("POST", "/api/pfsrd2/entries/rap/apply/fla?grade=8", strings.NewReader(body)))
		return w
	}
	// Stacking onto an item that already has runes appends (a second entry).
	w := post(`{"name":"Rapier","stat_block":{"runes":[{"name":"Weapon Potency (+1)"}]}}`)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"path":"/stat_block/runes/-"`) ||
		!strings.Contains(w.Body.String(), `"runes":[{"name":"Weapon Potency (+1)"},{`) {
		t.Fatalf("stack: %d %s", w.Code, w.Body)
	}
	// A null runes counts as empty.
	if w := post(`{"stat_block":{"runes":null}}`); w.Code != http.StatusOK {
		t.Fatalf("null runes: %d %s", w.Code, w.Body)
	}
	// Malformed bodies are client errors, not 500s or silent overwrites.
	for _, body := range []string{`{"name":"x"}`, `{"stat_block":{"runes":"Flaming"}}`, `{"stat_block":{"runes":{}}}`} {
		if w := post(body); w.Code != http.StatusBadRequest {
			t.Errorf("%s: code %d, want 400", body, w.Code)
		}
	}
}

// 7r9w review: a rune that supersedes an item bonus drops the old one, and that
// removal is in the patches (before the engine's add), so the patch sequence
// replays from the body item to the returned one.
func TestApplyToItemPost_SupersededItemBonusIsPatched(t *testing.T) {
	setupTestDB(t)
	r := newTestRouterWithS3(applyMock())
	insertEntry(t, "rap", "weapons", "Rapier", "json/weapons/1.3/b/rapier.json", "remastered",
		`{"weapon_types":["Melee"],"damage_types":["piercing"],"weapon_category":"Martial"}`)
	insertEntry(t, "pot", "equipment", "Weapon Potency", "json/equipment/1.3/b/potency.json", "remastered",
		`{"rune_form":"fundamental","rune_slot":"weapon_potency","rune_host":"weapon"}`)
	body := `{"name":"Rapier","stat_block":{"offense":{"weapon_modes":[{"weapon_type":"Melee",
		"modifiers":[{"type":"bonus","subtype":"attack","bonus_type":"item","bonus_value":1}]}]}}}`
	req := httptest.NewRequest("POST", "/api/pfsrd2/entries/rap/apply/pot?grade=2", strings.NewReader(body))
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("code %d: %s", w.Code, w.Body)
	}
	var res struct {
		Item    map[string]any `json:"item"`
		Patches []struct {
			Operations []struct{ Op, Path string } `json:"operations"`
		} `json:"patches"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &res); err != nil {
		t.Fatal(err)
	}
	mods := res.Item["stat_block"].(map[string]any)["offense"].(map[string]any)["weapon_modes"].([]any)[0].(map[string]any)["modifiers"].([]any)
	if len(mods) != 1 {
		t.Fatalf("modifiers = %v, want the one new item bonus", mods)
	}
	// The first group records the rune; the next takes the old bonus off.
	if len(res.Patches) < 2 || len(res.Patches[1].Operations) == 0 ||
		res.Patches[1].Operations[0].Op != "remove" ||
		res.Patches[1].Operations[0].Path != "/stat_block/offense/weapon_modes/0/modifiers/0" {
		t.Fatalf("the superseded bonus must be removed before the engine's patches: %s", w.Body)
	}
}

// 3lz7g: what was chosen when the rune was made is copied onto its record, so two
// copies of one rune with different answers stay distinct.
func TestApplyRune_RecordsChoices(t *testing.T) {
	setupTestDB(t)
	r := newTestRouterWithS3(applyMock())
	insertEntry(t, "rap", "weapons", "Rapier", "json/weapons/1.3/b/rapier.json", "remastered",
		`{"weapon_types":["Melee"],"damage_types":["piercing"],"weapon_category":"Martial"}`)
	insertEntry(t, "fla", "equipment", "Flaming", "json/equipment/1.3/b/flaming.json", "remastered",
		`{"rune_form":"property","rune_slot":"property","rune_host":"weapon"}`)
	do := func(method, choices, body string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest(method, "/api/pfsrd2/entries/rap/apply/fla?grade=8&choices="+url.QueryEscape(choices), strings.NewReader(body)))
		return w
	}
	item := func(w *httptest.ResponseRecorder) (string, []any) {
		t.Helper()
		if w.Code != http.StatusOK {
			t.Fatalf("code %d: %s", w.Code, w.Body)
		}
		var got struct {
			Item json.RawMessage `json:"item"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
			t.Fatal(err)
		}
		var doc struct {
			StatBlock struct {
				Runes []any `json:"runes"`
			} `json:"stat_block"`
		}
		if err := json.Unmarshal(got.Item, &doc); err != nil {
			t.Fatal(err)
		}
		return string(got.Item), doc.StatBlock.Runes
	}
	first, _ := item(do("GET", `{"damage_type":"fire"}`, ""))
	second, _ := item(do("POST", `{"creature_trait":["fungus","plant"]}`, first))
	_, runes := item(do("POST", "", second))
	if len(runes) != 3 {
		t.Fatalf("runes = %v", runes)
	}
	for i, want := range []any{
		map[string]any{"damage_type": "fire"},
		map[string]any{"creature_trait": []any{"fungus", "plant"}},
		nil,
	} {
		got, has := runes[i].(map[string]any)["choices"]
		if has != (want != nil) || !reflect.DeepEqual(got, want) {
			t.Errorf("runes[%d].choices = %v, want %v", i, got, want)
		}
	}
	if w := do("GET", `{"damage_type":5}`, ""); w.Code != http.StatusBadRequest {
		t.Errorf("malformed choices: code %d, want 400", w.Code)
	}
}

// he5ov: the ids recorded on the item are the applied entry's, not the item's.
func TestApply_RecordsTheAppliedEntrysIDs(t *testing.T) {
	setupTestDB(t)
	r := newTestRouterWithS3(applyMock())
	insertEntry(t, "rap", "weapons", "Rapier", "json/weapons/1.3/b/rapier.json", "remastered",
		`{"weapon_types":["Melee"],"damage_types":["piercing"],"weapon_category":"Martial"}`)
	insertEntry(t, "fla", "equipment", "Flaming", "json/equipment/1.3/b/flaming.json", "remastered",
		`{"rune_form":"property","rune_slot":"property","rune_host":"weapon"}`)
	insertEntry(t, "sil", "equipment", "Silver Weapon", "json/equipment/1.3/b/x.json", "remastered",
		`{"material_use_host":"weapon"}`)
	if _, err := db.Global().Exec(`UPDATE entries SET aonid = id + 1000`); err != nil {
		t.Fatal(err)
	}
	toEntryIDs(t)
	for _, c := range []struct{ gameID, at string }{{"fla", "runes"}, {"sil", "material"}} {
		var entryID string
		var aonid float64
		if err := db.Global().QueryRow(`SELECT entry_id, aonid FROM entries WHERE game_id = ?`, c.gameID).Scan(&entryID, &aonid); err != nil {
			t.Fatal(err)
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest("GET", "/api/pfsrd2/entries/rap/apply/"+c.gameID, nil))
		var got struct {
			Item struct {
				StatBlock map[string]any `json:"stat_block"`
			} `json:"item"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil || w.Code != http.StatusOK {
			t.Fatalf("%s: %d %v %s", c.gameID, w.Code, err, w.Body)
		}
		rec := got.Item.StatBlock[c.at]
		if l, ok := rec.([]any); ok && len(l) == 1 {
			rec = l[0]
		}
		m, _ := rec.(map[string]any)
		if m["entry-id"] != entryID || m["aonid"] != aonid || m["game-id"] != c.gameID || m["game-obj"] != "Equipment" {
			t.Errorf("%s = %v, want entry-id %s, aonid %v", c.at, rec, entryID, aonid)
		}
	}
}

// 1n3n5: a property rune's damage survives striking in either order, doesn't double when
// the rune is etched again, and stays off a mode without damage.
func TestApplyRune_AddsDamage(t *testing.T) {
	setupTestDB(t)
	damage := func(name string) string {
		return `"effects":[{"type":"stat_block_section","subtype":"rune_effect","operation":"add_item",
			"target":"$.stat_block.offense.weapon_modes[*].damage","item":{"type":"stat_block_section","subtype":"attack_damage",
			"damage_type":"fire","formula":"1d6","dice_count":1,"die_size":6,"rune":"` + name + `"}}],"rune":{"effects_complete":false}`
	}
	striking := `{"name":"Striking","edition":"remastered","stat_block":{"rune":{"form":"fundamental","slot":"striking"},"variants":[
		{"level":4,"name":"Striking","price":{"currency":"gp","value":65},"effects":[{"operation":"replace","target":"$.stat_block.offense.weapon_modes[*].damage[*].dice_count","value":2}]},
		{"level":12,"name":"Striking (Greater)","price":{"currency":"gp","value":1065},"effects":[{"operation":"replace","target":"$.stat_block.offense.weapon_modes[*].damage[*].dice_count","value":3}]}]}}`
	flaming := func(edition string) string {
		return `{"name":"Flaming","edition":"` + edition + `","stat_block":{"rune":{"form":"property","slot":"property"},"variants":[
		{"level":8,"name":"Flaming","price":{"currency":"gp","value":500},` + damage("flaming") + `},
		{"level":15,"name":"Flaming (Greater)","price":{"currency":"gp","value":6500},` + damage("flaming") + `}]}}`
	}
	r := newTestRouterWithS3(&mockS3{objects: map[string][]byte{
		"str": []byte(striking), "fla": []byte(flaming("remastered")), "old": []byte(flaming("legacy")),
	}})
	insertEntry(t, "sword", "weapons", "Longsword", "sword", "remastered", `{"weapon_types":["Melee"],"damage_types":["slashing"],"weapon_category":"Martial"}`)
	insertEntry(t, "str", "equipment", "Striking", "str", "remastered", `{"rune_form":"fundamental","rune_slot":"striking","rune_host":"weapon"}`)
	for _, id := range []string{"fla", "old"} {
		insertEntry(t, id, "equipment", "Flaming", id, "remastered", `{"rune_form":"property","rune_slot":"property","rune_host":"weapon"}`)
	}
	if _, err := db.Global().Exec(`UPDATE entries SET level = 9 WHERE game_id = 'sword'`); err != nil {
		t.Fatal(err)
	}
	const sword = `{"name":"Longsword","stat_block":{"level":9,"price":{"currency":"gp","value":1},"offense":{"weapon_modes":[
		{"weapon_type":"Melee","damage":[{"damage_type":"slashing","dice_count":1,"die_size":8,"formula":"1d8"}]}%s]}}}`
	plain := fmt.Sprintf(sword, "")
	// Etched before the data marked anything: a record, no damage.
	saved := strings.Replace(plain, `"stat_block":{`, `"stat_block":{"runes":[{"name":"Flaming","form":"property","price":{"currency":"gp","value":500}}],`, 1)

	for name, tc := range map[string]struct {
		item    string
		applies []string
		damage  string
		runes   int
		gp      float64
		skipped int
	}{
		"striking first":          {plain, []string{"str?grade=4", "fla?grade=8"}, "2d8 slashing, 1d6 fire", 2, 566, 0},
		"flaming first":           {plain, []string{"fla?grade=8", "str?grade=4"}, "2d8 slashing, 1d6 fire", 2, 566, 0},
		"striking raised":         {plain, []string{"str?grade=4", "fla?grade=8", "str?grade=12"}, "3d8 slashing, 1d6 fire", 2, 1566, 0},
		"again":                   {plain, []string{"fla?grade=8", "fla?grade=8"}, "1d8 slashing, 1d6 fire", 1, 501, 0},
		"raised, other edition":   {plain, []string{"old?grade=8", "str?grade=4", "fla?grade=15"}, "2d8 slashing, 1d6 fire", 2, 6566, 0},
		"lowered":                 {plain, []string{"fla?grade=15", "fla?grade=8"}, "1d8 slashing, 1d6 fire", 1, 501, 0},
		"lowered below the sword": {plain, []string{"fla?grade=15", "str?grade=4", "fla?grade=8"}, "2d8 slashing, 1d6 fire", 2, 566, 0},
		"two modes":               {fmt.Sprintf(sword, `,{"weapon_type":"Ranged","damage":[{"damage_type":"piercing","dice_count":1,"die_size":4,"formula":"1d4"}]}`), []string{"fla?grade=8", "str?grade=4"}, "2d8 slashing, 1d6 fire | 2d4 piercing, 1d6 fire", 2, 566, 0},
		"saved without a marker":  {saved, []string{"fla?grade=15"}, "1d8 slashing, 1d6 fire", 1, 6001, 0},
		"a mode without a damage": {fmt.Sprintf(sword, `,{"weapon_type":"Ranged"}`), []string{"fla?grade=8"}, "1d8 slashing, 1d6 fire | none", 1, 501, 1},
	} {
		t.Run(name, func(t *testing.T) {
			doc, skipped := tc.item, 0
			for _, a := range tc.applies {
				w := httptest.NewRecorder()
				r.ServeHTTP(w, httptest.NewRequest("POST", "/api/pfsrd2/entries/sword/apply/"+a, strings.NewReader(doc)))
				if w.Code != http.StatusOK {
					t.Fatalf("%s: %d %s", a, w.Code, w.Body)
				}
				var res struct {
					Item    json.RawMessage
					Skipped []string
				}
				if err := json.Unmarshal(w.Body.Bytes(), &res); err != nil {
					t.Fatal(err)
				}
				doc, skipped = string(res.Item), skipped+len(res.Skipped)
			}
			var got struct {
				StatBlock struct {
					Level   float64
					Price   struct{ Value float64 }
					Runes   []map[string]any
					Offense struct {
						Modes []struct {
							Damage []struct {
								Formula string
								Type    string `json:"damage_type"`
								Rune    string
							}
						} `json:"weapon_modes"`
					}
				} `json:"stat_block"`
			}
			if err := json.Unmarshal([]byte(doc), &got); err != nil {
				t.Fatal(err)
			}
			var modes []string
			for _, m := range got.StatBlock.Offense.Modes {
				var parts []string
				for _, d := range m.Damage {
					parts = append(parts, d.Formula+" "+d.Type)
					if (d.Type == "fire") != (d.Rune == "flaming") {
						t.Errorf("damage %+v: only the rune's names its rune", d)
					}
				}
				modes = append(modes, cmp.Or(strings.Join(parts, ", "), "none"))
			}
			if s := strings.Join(modes, " | "); s != tc.damage {
				t.Errorf("damage %q, want %q", s, tc.damage)
			}
			if len(got.StatBlock.Runes) != tc.runes || got.StatBlock.Price.Value != tc.gp || skipped != tc.skipped {
				t.Errorf("runes %v, price %v, skipped %d", got.StatBlock.Runes, got.StatBlock.Price.Value, skipped)
			}
			level := 9.0 // the sword's own
			for _, rec := range got.StatBlock.Runes {
				if l, ok := rec["level"].(float64); ok {
					level = max(level, l)
				}
			}
			if got.StatBlock.Level != level {
				t.Errorf("level %v, want %v: the highest of the item's and its runes'", got.StatBlock.Level, level)
			}
			for _, rec := range got.StatBlock.Runes {
				_, judged := rec["effects_complete"]
				if rec["edition"] == nil || judged != (rec["form"] == "property") {
					t.Errorf("record %v: want its edition, and effects_complete where the grade has it", rec)
				}
			}
		})
	}
}

// 4b67t: handwraps take weapon runes, each recorded with what it requires of an attack,
// and nothing else a weapon takes. There's no mode, so a fundamental rune's effect
// changes nothing.
func TestHandwraps_TakeWeaponRunesOnly(t *testing.T) {
	setupTestDB(t)
	const clauses = `[{"op":"in","path":"$.stat_block.offense.weapon_modes[*].damage[*].damage_type","values":["piercing","slashing"]},` +
		`{"op":"in","path":"$.stat_block.offense.weapon_modes[*].weapon_type","values":["Melee"]}]`
	r := newTestRouterWithS3(&mockS3{objects: map[string][]byte{
		"wraps": []byte(`{"name":"Handwraps of Mighty Blows","stat_block":{"level":2}}`),
		"sword": []byte(`{"name":"Longsword","stat_block":{"level":0}}`),
		"pot": []byte(`{"name":"Weapon Potency","stat_block":{"rune":{"form":"fundamental","slot":"weapon_potency"},"variants":[
			{"level":2,"name":"Weapon Potency (+1)","price":{"currency":"gp","value":35},"effects":[{"operation":"add_modifier",
			"target":"$.stat_block.offense.weapon_modes[*].modifiers","modifier":{"type":"bonus","subtype":"attack","bonus_type":"item","bonus_value":1}}]}]}}`),
		"str": []byte(`{"name":"Striking","stat_block":{"rune":{"form":"fundamental","slot":"striking"},"variants":[
			{"level":4,"name":"Striking","price":{"currency":"gp","value":65},"effects":[{"operation":"replace",
			"target":"$.stat_block.offense.weapon_modes[*].damage[*].dice_count","value":2}]}]}}`),
		"wou": []byte(`{"name":"Wounding","stat_block":{"level":7,"price":{"currency":"gp","value":340},
			"rune":{"form":"property","slot":"property","requires":` + clauses + `}}}`),
	}})
	insertEntry(t, "wraps", "equipment", "Handwraps of Mighty Blows", "wraps", "remastered", `{"item_category":"Worn Items"}`)
	insertEntry(t, "other", "equipment", "Dragon Handwraps", "wraps", "remastered", `{"item_category":"Worn Items"}`)
	insertEntry(t, "sword", "weapons", "Longsword", "sword", "remastered", `{"weapon_types":["Melee"],"damage_types":["slashing"]}`)
	rune := func(id, name, form, slot, requires string) {
		insertEntry(t, id, "equipment", name, id, "remastered",
			`{"rune_form":"`+form+`","rune_slot":"`+slot+`","rune_host":"weapon","rune_requires":`+requires+`}`)
	}
	rune("pot", "Weapon Potency", "fundamental", "weapon_potency", `[]`)
	rune("str", "Striking", "fundamental", "striking", `[]`)
	rune("wou", "Wounding", "property", "property", clauses)
	rune("ret", "Returning", "property", "property", `[{"op":"in","path":"$.stat_block.traits[*].name","values":["Thrown"]}]`)
	rune("kin", "Kin-Warding", "property", "property", `[{"op":"in","path":"$.name","values":["Clan Dagger"]}]`)
	rune("ran", "Ranged only", "property", "property", `[{"op":"in","path":"$.stat_block.offense.weapon_modes[*].weapon_type","values":["Ranged"]}]`)
	insertEntry(t, "sil", "equipment", "Silver Weapon", "sil", "remastered", `{"material_use_host":"weapon"}`)
	toEntryIDs(t)
	const wrapsID = "eff5f97b-def5-4e93-9a58-4912f7d8343d"
	mustExec(t, db.Global(), `UPDATE entries SET level = 2, entry_id = '`+wrapsID+`' WHERE game_id = 'wraps'`)

	const entries = "/api/pfsrd2/entries/"
	var list struct {
		Item      struct{ Host string }
		Runes     struct{ Fundamental, Property []struct{ Name string } }
		Materials []any
	}
	w := do(r, "GET", entries+wrapsID+"/eligible", "")
	if err := json.Unmarshal(w.Body.Bytes(), &list); err != nil {
		t.Fatal(err)
	}
	if got := fmt.Sprint(list); got != "{{weapon} {[{Weapon Potency} {Striking}] [{Wounding} {Returning}]} []}" {
		t.Errorf("eligible = %s", got)
	}

	for _, path := range []string{wrapsID + "/apply/sil", wrapsID + "/apply/kin", wrapsID + "/apply/ran", "other/apply/pot"} {
		if w := do(r, "GET", entries+path, ""); w.Code != http.StatusConflict {
			t.Errorf("%s: %d, want 409: %s", path, w.Code, w.Body)
		}
	}

	doc := `{"name":"Handwraps of Mighty Blows","stat_block":{"level":2}}`
	type result struct {
		Item struct {
			StatBlock struct {
				Level   float64
				Price   struct{ Value float64 }
				Runes   []map[string]any
				Offense any
			} `json:"stat_block"`
		}
	}
	apply := func(host, effect string) (res result) {
		t.Helper()
		w := do(r, "POST", entries+host+"/apply/"+effect, doc)
		var raw struct{ Item json.RawMessage }
		if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &raw) != nil || json.Unmarshal(w.Body.Bytes(), &res) != nil {
			t.Fatalf("%s: %d %s", effect, w.Code, w.Body)
		}
		doc = string(raw.Item)
		return res
	}
	apply(wrapsID, "pot?grade=2")
	apply(wrapsID, "str?grade=4")
	sb := apply(wrapsID, "wou").Item.StatBlock
	if len(sb.Runes) != 3 || sb.Price.Value != 35+65+340 || sb.Level != 7 || sb.Offense != nil {
		t.Fatalf("stat_block = %+v, want 3 runes, 440 gp, level 7 and no offense", sb)
	}
	var want any
	if err := json.Unmarshal([]byte(clauses), &want); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(sb.Runes[2]["requires"], want) {
		t.Errorf("wounding's requires = %v", sb.Runes[2]["requires"])
	}
	for _, rec := range sb.Runes[:2] {
		if _, has := rec["requires"]; has {
			t.Errorf("%v has requires, but the rune prints none", rec["name"])
		}
	}
	// A weapon's rune was checked when it was etched.
	doc = `{"name":"Longsword","stat_block":{"level":0}}`
	if rec := apply("sword", "wou").Item.StatBlock.Runes[0]; rec["requires"] != nil {
		t.Errorf("a weapon's rune has requires: %v", rec)
	}
}
