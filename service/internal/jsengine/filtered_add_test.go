package jsengine

import (
	"encoding/json"
	"testing"
)

// Both engines make add_item's missing list on every element a filter matches (761r).
func TestAddItemOnFilteredTargetParity(t *testing.T) {
	const tmpl = `{"monster_template":{"changes":[{"effects":[{"operation":"add_item","item":"new",
		"target":"$.offense.offensive_actions[?(@.spells.spell_type != 'Rituals')].spells.notes"}]}]}}`
	for name, actions := range map[string]string{
		"one match has the list":     `{"spells":{"spell_type":"Innate"}},{"spells":{"spell_type":"Prepared","notes":["old"]}}`,
		"no match has it":            `{"spells":{"spell_type":"Innate"}},{"spells":{"spell_type":"Prepared"}}`,
		"one is left out":            `{"spells":{"spell_type":"Rituals"}},{"spells":{"spell_type":"Innate","notes":["old"]}}`,
		"a match without the parent": `{"name":"Strike"},{"spells":{"spell_type":"Innate","notes":["old"]}}`,
	} {
		t.Run(name, func(t *testing.T) {
			_, patches, err := applyBoth(t, `{"stat_block":{"offense":{"offensive_actions":[`+actions+`]}}}`, tmpl)
			if err != nil || patches != 1 {
				t.Errorf("err = %v, %d patches", err, patches)
			}
		})
	}
}

// The rules for a filtered target that 761r left as they were.
func TestFilteredTargetRulesThatStay(t *testing.T) {
	const arcane = `"offense":{"offensive_actions":[{"spells":{"spell_tradition":"Arcane"}}]},`
	const skill = `{"name":"Arcana","subtype":"skill","type":"stat_block_section","value":9}`
	for _, tc := range []struct{ name, op, target, x, want string }{
		{"a filter at the end names elements", "add_item", "$.x[?(@.name == 'a')]", `[{"name":"a"},{"name":"b"}]`, `[["new"],{"name":"b"}]`},
		{"and under an earlier filter (2g2h)", "add_item", "$.x[?(@.k == 1)].l[?(@ == 'a')]", `[{"k":1,"l":["a","b"]},{"k":2,"l":["c"]}]`,
			`[{"k":1,"l":[["new"],"b"]},{"k":2,"l":["c"]}]`},
		{"where one match has an object", "add_item", "$.x[?(@.k == 1)].l[?(@ == 'a')]", `[{"k":1,"l":["a","b"]},{"k":1,"l":{"z":1}}]`,
			`[{"k":1,"l":[["new"],"b"]},{"k":1,"l":{"z":1}}]`},
		{"where nothing matches", "add_item", "$.x[?(@.k == 2)].l[?(@ == 'zzz')]", `[{"k":2,"l":["c"]}]`, `[{"k":2,"l":["c"]}]`},
		{"an index at the end names an element", "add_item", "$.x[?(@.k == 1)].l[0]", `[{"k":1,"l":["a","b"]},{"k":2,"l":["c"]}]`,
			`[{"k":1,"l":[["new"],"b"]},{"k":2,"l":["c"]}]`},
		{"an index past the end", "add_item", "$.x[?(@.k == 1)].l[2]", `[{"k":1,"l":["a","b"]}]`, `[{"k":1,"l":["a","b"]}]`},
		{"an index on the way", "add_item", "$.x[1].l", `[{"l":["a"]},{"l":["c"]}]`, `[{"l":["a"]},{"l":["c","new"]}]`},
		{"set_tradition_skill, no list", "set_tradition_skill", "$.x[?(@.name != 'b')].skills", `[{"name":"a"},{"name":"b"}]`,
			`[{"name":"a","skills":[` + skill + `]},{"name":"b"}]`},
		{"set_tradition_skill, one has a list", "set_tradition_skill", "$.x[?(@.name != 'b')].skills", `[{"name":"a"},{"name":"c","skills":[]}]`,
			`[{"name":"a"},{"name":"c","skills":[` + skill + `]}]`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, _, err := applyBoth(t, `{"stat_block":{`+arcane+`"x":`+tc.x+`}}`,
				`{"monster_template":{"changes":[{"effects":[{"operation":"`+tc.op+`","target":"`+tc.target+`","item":"new","value":9}]}]}}`)
			if err != nil {
				t.Fatal(err)
			}
			x, err := json.Marshal(got["stat_block"].(map[string]any)["x"])
			if err != nil || string(x) != tc.want {
				t.Errorf("err = %v\ngot  %s\nwant %s", err, x, tc.want)
			}
		})
	}
}
