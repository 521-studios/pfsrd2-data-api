package jsengine

import (
	"fmt"
	"testing"
)

// Go and JS clamp an adjustment to its minimum alike (9ll5), as the vampire families print it.
func TestAdjustmentMinimum(t *testing.T) {
	for _, tc := range []struct {
		name   string
		feet   int
		effect string
		want   int
	}{
		{"by 10 or to 40, whichever is higher", 25, `"value":10,"minimum":40`, 40},
		{"already past the minimum", 35, `"value":10,"minimum":40`, 45},
		{"a reduction stops at the minimum", 20, `"value":-10,"minimum":15`, 15},
		{"a reduction that stays over it", 30, `"value":-10,"minimum":15`, 20},
		{"a reduction never raises", 10, `"value":-10,"minimum":15`, 10},
		{"the maximum caps last", 25, `"value":10,"minimum":40,"maximum":38`, 38},
		{"no minimum", 25, `"value":10`, 35},
		{"with value_from the minimum is the adjustment's", -1, `"value_from":"$.level","minimum":5`, 4},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, _, err := applyBoth(t, fmt.Sprintf(`{"stat_block":{"level":2,"offense":{"bonuses":[%d,100],"speed":{"movement":[
				{"movement_type":"walk","name":"%d feet","value":%d}]}}}}`, tc.feet, tc.feet, tc.feet),
				fmt.Sprintf(`{"monster_template":{"changes":[{"change_category":"speed","effects":[
					{"operation":"adjustment","target":"$.offense.speed.movement[?(@.movement_type=='walk')].value",%s},
					{"operation":"adjustment","target":"$.offense.bonuses",%s}]}]}}`, tc.effect, tc.effect))
			if err != nil {
				t.Fatal(err)
			}
			offense := got["stat_block"].(map[string]any)["offense"].(map[string]any)
			walk := offense["speed"].(map[string]any)["movement"].([]any)[0].(map[string]any)
			if g, w := fmt.Sprint(walk["value"], walk["name"]), fmt.Sprint(tc.want, fmt.Sprintf("%d feet", tc.want)); g != w {
				t.Errorf("speed %s, want %s", g, w)
			}
			if b := offense["bonuses"].([]any)[0]; fmt.Sprint(b) != fmt.Sprint(tc.want) {
				t.Errorf("bonus %v, want %d", b, tc.want)
			}
		})
	}
}
