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
		{"the first match wins", `[{"save":{}}]`, at + `,"conditional":"$.level >= 1"},{"operation":"fill","target":"$.x[*].save.dc","value":30}`, `[{"save":{"dc":20}}]`},
		{"a filtered target", `[{"name":"a","save":{}},{"name":"b","save":{}}]`, `{"operation":"fill","target":"$.x[?(@.name=='a')].save.dc","value":20}`,
			`[{"name":"a","save":{"dc":20}},{"name":"b","save":{}}]`},
		{"'has no DC' as a condition, same filter", `[{"name":"a","save":{}},{"name":"b","save":{"dc":9}}]`,
			`{"operation":"fill","target":"$.x[?(@.name=='a')].save.dc","value":20,"conditional":"$.x[?(@.name=='a')].save.dc == null"}`,
			`[{"name":"a","save":{"dc":20}},{"name":"b","save":{"dc":9}}]`},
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

// The printed DC rules: a level's DC, plus or minus N, or at another level (mot5).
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
		{"5", `"value_from":"$.creature_type.level | dc_for_level","level_offset":-1`, 19},
		{"0", `"value_from":"$.creature_type.level | dc_for_level","level_offset":-1`, 14},
		{"26", `"value_from":"$.creature_type.level | dc_for_level","level_offset":-1`, 50},
		{"5", `"value_from":"$.creature_type.level | dc_for_level + 2","level_offset":-1`, 21},
		{"5", `"value_from":"$.creature_type.level | dc_for_level - 9","minimum":15`, 15},
		{"5", `"value_from":"$.creature_type.level | moderate_spell_dc_for_level"`, 19},
		{"-1", `"value_from":"$.creature_type.level | moderate_spell_dc_for_level"`, 13},
		{"25", `"value_from":"$.creature_type.level | moderate_spell_dc_for_level"`, 45},
		{"5", `"value_from":"$.creature_type.level | high_spell_dc_for_level","level_offset":1`, 24},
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
		`"value_from":"$.creature_type.level | dc_for_level / 2 + 1"`:            "invalid offset",
		`"value_from":"$.creature_type.level | dc_for_level + 1 / 2"`:            "invalid offset",
		`"value_from":"$.creature_type.level | dc_for_level + x"`:                "invalid offset",
		`"value_from":"$.creature_type.level | easy_dc_for_level"`:               "unknown value_from operator",
		`"value_from":"$.creature_type.level | dc_for_level","level_offset":0.5`: "whole number",
		`"value_from":"$.creature_type.level | max","level_offset":1`:            "level_offset needs",
		`"value_from":"$.creature_type.level","level_offset":1`:                  "level_offset needs",
		`"value":20,"level_offset":1`:                                            "level_offset needs",
		`"name":"dc"`:                                                            "fill needs a value",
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
