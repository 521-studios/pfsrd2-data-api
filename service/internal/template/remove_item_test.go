package template

import (
	"reflect"
	"testing"
)

// Catfolk on Mage Knight: Human leaves both creature_types (strings) and
// the trait badges (objects), and nothing else does.
func TestRemoveItem_StringsAndBadges(t *testing.T) {
	badge := func(name string) any { return map[string]any{"name": name} }
	creature := map[string]any{"stat_block": map[string]any{"creature_type": map[string]any{
		"creature_types": []any{"Human", "Humanoid"},
		"traits":         []any{badge("Medium"), badge("Human"), badge("Humanoid")},
	}}}
	tmpl := TemplateJSON{MonsterTemplate: MonsterTemplate{Changes: []Change{{Effects: []Effect{
		{Operation: "remove_item", Target: "$.creature_type.creature_types", Name: "Human"},
		{Operation: "remove_item", Target: "$.creature_type.traits", Name: "Human"},
		{Operation: "add_item", Target: "$.creature_type.creature_types", Name: "Catfolk"},
	}}}}}

	result, err := Apply(creature, tmpl)
	if err != nil {
		t.Fatal(err)
	}
	got := result.Creature["stat_block"].(map[string]any)["creature_type"].(map[string]any)
	if want := []any{"Humanoid", "Catfolk"}; !reflect.DeepEqual(got["creature_types"], want) {
		t.Errorf("creature_types = %v, want %v", got["creature_types"], want)
	}
	if want := []any{badge("Medium"), badge("Humanoid")}; !reflect.DeepEqual(got["traits"], want) {
		t.Errorf("traits = %v, want %v", got["traits"], want)
	}
}
