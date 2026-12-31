package jsengine

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"github.com/wI2L/jsondiff"

	"github.com/521studios/pfsrd2-data-api/internal/template"
)

// applyBoth runs a template through Go and JS, fails if they differ, and returns
// Go's creature and patch count.
func applyBoth(t *testing.T, creature, tmpl string) (map[string]any, int, error) {
	t.Helper()
	res, err := applyBothWith(t, creature, tmpl, `null`)
	if err != nil {
		return nil, 0, err
	}
	return res.Creature, len(res.PatchDoc.AppliedPatches), nil
}

// applyBothWith is applyBoth with answers to the template's selections, returning Go's whole result.
func applyBothWith(t *testing.T, creature, tmpl, selections string) (*template.ApplyResult, error) {
	t.Helper()
	var chosen []template.SelectionChoice
	if err := json.Unmarshal([]byte(selections), &chosen); err != nil {
		t.Fatal(err)
	}
	var c map[string]any
	var tj template.TemplateJSON
	if err := json.Unmarshal([]byte(creature), &c); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal([]byte(tmpl), &tj); err != nil {
		t.Fatal(err)
	}
	want, goErr := template.ApplyWithSelections(c, tj, chosen)
	got, _, jsErr := Apply(t.Context(), []byte(creature), []byte(tmpl), []byte(selections), Finders{})
	if (goErr == nil) != (jsErr == nil) {
		t.Fatalf("go err = %v, js err = %v", goErr, jsErr)
	}
	if goErr != nil {
		return nil, goErr
	}
	wantJSON, err := json.Marshal(want)
	if err != nil {
		t.Fatal(err)
	}
	patch, err := jsondiff.CompareJSON(wantJSON, got)
	if err != nil {
		t.Fatal(err)
	}
	if len(patch) > 0 {
		t.Errorf("go to js: %s", patch)
	}
	return want, nil
}

func moralAxisTemplate(value, item string) string {
	return fmt.Sprintf(`{"monster_family":{"changes":[{"change_category":"traits","text":"it becomes evil","effects":[
		{"operation":"set_moral_axis","target":"$.creature_type.alignment","value":%s,"item":%s}]}]}}`, value, item)
}

// A legacy template's "it becomes evil" (3shq). Traits in want: a * marks the template's own.
func TestSetMoralAxis(t *testing.T) {
	al := func(names ...string) string {
		var b strings.Builder
		for _, n := range names {
			fmt.Fprintf(&b, `{"name":%q,"classes":["alignment"]},`, n)
		}
		return b.String()
	}
	const medium, rare = `{"name":"Medium","classes":["size"]}`, `{"name":"Rare","classes":["rarity"]},`
	for _, tc := range []struct {
		name, creatureType, value string
		alignment                 any
		traits, types             string
		patches                   int
	}{
		{"NG to NE", `"alignment":"Neutral Good","creature_types":["Good","Humanoid"],"traits":[` + rare + al("Neutral", "Good") + medium + `]`,
			"Evil", "Neutral Evil", "Rare Neutral Evil* Medium", "Evil Humanoid", 1},
		{"LG to LE", `"alignment":"Lawful Good","traits":[` + al("Lawful", "Good") + medium + `]`, "Evil", "Lawful Evil", "Lawful Evil* Medium", "", 1},
		{"N to NE", `"alignment":"Neutral","traits":[` + rare + al("Neutral") + medium + `]`, "Evil", "Neutral Evil", "Rare Neutral Evil* Medium", "", 1},
		{"LN to LE", `"alignment":"Lawful Neutral","traits":[` + al("Lawful", "Neutral") + medium + `]`, "Evil", "Lawful Evil", "Lawful Evil* Medium", "", 1},
		{"NG to N", `"alignment":"Neutral Good","traits":[` + al("Neutral", "Good") + medium + `]`, "Neutral", "Neutral", "Neutral Medium", "", 1},
		{"already evil", `"alignment":"Chaotic Evil","traits":[` + al("Chaotic", "Evil") + medium + `]`, "Evil", "Chaotic Evil", "Chaotic Evil Medium", "", 0},
		{"Any", `"alignment":"Any","traits":[` + al("Any") + medium + `]`, "Evil", "Any", "Any Medium", "", 0},
		{"ethic word without a trait", `"alignment":"Lawful Good","traits":[` + rare + al("Good") + medium + `]`, "Evil", "Lawful Evil", "Rare Evil* Medium", "", 1},
		{"no alignment traits", `"alignment":"Lawful Good","traits":[` + medium + `]`, "Evil", "Lawful Evil", "Evil* Medium", "", 1},
		{"no traits array", `"alignment":"Lawful Good"`, "Evil", "Lawful Evil", "", "", 1},
		{"remastered", `"traits":[` + medium + `]`, "Evil", nil, "Medium", "", 0},
		{"lower case", `"alignment":"neutral good"`, "Evil", "neutral good", "", "", 0},
		{"moral word alone", `"alignment":"Good"`, "Evil", "Good", "", "", 0},
		{"three words", `"alignment":"Lawful Good Plus"`, "Evil", "Lawful Good Plus", "", "", 0},
		{"null", `"alignment":null`, "Evil", nil, "", "", 0},
		{"not a string", `"alignment":7`, "Evil", 7.0, "", "", 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			item := fmt.Sprintf(`{"name":%q,"classes":["alignment"],"text":"new"}`, tc.value)
			got, patches, err := applyBoth(t, `{"stat_block":{"creature_type":{`+tc.creatureType+`}}}`, moralAxisTemplate(`"`+tc.value+`"`, item))
			if err != nil {
				t.Fatal(err)
			}
			ct := got["stat_block"].(map[string]any)["creature_type"].(map[string]any)
			var traits, types []string
			list, _ := ct["traits"].([]any)
			for _, x := range list {
				m := x.(map[string]any)
				name := m["name"].(string)
				if m["text"] == "new" {
					name += "*"
				}
				traits = append(traits, name)
			}
			list, _ = ct["creature_types"].([]any)
			for _, x := range list {
				types = append(types, x.(string))
			}
			if ct["alignment"] != tc.alignment || strings.Join(traits, " ") != tc.traits || strings.Join(types, " ") != tc.types || patches != tc.patches {
				t.Errorf("alignment %v, traits %v, types %v, %d patches", ct["alignment"], traits, types, patches)
			}
		})
	}
}

func TestSetMoralAxisRejectsABadEffect(t *testing.T) {
	const legacy, remastered = `{"stat_block":{"creature_type":{"alignment":"Neutral"}}}`, `{"stat_block":{"creature_type":{}}}`
	for _, tc := range [][2]string{{`"Unholy"`, `{"name":"Unholy"}`}, {`7`, `{"name":"Evil"}`}, {`"Evil"`, `{"name":"Good"}`}, {`"Evil"`, `null`}} {
		if _, _, err := applyBoth(t, legacy, moralAxisTemplate(tc[0], tc[1])); err == nil || !strings.Contains(err.Error(), "set_moral_axis") {
			t.Errorf("value %s, item %s: err = %v", tc[0], tc[1], err)
		}
		// Nothing to change, so nothing to reject.
		if _, _, err := applyBoth(t, remastered, moralAxisTemplate(tc[0], tc[1])); err != nil {
			t.Errorf("remastered, value %s: %v", tc[0], err)
		}
	}
}
