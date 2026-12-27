package template

import (
	"encoding/json"
	"reflect"
	"testing"
)

// Marking an option leaves the template's own document alone, and a choose_skill's one option is reported as
// index 0 (a2cw). What counts as missing is tested in jsengine, on both engines.
func TestMissingRemovalLeavesTheTemplateAlone(t *testing.T) {
	const doc = `{"monster_template":{"changes":[{"change_category":"pick","effects":[{"operation":"select","target":"$.traits",
		"selection":{"action":"choose_skill","options":[{"name":"o","effects":[
			{"operation":"remove_item","target":"$.traits","name":"Fire"},{"operation":"add_item","target":"$.traits","item":"Added"}]}]}}]}]}}`
	var tmpl, before TemplateJSON
	for _, d := range []*TemplateJSON{&tmpl, &before} {
		if err := json.Unmarshal([]byte(doc), d); err != nil {
			t.Fatal(err)
		}
	}
	creature := map[string]any{"stat_block": map[string]any{"traits": []any{"Beast"}}}
	res, err := ApplyWithSelections(creature, tmpl, []SelectionChoice{{ID: "c0/e0", Skill: "Legal Lore"}})
	if err != nil {
		t.Fatal(err)
	}
	if want := []MissingRemoval{{SelectionID: "c0/e0", OptionIndex: 0, Name: "Fire", Target: "$.traits"}}; !reflect.DeepEqual(res.PatchDoc.MissingRemovals, want) {
		t.Errorf("missing_removals = %+v, want %+v", res.PatchDoc.MissingRemovals, want)
	}
	sel := res.PatchDoc.Selections[0].(map[string]any)["selection"].(map[string]any)
	if m := sel["options"].([]any)[0].(map[string]any)["missing"]; !reflect.DeepEqual(m, []string{"Fire"}) {
		t.Errorf("missing = %v, want [Fire]", m)
	}
	if !reflect.DeepEqual(tmpl, before) {
		t.Error("the template's own document changed")
	}
}
