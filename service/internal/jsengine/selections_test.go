package jsengine

import (
	"fmt"
	"strings"
	"testing"
)

// A selection is offered, and takes its default, only when its conditional holds on the creature as the changes
// left it (4dqj). An answer to one not offered still applies, and lists it as unmet (dguta).
func TestSelectionsFollowTheirConditional(t *testing.T) {
	const (
		byLevel = `$.creature_type.level <= 7`
		bySpeed = `$.offense.speed.movement[?(@.movement_type=='walk')].value < 30`
		answer  = `[{"id":"c1/e0","option_indices":[0]}]`
		empty   = `[{"id":"c1/e0","option_indices":[]}]`
		effects = `[{"id":"c1/e0","effects":[{"operation":"add_item","target":"$.offense.speed.movement","item":{"movement_type":"fly","name":"fly 25 feet","value":25}}]}]`
		other   = `[{"id":"c2/e0","effects":[{"operation":"add_item","target":"$.offense.speed.movement","item":{"movement_type":"fly","name":"fly 25 feet","value":25}}]}]`
		skill   = `[{"id":"c1/e0","skill":"Legal Lore"}]`
	)
	for _, tc := range []struct {
		name               string
		level, raise, walk int
		conditional        string
		isDefault          bool
		answers            string
		listed             string // "", "met" or "unmet"
		flies              bool
	}{
		{"level 7", 7, 0, 25, byLevel, false, `null`, "met", false},
		{"level 9", 9, 0, 25, byLevel, false, `null`, "", false},
		{"raised past it by the template", 6, 2, 25, byLevel, false, `null`, "", false},
		{"filter path holds", 1, 0, 25, bySpeed, false, `null`, "met", false},
		{"filter path fails", 1, 0, 35, bySpeed, false, `null`, "", false},
		{"default, offered", 7, 0, 25, byLevel, true, `null`, "met", true},
		{"default, not offered", 9, 0, 25, byLevel, true, `null`, "", false},
		{"answer, offered", 7, 0, 25, byLevel, false, answer, "met", true},
		{"answer, not offered", 9, 0, 25, byLevel, false, answer, "unmet", true},
		{"answer, raised past it by the template", 6, 2, 25, byLevel, false, answer, "unmet", true},
		{"answer by effects, not offered", 9, 0, 25, byLevel, false, effects, "unmet", true},
		{"answer by skill, not offered", 9, 0, 25, byLevel, false, skill, "unmet", true},
		{"answer to another choice, not offered", 9, 0, 25, byLevel, false, other, "", true},
		{"empty answer, offered", 7, 0, 25, byLevel, true, empty, "met", false},
		{"empty answer, not offered", 9, 0, 25, byLevel, true, empty, "", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			creature := fmt.Sprintf(`{"stat_block":{"creature_type":{"level":%d},"offense":{"speed":{"movement":[
				{"movement_type":"walk","name":"%d feet","value":%d}]}}}}`, tc.level, tc.walk, tc.walk)
			tmpl := fmt.Sprintf(`{"monster_template":{"changes":[
				{"change_category":"level","effects":[{"operation":"adjustment","target":"$.creature_type.level","value":%d}]},
				{"change_category":"speed","effects":[{"operation":"select","target":"$.offense.speed.movement","conditional":%q,
					"selection":{"action":"choose_skill","min":0,"max":1,"options":[{"name":"fly","default":%t,"effects":[{"operation":"add_item",
						"target":"$.offense.speed.movement","item":{"movement_type":"fly","name":"fly 25 feet","value":25}}]}]}}]},
				{"change_category":"spells","effects":[{"operation":"select","target":"$.x","selection":{"description":"always"}}]}]}}`,
				tc.raise, tc.conditional, tc.isDefault)
			got, err := applyBothWith(t, creature, tmpl, tc.answers)
			if err != nil {
				t.Fatal(err)
			}
			var listed []string
			for _, s := range got.PatchDoc.Selections {
				sel := s.(map[string]any)
				entry := sel["id"].(string)
				if unmet, ok := sel["unmet"]; ok {
					entry += fmt.Sprintf(" unmet=%v %v", unmet, sel["conditional"])
				}
				listed = append(listed, entry)
			}
			want := map[string]string{
				"":      "c2/e0",
				"met":   "c1/e0, c2/e0",
				"unmet": "c1/e0 unmet=true " + tc.conditional + ", c2/e0",
			}[tc.listed]
			if strings.Join(listed, ", ") != want {
				t.Errorf("listed %v, want %s", listed, want)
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
