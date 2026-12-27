package template

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
)

// applyEffects applies effects (JSON) to a stat block (JSON) as one change and returns the stat block.
func applyEffects(t *testing.T, statBlock, effects string) (map[string]any, error) {
	t.Helper()
	var creature map[string]any
	var tmpl TemplateJSON
	for s, v := range map[string]any{
		`{"stat_block":` + statBlock + `}`:                                 &creature,
		`{"monster_template":{"changes":[{"effects":[` + effects + `]}]}}`: &tmpl,
	} {
		if err := json.Unmarshal([]byte(s), v); err != nil {
			t.Fatal(err)
		}
	}
	got, err := Apply(creature, tmpl)
	if err != nil {
		return nil, err
	}
	return got.Creature["stat_block"].(map[string]any), nil
}

// fill writes a printed DC where the save has none (mot5).
func TestFill(t *testing.T) {
	const at = `{"operation":"fill","target":"$.x[*].save.dc","value":20`
	for _, tc := range []struct{ name, x, effects, want string }{
		{"absent", `[{"save":{}}]`, at + `}`, `[{"save":{"dc":20}}]`},
		{"null", `[{"save":{"dc":null}}]`, at + `}`, `[{"save":{"dc":20}}]`},
		{"never overwrites, 0 included", `[{"save":{"dc":15}},{"save":{"dc":0}}]`, at + `}`, `[{"save":{"dc":15}},{"save":{"dc":0}}]`},
		{"creates no parent", `[{"name":"a"},{"save":null}]`, at + `}`, `[{"name":"a"},{"save":null}]`},
		{"a flat check has a fixed DC", `[{"save":{"save_type":"Flat Check"}}]`, at + `}`, `[{"save":{"save_type":"Flat Check"}}]`},
		{"a condition per element", `[{"n":1,"save":{}},{"n":2,"save":{}}]`, at + `,"conditional":"$.x[*].n == 2"}`,
			`[{"n":1,"save":{}},{"n":2,"save":{"dc":20}}]`},
		{"of two that apply, the first fills it", `[{"save":{}}]`, at + `,"conditional":"$.level >= 1"},{"operation":"fill","target":"$.x[*].save.dc","value":30}`, `[{"save":{"dc":20}}]`},
		{"a filtered target", `[{"name":"a","save":{}},{"name":"b","save":{}}]`, `{"operation":"fill","target":"$.x[?(@.name=='a')].save.dc","value":20}`,
			`[{"name":"a","save":{"dc":20}},{"name":"b","save":{}}]`},
		{"'has no DC' as a condition, same filter", `[{"name":"a","save":{}},{"name":"b","save":{"dc":9}}]`,
			`{"operation":"fill","target":"$.x[?(@.name=='a')].save.dc","value":20,"conditional":"$.x[?(@.name=='a')].save.dc == null"}`,
			`[{"name":"a","save":{"dc":20}},{"name":"b","save":{"dc":9}}]`},
		{"two of one name, both empty", `[{"name":"a","save":{}},{"name":"a","save":{}}]`, `{"operation":"fill","target":"$.x[?(@.name=='a')].save.dc","value":20}`,
			`[{"name":"a","save":{"dc":20}},{"name":"a","save":{"dc":20}}]`},
		{"two of one name, one with a DC", `[{"name":"a","save":{"dc":9}},{"name":"a","save":{}}]`, `{"operation":"fill","target":"$.x[?(@.name=='a')].save.dc","value":20}`,
			`[{"name":"a","save":{"dc":9}},{"name":"a","save":{"dc":20}}]`},
		{"one with nothing to read leaves it to the next", `[{"save":{}}]`, `{"operation":"fill","target":"$.x[*].save.dc","value_from":"$.none"},` + at + `}`, `[{"save":{"dc":20}}]`},
		{"no such creature data", `[]`, at + `}`, `[]`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := applyEffects(t, `{"level":3,"x":`+tc.x+`}`, tc.effects)
			if err != nil {
				t.Fatal(err)
			}
			var want any
			if err := json.Unmarshal([]byte(tc.want), &want); err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(got["x"], want) {
				j, _ := json.Marshal(got["x"])
				t.Errorf("got  %s\nwant %s", j, tc.want)
			}
		})
	}
}

// The printed DC rules: a level's DC, plus or minus N (mot5).
func TestDCForLevel(t *testing.T) {
	for _, tc := range []struct {
		level, rule string
		want        float64
	}{
		{"-1", `"value_from":"$.creature_type.level | dc_for_level"`, 14},
		{"0", `"value_from":"$.creature_type.level | dc_for_level"`, 14},
		{"5", `"value_from":"$.creature_type.level | dc_for_level"`, 20},
		{"25", `"value_from":"$.creature_type.level | dc_for_level"`, 50},
		{"26", `"value_from":"$.creature_type.level | dc_for_level"`, 50},
		{"5", `"value_from":"$.creature_type.level | dc_for_level + 2"`, 22},
		{"5", `"value_from":"$.creature_type.level | dc_for_level - 2"`, 18},
		{"5", `"value_from":"$.creature_type.level | dc_for_level - 9","minimum":15`, 15},
		{"5", `"value_from":"$.creature_type.level | moderate_spell_dc_for_level"`, 19},
		{"-1", `"value_from":"$.creature_type.level | moderate_spell_dc_for_level"`, 13},
		{"25", `"value_from":"$.creature_type.level | moderate_spell_dc_for_level"`, 45},
	} {
		got, err := applyEffects(t, `{"creature_type":{"level":`+tc.level+`},"save":{}}`, `{"operation":"fill","target":"$.save.dc",`+tc.rule+`}`)
		if err != nil {
			t.Errorf("level %s, %s: %v", tc.level, tc.rule, err)
		} else if dc := gmap(got, "save", "dc"); dc != tc.want {
			t.Errorf("level %s, %s: got %v, want %v", tc.level, tc.rule, dc, tc.want)
		}
	}
}

// The level is read when the effect runs, so a template that changes it first is counted.
func TestDCForLevelAfterLevelChange(t *testing.T) {
	got, err := applyEffects(t, `{"creature_type":{"level":4},"save":{}}`,
		`{"operation":"adjustment","target":"$.creature_type.level","value":1},{"operation":"fill","target":"$.save.dc","value_from":"$.creature_type.level | dc_for_level"}`)
	if err != nil || gmap(got, "save", "dc") != float64(20) {
		t.Errorf("err = %v, got %v, want level 5's 20", err, gmap(got, "save", "dc"))
	}
}

func TestDCRuleErrors(t *testing.T) {
	for rule, want := range map[string]string{
		`"value_from":"$.creature_type.level | dc_for_level / 2 + 1"`: "invalid offset",
		`"value_from":"$.creature_type.level | dc_for_level + 1 / 2"`: "invalid offset",
		`"value_from":"$.creature_type.level | dc_for_level + x"`:     "invalid offset",
		`"value_from":"$.creature_type.level | easy_dc_for_level"`:    "unknown value_from operator",
		`"name":"dc"`: "fill needs a value",
	} {
		_, err := applyEffects(t, `{"creature_type":{"level":5},"save":{}}`, `{"operation":"fill","target":"$.save.dc",`+rule+`}`)
		if err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: err = %v, want %q", rule, err, want)
		}
	}
	if _, err := applyEffects(t, `{"x":[{}]}`, `{"operation":"fill","target":"$.x[*]","value":1}`); err == nil {
		t.Error("a target that ends in an element was accepted")
	}
}

// base_has_no_dc is answered once, on the creature as it came: a DC the template adds doesn't count (mot5).
func TestBaseHasNoDC(t *testing.T) {
	const fill = `{"operation":"fill","target":"$.defense.automatic_abilities[*].saving_throw[*].dc","value":20,"conditional":"base_has_no_dc"}`
	const added = `{"operation":"add_item","target":"$.defense.automatic_abilities","item":{"name":"new","saving_throw":[{"dc":30}]}},
		{"operation":"add_item","target":"$.defense.automatic_abilities","item":{"name":"newer","saving_throw":[{"save_type":"Will"}]}},`
	for _, tc := range []struct {
		name, statBlock, effects string
		filled                   bool
	}{
		{"no DCs, and the template adds one", `{"defense":{"automatic_abilities":[]}}`, added + fill, true},
		{"only a flat check", `{"defense":{"automatic_abilities":[{"name":"old","saving_throw":[{"save_type":"Flat Check","dc":5}]}]}}`, added + fill, true},
		{"only knowledge DCs", `{"creature_type":{"knowledge":[{"dc":15}]},"defense":{"automatic_abilities":[]}}`, added + fill, true},
		{"only a family's DC", `{"creature_type":{"family":{"abilities":[{"saving_throw":[{"dc":15}]}]}},"defense":{"automatic_abilities":[]}}`, added + fill, true},
		{"a spell DC", `{"defense":{"automatic_abilities":[]},"offense":{"offensive_actions":[{"spells":{"saving_throw":{"dc":17}}}]}}`, added + fill, false},
		{"an action's DC", `{"defense":{"automatic_abilities":[]},"offense":{"offensive_actions":[{"ability":{"saving_throw":[{"dc":17}]}}]}}`, added + fill, false},
		{"a reaction's DC", `{"defense":{"automatic_abilities":[],"reactive_abilities":[{"saving_throw":[{"dc":17}]}]}}`, added + fill, false},
		{"an interaction ability's DC", `{"defense":{"automatic_abilities":[]},"interaction_abilities":[{"saving_throw":[{"dc":17}]}]}`, added + fill, false},
		{"an automatic ability's DC", `{"defense":{"automatic_abilities":[{"name":"old","saving_throw":[{"dc":17}]}]}}`, added + fill, false},
		{"with a true term", `{"level":3,"defense":{"automatic_abilities":[]}}`, added + strings.Replace(fill, "base_has_no_dc", "$.level >= 3 && base_has_no_dc", 1), true},
		{"with a false term", `{"level":3,"defense":{"automatic_abilities":[]}}`, added + strings.Replace(fill, "base_has_no_dc", "base_has_no_dc && $.level >= 4", 1), false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := applyEffects(t, tc.statBlock, tc.effects)
			if err != nil {
				t.Fatal(err)
			}
			list := gmap(got, "defense", "automatic_abilities").([]any)
			save := gmap(list[len(list)-1], "saving_throw").([]any)[0].(map[string]any)
			if _, filled := save["dc"]; filled != tc.filled {
				t.Errorf("filled = %v, want %v", filled, tc.filled)
			}
		})
	}
}

// A selection's options see the same answer, and the client is shown the condition as it was written.
func TestBaseHasNoDCInASelection(t *testing.T) {
	const sel = `{"operation":"select","target":"$.x","conditional":"base_has_no_dc","selection":{"options":[{"default":true,"effects":[` +
		`{"operation":"fill","target":"$.save.dc","value":20,"conditional":"base_has_no_dc"}]}]}}`
	var creature map[string]any
	var tmpl TemplateJSON
	for s, v := range map[string]any{
		`{"stat_block":{"save":{},"interaction_abilities":[]}}`: &creature,
		`{"monster_template":{"changes":[{"effects":[{"operation":"add_item","target":"$.interaction_abilities","item":{"name":"new","saving_throw":[{"dc":30}]}}]},{"effects":[` + sel + `]}]}}`: &tmpl,
	} {
		if err := json.Unmarshal([]byte(s), v); err != nil {
			t.Fatal(err)
		}
	}
	got, err := Apply(creature, tmpl)
	if err != nil {
		t.Fatal(err)
	}
	if dc := gmap(got.Creature, "stat_block", "save", "dc"); dc != float64(20) {
		t.Errorf("dc = %v, want 20", dc)
	}
	if len(got.PatchDoc.Selections) != 1 || strings.Count(string(mustJSON(t, got.PatchDoc.Selections)), `"base_has_no_dc"`) != 2 {
		t.Errorf("selections shown = %s", mustJSON(t, got.PatchDoc.Selections))
	}
}

func mustJSON(t *testing.T, v any) []byte {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return b
}
