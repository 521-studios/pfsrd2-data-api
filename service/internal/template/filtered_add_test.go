package template

import (
	"encoding/json"
	"fmt"
	"testing"
)

// add_item on a filtered target makes the missing list on every element the filter matches, as [*] does,
// whether or not another match already has one (761r).
func TestAddItemOnFilteredTarget(t *testing.T) {
	const notRituals = `$.offense.offensive_actions[?(@.spells.spell_type != 'Rituals')].spells.notes`
	for _, tc := range []struct{ name, actions, want string }{
		{"one match has the list", `{"spells":{"spell_type":"Innate"}},{"spells":{"spell_type":"Prepared","notes":["old"]}}`,
			`{"spells":{"spell_type":"Innate","notes":["new"]}},{"spells":{"spell_type":"Prepared","notes":["old","new"]}}`},
		{"no match has it", `{"spells":{"spell_type":"Innate"}},{"spells":{"spell_type":"Prepared"}}`,
			`{"spells":{"spell_type":"Innate","notes":["new"]}},{"spells":{"spell_type":"Prepared","notes":["new"]}}`},
		{"what the filter leaves out stays as it is", `{"spells":{"spell_type":"Rituals"}},{"spells":{"spell_type":"Innate","notes":["old"]}}`,
			`{"spells":{"spell_type":"Rituals"}},{"spells":{"spell_type":"Innate","notes":["old","new"]}}`},
		{"a match without the parent stays as it is", `{"name":"Strike"},{"spells":{"spell_type":"Innate","notes":["old"]}}`,
			`{"name":"Strike"},{"spells":{"spell_type":"Innate","notes":["old","new"]}}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var creature, want map[string]any
			var tmpl TemplateJSON
			for _, x := range []struct {
				s string
				v any
			}{
				{`{"stat_block":{"offense":{"offensive_actions":[` + tc.actions + `]}}}`, &creature},
				{`{"stat_block":{"offense":{"offensive_actions":[` + tc.want + `]}}}`, &want},
				{`{"monster_template":{"changes":[{"effects":[{"operation":"add_item","target":"` + notRituals + `","item":"new"}]}]}}`, &tmpl},
			} {
				if err := json.Unmarshal([]byte(x.s), x.v); err != nil {
					t.Fatal(err)
				}
			}
			got, err := Apply(creature, tmpl)
			if err != nil {
				t.Fatal(err)
			}
			if g, w := fmt.Sprint(got.Creature), fmt.Sprint(want); g != w {
				t.Errorf("got  %s\nwant %s", g, w)
			}
		})
	}
}
