package jsengine

import (
	"fmt"
	"strings"
	"testing"
)

// A selection is offered, and takes its default, only when its conditional holds on the creature as the changes
// left it; an answer to one not offered still applies (4dqj).
func TestSelectionsFollowTheirConditional(t *testing.T) {
	const (
		byLevel = `$.creature_type.level <= 7`
		bySpeed = `$.offense.speed.movement[?(@.movement_type=='walk')].value < 30`
		answer  = `[{"id":"c1/e0","option_indices":[0]}]`
	)
	for _, tc := range []struct {
		name               string
		level, raise, walk int
		conditional        string
		isDefault          bool
		answers            string
		offered, flies     bool
	}{
		{"level 7", 7, 0, 25, byLevel, false, `null`, true, false},
		{"level 9", 9, 0, 25, byLevel, false, `null`, false, false},
		{"raised past it by the template", 6, 2, 25, byLevel, false, `null`, false, false},
		{"filter path holds", 1, 0, 25, bySpeed, false, `null`, true, false},
		{"filter path fails", 1, 0, 35, bySpeed, false, `null`, false, false},
		{"default, offered", 7, 0, 25, byLevel, true, `null`, true, true},
		{"default, not offered", 9, 0, 25, byLevel, true, `null`, false, false},
		{"answer, offered", 7, 0, 25, byLevel, false, answer, true, true},
		{"answer, not offered", 9, 0, 25, byLevel, false, answer, false, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			creature := fmt.Sprintf(`{"stat_block":{"creature_type":{"level":%d},"offense":{"speed":{"movement":[
				{"movement_type":"walk","name":"%d feet","value":%d}]}}}}`, tc.level, tc.walk, tc.walk)
			tmpl := fmt.Sprintf(`{"monster_template":{"changes":[
				{"change_category":"level","effects":[{"operation":"adjustment","target":"$.creature_type.level","value":%d}]},
				{"change_category":"speed","effects":[{"operation":"select","target":"$.offense.speed.movement","conditional":%q,
					"selection":{"min":0,"max":1,"options":[{"name":"fly","default":%t,"effects":[{"operation":"add_item",
						"target":"$.offense.speed.movement","item":{"movement_type":"fly","name":"fly 25 feet","value":25}}]}]}}]},
				{"change_category":"spells","effects":[{"operation":"select","target":"$.x","selection":{"description":"always"}}]}]}}`,
				tc.raise, tc.conditional, tc.isDefault)
			got, err := applyBothWith(t, creature, tmpl, tc.answers)
			if err != nil {
				t.Fatal(err)
			}
			var ids []string
			for _, s := range got.PatchDoc.Selections {
				ids = append(ids, s.(map[string]any)["id"].(string))
			}
			want := "c2/e0"
			if tc.offered {
				want = "c1/e0 c2/e0"
			}
			if strings.Join(ids, " ") != want {
				t.Errorf("offered %v, want %s", ids, want)
			}
			if flies := strings.Contains(fmt.Sprint(got.Creature), "fly 25 feet"); flies != tc.flies {
				t.Errorf("flies = %t, want %t", flies, tc.flies)
			}
			if applied := len(got.PatchDoc.AppliedSelections) == 1; applied != tc.flies {
				t.Errorf("applied selections %v", got.PatchDoc.AppliedSelections)
			}
		})
	}
}
