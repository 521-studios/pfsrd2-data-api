package template

import (
	"encoding/json"
	"fmt"
	"reflect"
	"strconv"
	"strings"
	"testing"
)

// The cases are those of 521-engine's test/pf2e-knowledge.test.js.
func TestKnowledgeFollowsTypes(t *testing.T) {
	const target = "$.creature_type.traits"
	trait := func(name string) map[string]any { return map[string]any{"type": "trait", "name": name} }
	remove := func(name string) Change {
		return Change{ChangeCategory: "traits", Effects: []Effect{{Operation: "remove_item", Target: target, Name: name}}}
	}
	add := func(name string) Change {
		return Change{ChangeCategory: "traits", Effects: []Effect{{Operation: "add_item", Target: target, Item: trait(name)}}}
	}
	level := func(by float64) Change {
		return Change{ChangeCategory: "level", Effects: []Effect{{Operation: "adjustment", Target: "$.creature_type.level", Value: by}}}
	}
	swap := []Change{remove("Humanoid"), add("Undead")}
	undead := []Change{add("Undead")}
	for _, tc := range []struct {
		name    string
		level   any
		traits  []string
		line    string // name:dc …; "none" for no line
		changes []Change
		want    string
	}{
		{"Noble + Ghost", 3.0, []string{"Human", "Humanoid"}, "[Humanoid:18]", append(swap, add("Spirit")), "[Spirit:18 Undead:18]"},
		{"after a level change", 3.0, []string{"Humanoid"}, "[Humanoid:18]", []Change{remove("Humanoid"), level(2), add("Undead")}, "[Undead:20]"},
		{"a hand-changed DC", 3.0, []string{"Humanoid"}, "[Humanoid:25]", swap, "[Undead:25]"},
		{"not doubled", 3.0, []string{"Animal"}, "[Animal:18 undead:30]", undead, "[Animal:18 undead:30]"},
		{"print's order stays", 3.0, []string{"Undead", "Spirit"}, "[Undead:19 Spirit:19]", []Change{add("Fey")}, "[Fey:19 Undead:19 Spirit:19]"},
		{"an entry that is no type of the creature stays", 3.0, []string{"Humanoid"}, "[Humanoid:18 Dragon:18]", []Change{remove("Humanoid")}, "[Dragon:18]"},
		{"off and on again", 3.0, []string{"Humanoid"}, "[Humanoid:18]", []Change{remove("Humanoid"), add("Humanoid")}, "[Humanoid:18]"},
		{"traits that are no type", 3.0, []string{"Humanoid", "Human"}, "[Humanoid:18]", []Change{remove("Human"), add("Incorporeal")}, "[Humanoid:18]"},
		{"no line", 3.0, []string{"Humanoid"}, "none", swap, "none"},
		{"the last one gone", 3.0, []string{"Humanoid"}, "[Humanoid:18]", []Change{remove("Humanoid")}, "[]"},
		{"empty line", 3.0, []string{"Human"}, "[]", undead, "[Undead:18]"},
		{"empty line, uncommon", 3.0, []string{"Uncommon"}, "[]", undead, "[Undead:20]"},
		{"empty line, rare", 3.0, []string{"Rare"}, "[]", undead, "[Undead:23]"},
		{"empty line, unique", 3.0, []string{"Unique"}, "[]", undead, "[Undead:28]"},
		{"empty line, level -1", -1.0, nil, "[]", undead, "[Undead:13]"},
		{"empty line, level 25", 25.0, nil, "[]", undead, "[Undead:50]"},
		{"empty line, off the table", 26.0, nil, "[]", undead, "[]"},
		{"empty line, no level", nil, nil, "[]", undead, "[]"},
		{"empty line, half a level", 2.5, nil, "[]", undead, "[]"},
		{"empty line, rare from the template", 3.0, nil, "[]", []Change{add("Undead"), add("Rare")}, "[Undead:23]"},
		{"a type it keeps, not on the line", 3.0, []string{"Humanoid"}, "[Dragon:18]", []Change{add("Incorporeal")}, "[Dragon:18]"},
		{"a lower-case entry goes", 3.0, []string{"Humanoid"}, "[humanoid:18]", swap, "[Undead:18]"},
		{"a lower-case entry orders", 3.0, []string{"Spirit"}, "[spirit:18]", undead, "[spirit:18 Undead:18]"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ct := map[string]any{"level": tc.level, "traits": []any{}}
			for _, n := range tc.traits {
				ct["traits"] = append(ct["traits"].([]any), trait(n))
			}
			if tc.line != "none" {
				ct["knowledge"] = parseLine(tc.line)
			}
			res, err := Apply(map[string]any{"edition": "remastered", "stat_block": map[string]any{"creature_type": ct}},
				TemplateJSON{MonsterTemplate: MonsterTemplate{Changes: tc.changes}})
			if err != nil {
				t.Fatal(err)
			}
			got := "none"
			if line, ok := getStatBlockValue(t, res.Creature, "creature_type").(map[string]any)["knowledge"]; ok {
				names := []string{}
				for _, k := range line.([]any) {
					m := k.(map[string]any)
					names = append(names, fmt.Sprintf("%v:%v", m["name"], m["dc"]))
				}
				got = fmt.Sprint(names)
			}
			if got != tc.want {
				t.Errorf("line = %s, want %s", got, tc.want)
			}
		})
	}
}

// A type a chosen option adds counts, and the line's patch group comes after the option's and the undead strip's.
func TestKnowledgeFollowsChosenType(t *testing.T) {
	const target = "$.creature_type.traits"
	var tmpl TemplateJSON
	if err := json.Unmarshal([]byte(`{"monster_template": {"changes": [{"change_category": "traits", "effects": [{
		"operation": "select", "target": "`+target+`", "selection": {"min": 1, "max": 1, "options": [
			{"operation": "add_item", "target": "`+target+`", "item": {"type": "trait", "name": "Undead"}}]}}]}]}}`), &tmpl); err != nil {
		t.Fatal(err)
	}
	creature := map[string]any{"edition": "legacy", "stat_block": map[string]any{
		"creature_type":         map[string]any{"level": 3.0, "traits": []any{}, "knowledge": []any{}},
		"interaction_abilities": []any{map[string]any{"name": "Deep Breath"}},
	}}
	res, err := ApplyWithSelections(creature, tmpl, []SelectionChoice{{ID: "c0/e0", OptionIndices: []int{0}}})
	if err != nil {
		t.Fatal(err)
	}
	got := getStatBlockValue(t, res.Creature, "creature_type").(map[string]any)["knowledge"]
	if want := []any{knowledgeEntry("Undead", 18, "legacy")}; !reflect.DeepEqual(got, want) {
		t.Errorf("line = %v, want %v", got, want)
	}
	var groups []string
	for _, g := range res.PatchDoc.AppliedPatches {
		groups = append(groups, fmt.Sprintf("%s %t", g.ChangeCategory, len(g.Operations) > 0))
	}
	if want := []string{"traits true", undeadStripCategory + " true", "knowledge true"}; !reflect.DeepEqual(groups, want) {
		t.Errorf("patch groups = %v, want %v", groups, want)
	}
}

func parseLine(s string) []any {
	line := []any{}
	for _, part := range strings.Fields(strings.Trim(s, "[]")) {
		name, dc, _ := strings.Cut(part, ":")
		n, _ := strconv.ParseFloat(dc, 64)
		line = append(line, map[string]any{"name": name, "dc": n})
	}
	return line
}

func TestKnowledgeEntry(t *testing.T) {
	for edition, want := range map[string]string{
		"legacy": `{"type":"stat_block_section","subtype":"knowledge","name":"Beast","dc":18,
			"link":{"type":"link","name":"Recall Knowledge - Beast","alt":"Recall Knowledge - Beast","game-obj":"Rules","aonid":2638},
			"skills":[{"type":"stat_block_section","subtype":"knowledge_skill","name":"Arcana","link":{"type":"link","name":"Arcana","alt":"Arcana","game-obj":"Skills","aonid":2}},
				{"type":"stat_block_section","subtype":"knowledge_skill","name":"Nature","link":{"type":"link","name":"Nature","alt":"Nature","game-obj":"Skills","aonid":10}}]}`,
		"remastered": `{"type":"stat_block_section","subtype":"knowledge","name":"Undead","dc":18,
			"link":{"type":"link","name":"Recall Knowledge - Undead","alt":"Recall Knowledge - Undead","game-obj":"Rules","aonid":2638},
			"skills":[{"type":"stat_block_section","subtype":"knowledge_skill","name":"Religion","link":{"type":"link","name":"Religion","alt":"Religion","game-obj":"Skills","aonid":46}}]}`,
	} {
		var w map[string]any
		if err := json.Unmarshal([]byte(want), &w); err != nil {
			t.Fatal(err)
		}
		if got := knowledgeEntry(w["name"].(string), 18, edition); !reflect.DeepEqual(got, w) {
			t.Errorf("%s: %v, want %v", edition, got, w)
		}
	}
}
