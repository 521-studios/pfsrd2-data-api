package jsengine

import (
	"encoding/json"
	"strings"
	"testing"
)

// The DC-by-level rules, fill and base_has_no_dc come out the same in both engines (mot5). applyBoth compares the
// whole result; want is the value left at x, "" for an error.
func TestFillParity(t *testing.T) {
	const (
		save   = `{"save_type":"Will"}`
		flat   = `{"save_type":"Flat Check"}`
		target = `"target":"$.x[?(@.name=='a')].saving_throw[*].dc"`
	)
	put := func(from, extra string) string {
		return `{"operation":"replace","target":"$.x","value_from":"$.creature_type.level | ` + from + `"` + extra + `}`
	}
	fill := func(target, rest string) string {
		return `{"operation":"fill","target":"` + target + `",` + rest + `}`
	}
	for _, tc := range []struct{ name, level, x, effects, want string }{
		{"moderate spell DC", "5", `0`, put("moderate_spell_dc_for_level", ""), `19`},
		{"moderate spell DC below the table", "-3", `0`, put("moderate_spell_dc_for_level", ""), `13`},
		{"moderate spell DC past the table", "30", `0`, put("moderate_spell_dc_for_level", ""), `45`},
		{"DC by level", "5", `0`, put("dc_for_level", ""), `20`},
		{"DC by level at -1", "-1", `0`, put("dc_for_level", ""), `13`},
		{"DC by level at 0", "0", `0`, put("dc_for_level", ""), `14`},
		{"DC by level below the table", "-3", `0`, put("dc_for_level", ""), `13`},
		{"DC by level past the table", "30", `0`, put("dc_for_level", ""), `50`},
		{"minus", "5", `0`, put("dc_for_level - 1", ""), `19`},
		{"plus", "5", `0`, put("dc_for_level + 2", ""), `22`},
		{"minus, then the minimum", "5", `0`, put("dc_for_level - 1", `,"minimum":25`), `25`},
		{"max plus", "5", `0`, put("max + 10", ""), `15`},
		{"not a number", "5", `0`, put("max + x", ""), ``},
		{"two signs", "5", `0`, put("max - -1", ""), ``},
		{"plus and divide", "5", `0`, put("max + 2 / 3", ""), ``},
		{"times", "5", `0`, put("max * 2", ""), `10`},
		{"times a fraction", "305", `0`, put("max * 0.1", ""), `30`},
		{"times a fraction, at least 1", "5", `0`, put("max * 0.1", ""), `1`},
		{"times a fraction that a float puts just under", "100", `0`, put("max * 0.29", ""), `29`},
		{"times a fraction, then the minimum", "45", `0`, put("max * 0.1", `,"minimum":6`), `6`},
		{"times no number", "5", `0`, put("max * x", ""), ``},
		{"times zero", "5", `0`, put("max * 0", ""), ``},
		{"times and plus", "5", `0`, put("max * 0.1 + 2", ""), ``},
		{"nothing to read, times", "5", `0`, `{"operation":"replace","target":"$.x","value_from":"$.none | max * 0.1"}`, `0`},
		{"nothing to read", "5", `0`, `{"operation":"replace","target":"$.x","value_from":"$.none | max + 2"}`, `0`},
		{"after a level change", "5", `0`, `{"operation":"adjustment","target":"$.creature_type.level","value":1},` + put("dc_for_level", ""), `22`},

		{"fill an absent key", "5", `{}`, fill("$.x.dc", `"value":7`), `{"dc":7}`},
		{"fill a null", "5", `{"dc":null}`, fill("$.x.dc", `"value":7`), `{"dc":7}`},
		{"keep a zero", "5", `{"dc":0}`, fill("$.x.dc", `"value":7`), `{"dc":0}`},
		{"no parent", "5", `{}`, fill("$.x.none.dc", `"value":7`), `{}`},
		{"a parent that is a number", "5", `3`, fill("$.x.dc", `"value":7`), `3`},
		{"a top-level key", "5", `null`, fill("$.x", `"value":{"a":1}`), `{"a":1}`},
		{"a target with no key", "5", `[1]`, fill("$.x[*]", `"value":7`), ``},
		{"no value", "5", `{}`, `{"operation":"fill","target":"$.x.dc"}`, ``},
		{"every save but a flat check", "5", `[{"name":"a","saving_throw":[` + save + `,` + flat + `,{"dc":25}]}]`,
			`{"operation":"fill",` + target + `,"value_from":"$.creature_type.level | moderate_spell_dc_for_level"}`,
			`[{"name":"a","saving_throw":[{"dc":19,"save_type":"Will"},` + flat + `,{"dc":25}]}]`},
		{"two of one name", "5", `[{"name":"a","saving_throw":[{}]},{"name":"a","saving_throw":[{}]},{"name":"b","saving_throw":[{}]}]`,
			`{"operation":"fill",` + target + `,"value":19}`,
			`[{"name":"a","saving_throw":[{"dc":19}]},{"name":"a","saving_throw":[{"dc":19}]},{"name":"b","saving_throw":[{}]}]`},
		{"two of one name, one with a DC", "5", `[{"name":"a","saving_throw":[{"dc":30}]},{"name":"a","saving_throw":[{}]}]`,
			`{"operation":"fill",` + target + `,"value":19}`,
			`[{"name":"a","saving_throw":[{"dc":30}]},{"name":"a","saving_throw":[{"dc":19}]}]`},
		{"a wildcard", "5", `[{},{"dc":12}]`, fill("$.x[*].dc", `"value":9`), `[{"dc":9},{"dc":12}]`},
		{"three on one key", "5", `{}`, fill("$.x.dc", `"value_from":"$.none"`) + `,` + fill("$.x.dc", `"value_from":"$.creature_type.level | dc_for_level"`) + `,` +
			fill("$.x.dc", `"value":1`), `{"dc":20}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, _, err := applyBoth(t, `{"stat_block":{"creature_type":{"level":`+tc.level+`},"x":`+tc.x+`}}`, `{"monster_template":{"changes":[{"effects":[`+tc.effects+`]}]}}`)
			if (err != nil) != (tc.want == "") {
				t.Fatalf("err = %v", err)
			}
			if err != nil {
				return
			}
			b, err := json.Marshal(got["stat_block"].(map[string]any)["x"])
			if err != nil {
				t.Fatal(err)
			}
			if string(b) != tc.want {
				t.Errorf("x = %s, want %s", b, tc.want)
			}
		})
	}
}

func TestBaseHasNoDCParity(t *testing.T) {
	const save = `[{"saving_throw":[{"dc":17}]}]`
	for _, tc := range []struct {
		name, statBlock, cond string
		filled                bool
	}{
		{"no DCs", ``, "base_has_no_dc", true},
		{"only a flat check", `,"defense":{"automatic_abilities":[{"saving_throw":[{"save_type":"Flat Check","dc":5}]}]}`, "base_has_no_dc", true},
		{"only knowledge and family DCs", `,"creature_type":{"knowledge":[{"dc":15}],"family":{"dc":18,"abilities":` + save + `}}`, "base_has_no_dc", true},
		{"a spell DC", `,"offense":{"offensive_actions":[{"spells":{"saving_throw":{"dc":17}}}]}`, "base_has_no_dc", false},
		{"an action's DC", `,"offense":{"offensive_actions":[{"ability":{"saving_throw":[{"dc":17}]}}]}`, "base_has_no_dc", false},
		{"an automatic ability's DC", `,"defense":{"automatic_abilities":` + save + `}`, "base_has_no_dc", false},
		{"a reaction's DC", `,"defense":{"reactive_abilities":` + save + `}`, "base_has_no_dc", false},
		{"an interaction ability's DC", `,"interaction_abilities":` + save, "base_has_no_dc", false},
		{"with a true term", `,"level":3`, "$.level == 3 && base_has_no_dc", true},
		{"with a false term", `,"level":3`, "base_has_no_dc && $.level == 4", false},
		{"not a whole term", ``, "base_has_no_dc==1", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cond := `"conditional":"` + tc.cond + `"`
			fills := `{"operation":"fill","target":"$.new[?(@.name=='a')].dc","value":20,` + cond + `},{"operation":"fill","target":"$.new[?(@.name=='b')].dc","value":20,` + cond + `}`
			grant := `{"operation":"add_item","target":"$.interaction_abilities","item":{"name":"new","saving_throw":[{"dc":30}]}}`
			// A picker whose option removes something that isn't there, if the base has no DC.
			pick := `{"operation":"select","target":"$.new","conditional":"base_has_no_dc","selection":{"options":[{"name":"o","effects":[` +
				`{"operation":"remove_item","target":"$.new","name":"gone",` + cond + `}]}]}}`
			res, err := applyBothWith(t, `{"stat_block":{"new":[{"name":"a"},{"name":"b"}]`+tc.statBlock+`}}`,
				`{"monster_template":{"changes":[{"effects":[`+grant+`]},{"effects":[`+fills+`]},{"effects":[`+pick+`]}]}}`, `null`)
			if err != nil {
				t.Fatal(err)
			}
			b, err := json.Marshal(res.Creature["stat_block"].(map[string]any)["new"])
			if err != nil {
				t.Fatal(err)
			}
			if n := strings.Count(string(b), `"dc":20`); (n == 2) != tc.filled || n == 1 {
				t.Errorf("filled %d of 2 in %s", n, b)
			}
			sel, err := json.Marshal(res.PatchDoc.Selections)
			if err != nil {
				t.Fatal(err)
			}
			if tc.filled != strings.Contains(string(sel), `"missing":["gone"]`) {
				t.Errorf("the removal should be marked missing only when its condition holds: %s", sel)
			}
		})
	}
}
