package template

import (
	"reflect"
	"testing"
)

func TestLevelChangeMovesKnowledgeDCs(t *testing.T) {
	for _, tc := range []struct {
		name        string
		level, step float64
		dcs, want   []any
	}{
		{"soulbound doll, elite", 2, 1, []any{16.0}, []any{18.0}},
		{"weak", 3, -1, []any{18.0}, []any{16.0}},
		{"rarity adjustment kept on every entry", 5, 1, []any{25.0, 30.0}, []any{27.0, 32.0}},
		{"level -1, elite adds 2", -1, 2, []any{13.0}, []any{15.0}},
		{"onto an off-table level", 24, 2, []any{53.0}, []any{53.0}},
		{"back from an off-table level", 26, -1, []any{60.0}, []any{60.0}},
		{"below the table", -1, -1, []any{13.0}, []any{13.0}},
		{"uncommon gashadokuro, elite", 13, 1, []any{33.0}, []any{34.0}},
		{"no level change", 5, 0, []any{20.0}, []any{20.0}},
		{"entry with no DC", 2, 1, []any{nil}, []any{nil}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var knowledge []any
			for _, dc := range tc.dcs {
				knowledge = append(knowledge, map[string]any{"dc": dc})
			}
			creature := map[string]any{"stat_block": map[string]any{
				"creature_type": map[string]any{"level": tc.level, "knowledge": knowledge},
			}}
			tmpl := TemplateJSON{MonsterTemplate: MonsterTemplate{Changes: []Change{{
				ChangeCategory: "level",
				Effects:        []Effect{{Target: "$.creature_type.level", Operation: "adjustment", Value: tc.step}},
			}}}}
			res, err := Apply(creature, tmpl)
			if err != nil {
				t.Fatal(err)
			}
			var got []any
			for _, k := range getStatBlockValue(t, res.Creature, "creature_type", "knowledge").([]any) {
				got = append(got, k.(map[string]any)["dc"])
			}
			if !reflect.DeepEqual(got, tc.want) {
				t.Errorf("dcs = %v, want %v", got, tc.want)
			}
		})
	}
}

func TestShiftKnowledgeDCs_NonNumericLevel(t *testing.T) {
	for _, tc := range []struct{ oldLevel, newLevel any }{
		{nil, 5.0},
		{5.0, nil},
	} {
		entry := map[string]any{"dc": 20.0}
		shiftKnowledgeDCs(map[string]any{"creature_type": map[string]any{
			"level": tc.newLevel, "knowledge": []any{entry},
		}}, tc.oldLevel)
		if entry["dc"] != 20.0 {
			t.Errorf("level %v to %v: dc = %v, want 20", tc.oldLevel, tc.newLevel, entry["dc"])
		}
	}
}
