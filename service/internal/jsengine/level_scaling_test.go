package jsengine

import (
	"context"
	"strings"
	"testing"
)

// Damage that grows with level follows a template's level change (587bm). Only the JS engine does this.
func TestLevelScalingFollowsALevelChange(t *testing.T) {
	const creature = `{"stat_block":{"creature_type":{"level":4},"defense":{"automatic_abilities":[{"name":"Burst","damage":[
		{"formula":"4d6","level_scaling":{"increment":"1d6","per_levels":1,"start_level":1,"additive":false}}]}]}}}`
	for value, want := range map[string]string{"1": "5d6", "-1": "3d6"} {
		tmpl := `{"monster_template":{"changes":[{"effects":[{"operation":"adjustment","target":"$.creature_type.level","value":` + value + `}]}]}}`
		out, warnings, err := Apply(context.Background(), []byte(creature), []byte(tmpl), []byte("null"), Finders{})
		if err != nil || len(warnings) > 0 || !strings.Contains(string(out), `"formula":"`+want+`"`) {
			t.Errorf("level %s: want %s, got %s, %v, %v", value, want, out, warnings, err)
		}
	}
}
