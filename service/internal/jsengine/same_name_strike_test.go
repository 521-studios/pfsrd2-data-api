package jsengine

import "testing"

// Both engines add a Strike unless one with its name and weapon is there (ph0y).
func TestAddSameNamedStrikeParity(t *testing.T) {
	const (
		jaws    = `{"name":"Melee","attack":{"name":"Melee","weapon":"jaws"}}`
		stinger = `{"name":"Melee","attack":{"name":"Melee","weapon":"stinger"}}`
		ability = `{"name":"Melee","ability":{"name":"Melee"}}`
	)
	for name, tc := range map[string]struct {
		have, add string
		want      int
	}{
		"another weapon":                      {jaws, stinger, 2},
		"the same weapon":                     {jaws, jaws, 1},
		"the same weapon in other case":       {jaws, `{"name":"melee","attack":{"weapon":"Jaws"}}`, 1},
		"the same weapon at range":            {`{"name":"Ranged","attack":{"weapon":"stinger"}}`, stinger, 2},
		"an ability with the name":            {ability, stinger, 2},
		"an ability is still matched by name": {jaws, ability, 1},
	} {
		for op, change := range map[string]string{
			"add_item":  `{"effects":[{"operation":"add_item","target":"$.offense.offensive_actions","item":` + tc.add + `}]}`,
			"add_items": `{"abilities":[` + tc.add + `],"effects":[{"operation":"add_items","source":"$.changes[*].abilities[*]","target":"$.offense.offensive_actions"}]}`,
		} {
			t.Run(op+" "+name, func(t *testing.T) {
				got, _, err := applyBoth(t, `{"stat_block":{"offense":{"offensive_actions":[`+tc.have+`]}}}`, `{"monster_template":{"changes":[`+change+`]}}`)
				if err != nil {
					t.Fatal(err)
				}
				if n := len(got["stat_block"].(map[string]any)["offense"].(map[string]any)["offensive_actions"].([]any)); n != tc.want {
					t.Errorf("%d actions, want %d", n, tc.want)
				}
			})
		}
	}
}
