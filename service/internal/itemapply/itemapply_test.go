package itemapply

import (
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/521studios/pfsrd2-data-api/internal/eligibility"
	"github.com/521studios/pfsrd2-data-api/internal/template"
)

func TestKindOf(t *testing.T) {
	if KindOf("spells", nil) != KindSpell {
		t.Error("spells → KindSpell")
	}
	if KindOf("equipment", json.RawMessage(`{"rune_host":"weapon"}`)) != KindRune {
		t.Error("rune_host → KindRune")
	}
	if KindOf("equipment", json.RawMessage(`{"material_use_host":"weapon"}`)) != KindMaterial {
		t.Error("material → KindMaterial")
	}
	if KindOf("equipment", json.RawMessage(`{"item_category":"Consumables"}`)) != KindUnknown {
		t.Error("plain item → KindUnknown")
	}
}

func TestRuneVariantEffects_SelectsGradeAndNormalizesTarget(t *testing.T) {
	doc := map[string]any{"stat_block": map[string]any{"variants": []any{
		map[string]any{"level": float64(2), "name": "Weapon Potency (+1)", "effects": []any{
			map[string]any{"operation": "add_modifier",
				"target":   "$.stat_block.offense.weapon_modes[*].modifiers",
				"modifier": map[string]any{"type": "bonus", "subtype": "attack", "bonus_type": "item", "bonus_value": float64(1)}},
		}},
		map[string]any{"level": float64(10), "name": "Weapon Potency (+2)", "effects": []any{
			map[string]any{"operation": "add_modifier",
				"target":   "$.stat_block.offense.weapon_modes[*].modifiers",
				"modifier": map[string]any{"bonus_value": float64(2)}},
		}},
	}}}
	effs, label, err := RuneVariantEffects(doc, 10)
	if err != nil {
		t.Fatal(err)
	}
	if label != "Weapon Potency (+2)" || len(effs) != 1 {
		t.Fatalf("label=%q effs=%d", label, len(effs))
	}
	// Target normalized from $.stat_block.… to the engine's stat_block-relative form.
	if effs[0].Target != "$.offense.weapon_modes[*].modifiers" {
		t.Fatalf("target = %q, want normalized", effs[0].Target)
	}
	// grade 0 → first (lowest) grade.
	_, label0, _ := RuneVariantEffects(doc, 0)
	if label0 != "Weapon Potency (+1)" {
		t.Fatalf("grade 0 label = %q, want +1", label0)
	}
}

func TestRuneVariantEffects_PropertyRuneNoEffects(t *testing.T) {
	// A property rune carries its mechanics as prose — the selected variant has no
	// executable effects. That's nil effects + its label, not an error (6cpk): the
	// apply records the rune instead of refusing it.
	doc := map[string]any{"stat_block": map[string]any{"variants": []any{
		map[string]any{"level": float64(4), "name": "Flaming"}, // no "effects" key
	}}}
	effs, label, err := RuneVariantEffects(doc, 4)
	if err != nil || effs != nil || label != "Flaming" {
		t.Errorf("effs=%v label=%q err=%v, want nil, Flaming, nil", effs, label, err)
	}
	// A rune doc with no stat_block at all also errors rather than panicking.
	if _, _, err := RuneVariantEffects(map[string]any{}, 0); err == nil {
		t.Error("a rune with no stat_block must error")
	}
}

func TestRuneVariantEffects_UngradedRune(t *testing.T) {
	// A rune with no variants array carries its effects directly on stat_block.effects.
	doc := map[string]any{"stat_block": map[string]any{"effects": []any{
		map[string]any{"operation": "add_modifier",
			"target":   "$.stat_block.defense.modifiers",
			"modifier": map[string]any{"bonus_value": float64(1)}},
	}}}
	effs, _, err := RuneVariantEffects(doc, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(effs) != 1 || effs[0].Target != "$.defense.modifiers" {
		t.Fatalf("ungraded effects not returned/normalized: %+v", effs)
	}
}

func TestApplyMaterial_TraitsAndRarity(t *testing.T) {
	item := map[string]any{"stat_block": map[string]any{"traits": []any{
		map[string]any{"name": "Magical"}, map[string]any{"name": "Uncommon"},
	}}}
	// Dawnsilver-like: grants Silver + Rare + precious (precious classifies the material).
	attrs := json.RawMessage(`{"material_use_host":"weapon","material_grants_traits":["Silver","Rare","precious"]}`)
	if err := ApplyMaterial(item, Ref{}, attrs, eligibility.ItemFacts{Host: "weapon"}, MaterialPick{}); err != nil {
		t.Fatal(err)
	}
	names := traitNames(item)
	if !names["Silver"] || !names["Magical"] {
		t.Fatalf("granted + existing traits missing: %v", names)
	}
	if names["precious"] {
		t.Error("precious must not propagate to the item")
	}
	// Rarity is the more restrictive of Uncommon (item) and Rare (material) → Rare;
	// the old Uncommon is dropped (an item has exactly one rarity).
	if !names["Rare"] || names["Uncommon"] {
		t.Fatalf("rarity not resolved to Rare: %v", names)
	}

	// Boundary: a material whose use-host doesn't match the item is refused.
	if err := ApplyMaterial(item, Ref{}, json.RawMessage(`{"material_use_host":"armor"}`),
		eligibility.ItemFacts{Host: "weapon"}, MaterialPick{}); err == nil {
		t.Error("armor material on a weapon should be refused")
	}
}

func TestApplyMaterial_NoFabricatedCommonRarity(t *testing.T) {
	facts := eligibility.ItemFacts{Host: "weapon"}
	// A common item (no explicit rarity trait) + a material granting no rarity must
	// NOT gain a fabricated "Common" trait.
	item := map[string]any{"stat_block": map[string]any{"traits": []any{map[string]any{"name": "Versatile"}}}}
	if err := ApplyMaterial(item, Ref{}, json.RawMessage(`{"material_use_host":"weapon","material_grants_traits":["Silver"]}`), facts, MaterialPick{}); err != nil {
		t.Fatal(err)
	}
	n := traitNames(item)
	if n["Common"] {
		t.Errorf("must not fabricate a Common rarity trait: %v", n)
	}
	if !n["Silver"] || !n["Versatile"] {
		t.Errorf("expected Versatile + Silver: %v", n)
	}

	// A common item + a material granting Rare DOES gain the Rare rarity.
	item2 := map[string]any{"stat_block": map[string]any{"traits": []any{}}}
	if err := ApplyMaterial(item2, Ref{}, json.RawMessage(`{"material_use_host":"weapon","material_grants_traits":["Rare"]}`), facts, MaterialPick{}); err != nil {
		t.Fatal(err)
	}
	if !traitNames(item2)["Rare"] {
		t.Error("a granted rarity should be applied even when the item had none")
	}
}

// A use page grants nothing: its rarity is its own trait (ufatr).
func TestApplyMaterial_RarityOfTheUsePage(t *testing.T) {
	for _, c := range []struct{ item, page, want []string }{
		{nil, []string{"Uncommon"}, []string{"Uncommon"}},
		{[]string{"Uncommon", "Versatile"}, []string{"Rare"}, []string{"Versatile", "Rare"}},
		{[]string{"Unique"}, []string{"Rare"}, []string{"Unique"}},
		{[]string{"Versatile"}, []string{"Consumable", "Rare"}, []string{"Versatile", "Rare"}}, // only its rarity
		{[]string{"Versatile"}, nil, []string{"Versatile"}},
	} {
		traits := []any{}
		for _, n := range c.item {
			traits = append(traits, map[string]any{"name": n})
		}
		item := map[string]any{"stat_block": map[string]any{"traits": traits}}
		attrs, _ := json.Marshal(map[string]any{"material_use_host": "weapon", "traits": c.page})
		if err := ApplyMaterial(item, Ref{}, attrs, eligibility.ItemFacts{Host: "weapon"}, MaterialPick{}); err != nil {
			t.Fatal(err)
		}
		got := []string{}
		for _, x := range item["stat_block"].(map[string]any)["traits"].([]any) {
			got = append(got, x.(map[string]any)["name"].(string))
		}
		if !slices.Equal(got, c.want) {
			t.Errorf("%v made from %v: traits %v, want %v", c.item, c.page, got, c.want)
		}
	}
}

func TestApply_MalformedAttrsIsNotIneligible(t *testing.T) {
	// A parse failure on our own index attrs is a data-integrity error (→ 500), never
	// a boundary refusal (→ 409) — the two must stay distinguishable.
	facts := eligibility.ItemFacts{Host: "weapon"}
	item := map[string]any{"stat_block": map[string]any{"traits": []any{}}}
	if err := ApplyMaterial(item, Ref{}, json.RawMessage(`{ not json`), facts, MaterialPick{}); err == nil {
		t.Fatal("malformed material attrs should error")
	} else if errors.Is(err, ErrIneligible) {
		t.Error("malformed material attrs must NOT be classified as ineligible (409)")
	}

	holder := map[string]any{"stat_block": map[string]any{"spell_slots": map[string]any{"holder": "wand"}}}
	if err := ApplySpell(holder, json.RawMessage(`{ not json`), "Fireball", 0, 5, 0, "spell"); err == nil {
		t.Fatal("malformed holder attrs should error")
	} else if errors.Is(err, ErrIneligible) {
		t.Error("malformed holder attrs must NOT be classified as ineligible (409)")
	}

	// A genuine boundary miss IS ineligible.
	if err := ApplySpell(holder, json.RawMessage(`{"spell_holder":"wand","spell_max_rank":3}`), "Wish", 0, 9, 0, "spell"); !errors.Is(err, ErrIneligible) {
		t.Errorf("over-rank spell should be ErrIneligible, got %v", err)
	}
}

func TestApplySpell_Boundaries(t *testing.T) {
	wand := json.RawMessage(`{"spell_holder":"wand","spell_max_rank":9,"spell_excluded_types":["cantrip","focus","ritual"]}`)
	newHolder := func() map[string]any {
		return map[string]any{"stat_block": map[string]any{"spell_slots": map[string]any{"holder": "wand"}}}
	}

	// A rank-5 non-cantrip fits and is written into the slot.
	h := newHolder()
	if err := ApplySpell(h, wand, "Fireball", 12345, 5, 0, "spell"); err != nil {
		t.Fatal(err)
	}
	slot := h["stat_block"].(map[string]any)["spell_slots"].(map[string]any)["spell"].(map[string]any)
	if slot["name"] != "Fireball" || slot["aonid"] != 12345 {
		t.Fatalf("spell slot = %+v", slot)
	}

	// Rank over max → refused.
	if err := ApplySpell(newHolder(), wand, "Wish", 0, 10, 0, "spell"); err == nil {
		t.Error("rank 10 > max 9 should be refused")
	}
	// Cantrips and focus spells are refused, whatever the holder's own list says.
	for _, typ := range []string{"cantrip", "focus"} {
		h := newHolder()
		if err := ApplySpell(h, json.RawMessage(`{"spell_holder":"scroll","spell_max_rank":10,"spell_excluded_types":[]}`), "X", 0, 1, 0, typ); !errors.Is(err, ErrIneligible) {
			t.Errorf("%s: %v, want ErrIneligible", typ, err)
		}
		if h["stat_block"].(map[string]any)["spell_slots"].(map[string]any)["spell"] != nil {
			t.Errorf("%s was written into the slot", typ)
		}
	}
	// Not a holder → refused.
	if err := ApplySpell(newHolder(), json.RawMessage(`{}`), "Light", 0, 1, 0, "spell"); err == nil {
		t.Error("a non-holder should be refused")
	}
}

func TestEnsureModifierTargets(t *testing.T) {
	item := map[string]any{"stat_block": map[string]any{"offense": map[string]any{
		"weapon_modes": []any{map[string]any{"weapon_type": "Melee"}}, // no modifiers key
	}}}
	effs := []template.Effect{{Operation: "add_modifier", Target: "$.offense.weapon_modes[*].modifiers"}}
	EnsureModifierTargets(item, effs)
	mode := item["stat_block"].(map[string]any)["offense"].(map[string]any)["weapon_modes"].([]any)[0].(map[string]any)
	if _, ok := mode["modifiers"].([]any); !ok {
		t.Fatalf("modifiers array not seeded: %+v", mode)
	}
	// Never fabricates intermediate objects: a target under a missing parent is left alone.
	bare := map[string]any{"stat_block": map[string]any{}}
	EnsureModifierTargets(bare, []template.Effect{{Operation: "add_modifier", Target: "$.defense.modifiers"}})
	if _, exists := bare["stat_block"].(map[string]any)["defense"]; exists {
		t.Error("must not create the intermediate defense object")
	}
	// Non-add_modifier effects are ignored.
	item2 := map[string]any{"stat_block": map[string]any{"offense": map[string]any{"weapon_modes": []any{map[string]any{}}}}}
	EnsureModifierTargets(item2, []template.Effect{{Operation: "replace", Target: "$.offense.weapon_modes[*].foo"}})
	m2 := item2["stat_block"].(map[string]any)["offense"].(map[string]any)["weapon_modes"].([]any)[0].(map[string]any)
	if _, exists := m2["foo"]; exists {
		t.Error("replace target must not be seeded")
	}
}

func traitNames(doc map[string]any) map[string]bool {
	out := map[string]bool{}
	for _, t := range doc["stat_block"].(map[string]any)["traits"].([]any) {
		if tm, ok := t.(map[string]any); ok {
			if n, ok := tm["name"].(string); ok {
				out[n] = true
			}
		}
	}
	return out
}

func TestAppendRune_RecordsGradeLevelPriceForm(t *testing.T) {
	flaming := map[string]any{"name": "Flaming", "stat_block": map[string]any{
		"rune": map[string]any{"form": "property"},
		"variants": []any{
			map[string]any{"level": float64(8), "name": "Flaming", "price": map[string]any{"text": "500 gp", "value": float64(500)}},
			map[string]any{"level": float64(15), "name": "Flaming (Greater)", "price": map[string]any{"text": "6,500 gp", "value": float64(6500)}},
		}}}
	item := map[string]any{"stat_block": map[string]any{}}
	if err := AppendRune(item, flaming, 15, Ref{}, nil, Host{}); err != nil {
		t.Fatal(err)
	}
	r0 := item["stat_block"].(map[string]any)["runes"].([]any)[0].(map[string]any)
	if err := AppendRune(item, flaming, 0, Ref{}, nil, Host{}); err != nil { // unspecified → lowest grade
		t.Fatal(err)
	}
	runes := item["stat_block"].(map[string]any)["runes"].([]any)
	if len(runes) != 1 {
		t.Fatalf("runes = %v, want the second etching in the first's place", runes)
	}
	r1 := runes[0].(map[string]any)
	if r0["name"] != "Flaming (Greater)" || r0["level"] != float64(15) || r0["form"] != "property" {
		t.Errorf("greater record = %v", r0)
	}
	if r0["price"].(map[string]any)["text"] != "6,500 gp" {
		t.Errorf("greater price = %v", r0["price"])
	}
	if r1["name"] != "Flaming" || r1["level"] != float64(8) {
		t.Errorf("lowest record = %v", r1)
	}
	// Ungraded rune: name falls back to the doc, level/price from its stat_block.
	plain := map[string]any{"name": "Ghost Touch", "stat_block": map[string]any{"level": float64(4)}}
	item2 := map[string]any{"stat_block": map[string]any{}}
	if err := AppendRune(item2, plain, 0, Ref{}, nil, Host{}); err != nil {
		t.Fatal(err)
	}
	g := item2["stat_block"].(map[string]any)["runes"].([]any)[0].(map[string]any)
	if g["name"] != "Ghost Touch" || g["level"] != float64(4) {
		t.Errorf("ungraded record = %v", g)
	}
	if err := AppendRune(map[string]any{}, flaming, 8, Ref{}, nil, Host{}); err == nil {
		t.Error("an item with no stat_block must error")
	}
	if err := AppendRune(item, flaming, 9, Ref{}, nil, Host{}); err == nil {
		t.Error("a grade that matches no variant must error")
	}
}

func TestAppendRune_RaisesLevelAndAddsPrice(t *testing.T) {
	gpPrice := func(v float64) map[string]any { return map[string]any{"currency": "gp", "value": v} }
	potency := map[string]any{"name": "Weapon Potency", "stat_block": map[string]any{"variants": []any{
		map[string]any{"level": float64(2), "name": "Weapon Potency (+1)", "price": gpPrice(35)}}}}
	flaming := map[string]any{"name": "Flaming", "stat_block": map[string]any{"variants": []any{
		map[string]any{"level": float64(8), "name": "Flaming", "price": gpPrice(500)}}}}
	item := map[string]any{"stat_block": map[string]any{
		"level": float64(0),
		"price": map[string]any{"type": "stat_block_section", "subtype": "price", "currency": "gp", "value": float64(1), "text": "1 gp"},
	}}
	for _, r := range []map[string]any{potency, flaming} {
		if err := AppendRune(item, r, 0, Ref{}, nil, Host{}); err != nil {
			t.Fatal(err)
		}
	}
	sb := item["stat_block"].(map[string]any)
	if sb["level"] != float64(8) {
		t.Errorf("level = %v, want 8 (highest rune)", sb["level"])
	}
	p := sb["price"].(map[string]any)
	if p["value"] != float64(536) || p["text"] != "536 gp" || p["currency"] != "gp" || p["subtype"] != "price" {
		t.Errorf("price = %v, want 1 + 35 + 500 = 536 gp", p)
	}
	// A lower-level rune never lowers the level.
	if err := AppendRune(item, potency, 0, Ref{}, nil, Host{}); err != nil {
		t.Fatal(err)
	}
	if sb["level"] != float64(8) {
		t.Errorf("level dropped to %v", sb["level"])
	}
}

func TestAddCp_CurrenciesAndFormat(t *testing.T) {
	sb := map[string]any{"price": map[string]any{"currency": "sp", "value": float64(5)}} // 5 sp
	addCp(sb, 150000)
	if p := sb["price"].(map[string]any); p["value"] != 1500.5 || p["text"] != "1,500.5 gp" {
		t.Errorf("5 sp + 1500 gp = %v", p)
	}
	none := map[string]any{} // unpriced item takes the rune's price
	addCp(none, 6500)
	if none["price"].(map[string]any)["text"] != "65 gp" {
		t.Errorf("unpriced item: %v", none["price"])
	}
	// An item price that can't be summed is left alone, not overwritten.
	for _, p := range []map[string]any{
		{"text": "varies"}, // text only
		{"currency": "gp", "value": float64(1), "per": float64(10)}, // per a quantity
	} {
		sb := map[string]any{"price": p}
		addCp(sb, 50000)
		if sb["price"].(map[string]any)["value"] != p["value"] {
			t.Errorf("unsummable price %v was changed to %v", p, sb["price"])
		}
	}
	for gp, want := range map[float64]string{0.07: "0.07 gp", 1234567: "1,234,567 gp", 100: "100 gp",
		1.999: "2 gp", -1.5: "-1.5 gp", 0.1: "0.1 gp"} {
		if got := formatGp(gp); got != want {
			t.Errorf("formatGp(%v) = %q, want %q", gp, got, want)
		}
	}
}

// 7r9w: +1 → +2 potency upgrades the slot: one record, charged the difference,
// and the +2 item bonus replaces the +1.
func TestAppendRune_UpgradeChargesDifference(t *testing.T) {
	gp := func(v float64) map[string]any { return map[string]any{"currency": "gp", "value": v} }
	rune := map[string]any{"form": "fundamental", "slot": "weapon_potency"}
	potency := map[string]any{"name": "Weapon Potency", "stat_block": map[string]any{"rune": rune, "variants": []any{
		map[string]any{"level": float64(2), "name": "Weapon Potency (+1)", "price": gp(35)},
		map[string]any{"level": float64(10), "name": "Weapon Potency (+2)", "price": gp(935)}}}}
	flaming := map[string]any{"name": "Flaming", "stat_block": map[string]any{
		"rune":  map[string]any{"form": "property", "slot": "property"},
		"level": float64(8), "price": gp(500)}}
	item := map[string]any{"stat_block": map[string]any{"level": float64(0), "price": gp(1)}}
	for _, step := range []struct {
		doc   map[string]any
		grade int
	}{{potency, 2}, {flaming, 0}, {potency, 10}} {
		if err := AppendRune(item, step.doc, step.grade, Ref{GameID: fmt.Sprintf("g%d", step.grade)}, nil, Host{}); err != nil {
			t.Fatal(err)
		}
	}
	sb := item["stat_block"].(map[string]any)
	runes := sb["runes"].([]any)
	if len(runes) != 2 || runes[0].(map[string]any)["name"] != "Weapon Potency (+2)" {
		t.Errorf("runes = %v, want +2 in the +1's place, then Flaming", runes)
	}
	if id := runes[0].(map[string]any)["game-id"]; id != "g10" {
		t.Errorf("upgraded rune's game-id = %v, want the new rune's", id)
	}
	if p := sb["price"].(map[string]any); p["value"] != float64(1436) {
		t.Errorf("price = %v, want 1 + 935 + 500 = 1,436 gp", p["value"])
	}
	if sb["level"] != float64(10) {
		t.Errorf("level = %v", sb["level"])
	}
}

func TestEnsureModifierTargets_ItemBonusReplaces(t *testing.T) {
	mods := []any{
		map[string]any{"subtype": "attack", "bonus_type": "item", "bonus_value": float64(1)},
		map[string]any{"subtype": "attack", "bonus_type": "status", "bonus_value": float64(1)},
	}
	item := map[string]any{"stat_block": map[string]any{"offense": map[string]any{"weapon_modes": []any{
		map[string]any{"modifiers": mods}}}}}
	EnsureModifierTargets(item, []template.Effect{{Operation: "add_modifier",
		Target:   "$.offense.weapon_modes[*].modifiers",
		Modifier: map[string]any{"subtype": "attack", "bonus_type": "item", "bonus_value": float64(2)}}})
	got := item["stat_block"].(map[string]any)["offense"].(map[string]any)["weapon_modes"].([]any)[0].(map[string]any)["modifiers"].([]any)
	if len(got) != 1 || got[0].(map[string]any)["bonus_type"] != "status" {
		t.Errorf("modifiers = %v, want only the status bonus left for the engine to add +2 beside", got)
	}
}

// 7r9w: a material grade adds its price (flat + per Bulk × the item's Bulk) by
// default, or replaces the item's with Replace, and raises the level.
func TestApplyMaterial_GradePriceAndLevel(t *testing.T) {
	attrs := json.RawMessage(`{"material_use_host":"weapon","material_grants_traits":["Cold Iron"],
		"material_use_grades":[
			{"grade":"low","name":"Cold Iron Weapon (Low-Grade)","level":2,"price_cp":4000,"cp_per_bulk":400},
			{"grade":"standard","name":"Cold Iron Weapon (Standard-Grade)","level":7,"price_cp":88000,"cp_per_bulk":8800}]}`)
	facts := eligibility.ItemFacts{Host: "weapon"}
	item := func(category string, bulk map[string]any) map[string]any {
		return map[string]any{"stat_block": map[string]any{"level": float64(0), "item_category": category,
			"price": map[string]any{"currency": "gp", "value": float64(1)}, "bulk": bulk}}
	}
	one := map[string]any{"value": float64(1)}
	for _, c := range []struct {
		name      string
		pick      MaterialPick
		category  string
		bulk      map[string]any
		wantGp    float64
		wantLevel float64
	}{
		{"add (default)", MaterialPick{Grade: "low"}, "Weapons", one, 45, 2}, // 1 + 40 + 4
		{"replace", MaterialPick{Grade: "Low", Replace: true}, "Weapons", one, 44, 2},
		{"2 Bulk", MaterialPick{Grade: "standard"}, "Weapons", map[string]any{"value": float64(2)}, 1057, 7}, // 1 + 880 + 2×88
		{"light counts as 1", MaterialPick{Grade: "low"}, "Weapons", map[string]any{"text": "L"}, 45, 2},
		{"armor: carried Bulk", MaterialPick{Grade: "low", Replace: true}, "Armor", map[string]any{"value": float64(2)}, 52, 2}, // 40 + 4×3
		{"no grade: traits only", MaterialPick{}, "Weapons", one, 1, 0},
	} {
		it := item(c.category, c.bulk)
		if err := ApplyMaterial(it, Ref{}, attrs, facts, c.pick); err != nil {
			t.Fatal(err)
		}
		sb := it["stat_block"].(map[string]any)
		if p := sb["price"].(map[string]any)["value"]; p != c.wantGp || sb["level"] != c.wantLevel {
			t.Errorf("%s: price %v level %v, want %v / %v", c.name, p, sb["level"], c.wantGp, c.wantLevel)
		}
	}
	if err := ApplyMaterial(item("Weapons", one), Ref{}, attrs, facts, MaterialPick{Grade: "high"}); !errors.Is(err, ErrIneligible) {
		t.Errorf("an unknown grade must be ErrIneligible, got %v", err)
	}
}

func TestApplySpell_CastRank(t *testing.T) {
	const scroll = `{"spell_holder":"scroll","spell_max_rank":5}`
	for _, tc := range []struct {
		name     string
		castRank int
		typ      string
		want     int // the rank written; 0 means refused
	}{
		{"own rank by default", 0, "spell", 2},
		{"own rank, given", 2, "spell", 2},
		{"heightened", 3, "spell", 3},
		{"the holder's highest", 5, "spell", 5},
		{"above the holder's highest", 6, "spell", 0},
		{"below its own", 1, "spell", 0},
		{"cantrip", 3, "cantrip", 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			slots := map[string]any{"holder": "scroll"}
			err := ApplySpell(map[string]any{"stat_block": map[string]any{"spell_slots": slots}},
				json.RawMessage(scroll), "Mending", 0, 2, tc.castRank, tc.typ)
			spell, _ := slots["spell"].(map[string]any)
			if tc.want == 0 {
				if !errors.Is(err, ErrIneligible) || spell != nil {
					t.Errorf("err = %v, spell = %v; want ErrIneligible and an empty slot", err, spell)
				}
				return
			}
			if err != nil || spell["rank"] != tc.want {
				t.Errorf("err = %v, spell = %v; want rank %d", err, spell, tc.want)
			}
		})
	}
}

func TestParseChoices(t *testing.T) {
	long := strings.Repeat("x", maxChoiceLen+1)
	list := func(n int) string { return `{"k":["a"` + strings.Repeat(`,"a"`, n-1) + `]}` }
	keys := func(n int) string {
		var b strings.Builder
		for i := range n {
			fmt.Fprintf(&b, `,"k%d":"a"`, i)
		}
		return "{" + b.String()[1:] + "}"
	}
	for _, raw := range []string{
		`{"damage_type":"fire"}`,
		`{"creature_trait":["fungus","plant"]}`,
		`{"damage_type":"not in the book"}`,
		`{"k":"` + long[1:] + `"}`, `{"` + long[1:] + `":"a"}`, list(maxChoiceValues), keys(maxChoices),
	} {
		got, err := ParseChoices(raw)
		if err != nil {
			t.Errorf("%s: %v", raw, err)
			continue
		}
		var want map[string]any
		if err := json.Unmarshal([]byte(raw), &want); err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(got, want) {
			t.Errorf("%s = %v", raw, got)
		}
	}
	for _, raw := range []string{"", "{}", "null"} {
		if got, err := ParseChoices(raw); got != nil || err != nil {
			t.Errorf("%q = %v, %v; want no choices", raw, got, err)
		}
	}
	for _, raw := range []string{
		`fire`, `"fire"`, `["fire"]`, `{"k":"a"} x`,
		`{"k":1}`, `{"k":null}`, `{"k":{"a":"b"}}`, `{"k":["a",1]}`, `{"k":[["a"]]}`,
		`{"k":""}`, `{"k":" "}`, `{"":"a"}`, `{"k":[]}`, `{"k":[""]}`,
		`{"k":"` + long + `"}`, `{"` + long + `":"a"}`, list(maxChoiceValues + 1), keys(maxChoices + 1),
	} {
		if got, err := ParseChoices(raw); err == nil {
			t.Errorf("%s = %v, want an error", raw, got)
		}
	}
}

// he5ov: the finished item says which rune and material it has, with their ids.
func TestRecordsNameTheAppliedEntry(t *testing.T) {
	aonid := int64(379)
	full := Ref{Name: "Silver Weapon", AonID: &aonid, GameID: "gid", EntryID: "eid"}
	facts := eligibility.ItemFacts{Host: "weapon"}
	attrs := json.RawMessage(`{"material_use_host":"weapon","material_use_grades":[{"grade":"low"}]}`)
	for _, c := range []struct {
		name  string
		ref   Ref
		grade string
		want  map[string]any
	}{
		{"graded", full, "Low", map[string]any{"name": "Silver", "grade": "low",
			"aonid": aonid, "game-obj": "Equipment", "game-id": "gid", "entry-id": "eid"}},
		{"no grade, no aonid or entry id", Ref{Name: "Elven Chain", GameID: "gid"}, "",
			map[string]any{"name": "Elven Chain", "game-id": "gid"}},
	} {
		// A material already on the item is replaced, not merged into.
		item := map[string]any{"stat_block": map[string]any{"material": map[string]any{"name": "Old", "grade": "high"}}}
		if err := ApplyMaterial(item, c.ref, attrs, facts, MaterialPick{Grade: c.grade}); err != nil {
			t.Fatal(err)
		}
		if got := item["stat_block"].(map[string]any)["material"]; !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s: material = %v, want %v", c.name, got, c.want)
		}
	}

	item := map[string]any{"stat_block": map[string]any{}}
	if err := AppendRune(item, map[string]any{"name": "Flaming", "stat_block": map[string]any{}}, 0, full, nil, Host{}); err != nil {
		t.Fatal(err)
	}
	want := []any{map[string]any{"name": "Flaming", "aonid": aonid, "game-obj": "Equipment", "game-id": "gid", "entry-id": "eid"}}
	if got := item["stat_block"].(map[string]any)["runes"]; !reflect.DeepEqual(got, want) {
		t.Errorf("runes = %v, want %v", got, want)
	}
}

func TestTakeSpellRarity(t *testing.T) {
	for _, c := range []struct {
		name                     string
		doc, holder, spell, want []string
	}{
		{"the spell's", []string{"Wand"}, []string{"Wand"}, []string{"Fire", "Rare"}, []string{"Wand", "Rare"}},
		{"common spell", []string{"Wand"}, []string{"Wand"}, []string{"Fire"}, []string{"Wand"}},
		{"an uncommon wand, rarer spell", []string{"Uncommon", "Wand"}, []string{"Uncommon", "Wand"}, []string{"Rare"}, []string{"Wand", "Rare"}},
		{"an uncommon wand keeps its own", []string{"Uncommon", "Wand"}, []string{"Uncommon", "Wand"}, nil, []string{"Uncommon", "Wand"}},
		{"the last spell's goes", []string{"Wand", "Rare"}, []string{"Wand"}, nil, []string{"Wand"}},
		{"the last spell's is replaced", []string{"Wand", "Rare"}, []string{"Wand"}, []string{"Uncommon"}, []string{"Wand", "Uncommon"}},
	} {
		traits := []any{}
		for _, n := range c.doc {
			traits = append(traits, map[string]any{"name": n})
		}
		doc := map[string]any{"stat_block": map[string]any{"traits": traits}}
		attrs := func(names []string) json.RawMessage { b, _ := json.Marshal(map[string]any{"traits": names}); return b }
		if err := TakeSpellRarity(doc, attrs(c.holder), attrs(c.spell)); err != nil {
			t.Fatal(err)
		}
		got := []string{}
		for _, x := range doc["stat_block"].(map[string]any)["traits"].([]any) {
			got = append(got, traitName(x))
		}
		if !slices.Equal(got, c.want) {
			t.Errorf("%s: %v, want %v", c.name, got, c.want)
		}
	}
}

// Several energy-resistant runes fit one armor, each for its own damage type: without
// choices they can't be told apart, so none is replaced (1n3n5).
func TestReplacedIndex(t *testing.T) {
	fire, cold := map[string]any{"damage_type": "fire"}, map[string]any{"damage_type": "cold"}
	rec := func(name, form string, choices any) map[string]any {
		return map[string]any{"name": name, "form": form, "slot": form, "choices": choices}
	}
	slot := func(s string) map[string]any { return map[string]any{"form": "fundamental", "slot": s} }
	for _, tc := range []struct {
		old, rec map[string]any
		want     int
	}{
		{rec("Kols's Oath", "property", nil), rec("Greater Kols's Oath", "property", nil), 0},
		{rec("Energy-Resistant", "property", nil), rec("Energy-Resistant (Greater)", "property", nil), -1},
		{rec("Energy-Resistant", "property", fire), rec("Energy-Resistant (Greater)", "property", fire), 0},
		{rec("Energy-Resistant", "property", fire), rec("Energy-Resistant", "property", cold), -1},
		{rec("Flaming", "property", nil), rec("Frost", "property", nil), -1},
		{rec("Striking", "fundamental", nil), rec("Striking", "property", nil), -1},
		{slot("potency"), slot("striking"), -1},
		{slot("potency"), slot("potency"), 0},
	} {
		if got := replacedIndex([]any{tc.old}, tc.rec); got != tc.want {
			t.Errorf("%v then %v: %d, want %d", tc.old, tc.rec, got, tc.want)
		}
	}
}

// A lower grade takes the level its higher one gave the item back, unless something
// else holds it up (1n3n5).
func TestAppendRune_ALowerGradeLowersTheLevel(t *testing.T) {
	rune := func(name string) map[string]any {
		return map[string]any{"name": name, "stat_block": map[string]any{"rune": map[string]any{"form": "property"}, "variants": []any{
			map[string]any{"level": 8.0, "name": name, "price": map[string]any{"currency": "gp", "value": 500.0}},
			map[string]any{"level": 15.0, "name": name + " (Greater)", "price": map[string]any{"currency": "gp", "value": 6500.0}},
			map[string]any{"level": 3.0, "name": name + " (Unpriced)"},
		}}}
	}
	for name, tc := range map[string]struct {
		base, start, then int
		add               map[string]any
		level, gp         float64
	}{
		"to the rune's":        {0, 0, 8, nil, 8, 500},
		"to the item's":        {10, 10, 8, nil, 10, 500},
		"another rune's":       {0, 0, 8, map[string]any{"runes": []any{map[string]any{"name": "Frost", "form": "property", "level": 9.0}}}, 9, 500},
		"a material may be it": {0, 0, 8, map[string]any{"material": map[string]any{"name": "Adamantine"}}, 15, 500},
		"something else is it": {0, 17, 8, nil, 17, 500},
		"to one without price": {0, 0, 3, nil, 3, 0},
	} {
		sb := map[string]any{"level": float64(tc.start)}
		maps.Copy(sb, tc.add)
		item := map[string]any{"stat_block": sb}
		for _, grade := range []int{15, tc.then} {
			if err := AppendRune(item, rune("Flaming"), grade, Ref{}, nil, Host{Level: tc.base}); err != nil {
				t.Fatal(err)
			}
		}
		if gp := sb["price"].(map[string]any)["value"]; sb["level"] != tc.level || gp != tc.gp {
			t.Errorf("%s: level %v, %v gp, want %v, %v gp", name, sb["level"], gp, tc.level, tc.gp)
		}
	}
}

func TestRuneVariantEffects_AddItemWithoutAnItem(t *testing.T) {
	doc := map[string]any{"stat_block": map[string]any{"effects": []any{map[string]any{"operation": "add_item", "item": "1d6 fire"}}}}
	if _, _, err := RuneVariantEffects(doc, 0); err == nil {
		t.Error("want an error, not a null in the item's damage")
	}
}
