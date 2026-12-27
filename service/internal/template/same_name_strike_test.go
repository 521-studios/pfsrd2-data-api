package template

import (
	"encoding/json"
	"reflect"
	"testing"
)

// A Strike is already there only when its name and its weapon both match: every one is named Melee or Ranged (ph0y).
func TestAddSameNamedStrike(t *testing.T) {
	const (
		jaws    = `{"name":"Melee","attack":{"name":"Melee","weapon":"jaws"}}`
		stinger = `{"name":"Melee","attack":{"name":"Melee","weapon":"stinger"}}`
		spike   = `{"name":"Ranged","attack":{"name":"Ranged","weapon":"stinger"}}`
		ability = `{"name":"Melee","ability":{"name":"Melee"}}`
	)
	for _, tc := range []struct{ name, have, add, want string }{
		{"another weapon", jaws, stinger, jaws + "," + stinger},
		{"the same weapon", jaws + "," + stinger, stinger, jaws + "," + stinger},
		{"the same weapon in other case", jaws, `{"name":"melee","attack":{"weapon":"Jaws"}}`, jaws},
		{"the same weapon at range", spike, stinger, spike + "," + stinger},
		{"an ability with the name", ability, stinger, ability + "," + stinger},
		{"an ability is still matched by name", jaws, ability, jaws},
		{"nothing there yet", "", stinger, stinger},
	} {
		for op, change := range map[string]string{
			"add_item":  `{"effects":[{"operation":"add_item","target":"$.offense.offensive_actions","item":` + tc.add + `}]}`,
			"add_items": `{"abilities":[` + tc.add + `],"effects":[{"operation":"add_items","source":"$.changes[*].abilities[*]","target":"$.offense.offensive_actions"}]}`,
		} {
			t.Run(op+" "+tc.name, func(t *testing.T) {
				var creature map[string]any
				var want []any
				var tmpl TemplateJSON
				for s, v := range map[string]any{
					`{"stat_block":{"offense":{"offensive_actions":[` + tc.have + `]}}}`: &creature,
					`[` + tc.want + `]`: &want,
					`{"monster_template":{"changes":[` + change + `]}}`: &tmpl,
				} {
					if err := json.Unmarshal([]byte(s), v); err != nil {
						t.Fatal(err)
					}
				}
				got, err := Apply(creature, tmpl)
				if err != nil {
					t.Fatal(err)
				}
				if x := gmap(got.Creature, "stat_block", "offense", "offensive_actions"); !reflect.DeepEqual(x, any(want)) {
					j, _ := json.Marshal(x)
					t.Errorf("got  %s\nwant [%s]", j, tc.want)
				}
			})
		}
	}
}
