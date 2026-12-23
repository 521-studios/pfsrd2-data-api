package template

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

// TestApply_KeepsForeignFieldsOnItems pins that a field the engine doesn't
// know survives on every list item a template keeps. Monster Lab tags
// Strikes, skills, spells and abilities with "lab_id" to find its own edits
// again after a template has run (h1hn.4).
//
// Every named map inside a list gets a unique lab_id; after Apply, an id may
// only be missing if no item of that name is left in the same list (the
// template removed or renamed it). A same-named item without its id means
// the engine rebuilt it.
// Known rebuilders not exercised here: spell swaps (a selection) replace the
// whole spell entry.
func TestApply_KeepsForeignFieldsOnItems(t *testing.T) {
	root := fixtureDir()
	var files []string
	for _, dir := range []string{"monster_templates", "monster_families"} {
		m, _ := filepath.Glob(filepath.Join(root, dir, "*", "*.json"))
		files = append(files, m...)
	}
	if len(files) == 0 {
		t.Skip("pfsrd2-data fixtures not available")
	}
	for _, c := range []string{"adult_red_dragon", "goblin_warrior"} {
		raw, err := os.ReadFile(filepath.Join(root, "monsters", "bestiary", c+".json"))
		if err != nil {
			t.Skipf("fixture not available: %v", err)
		}
		for _, f := range files {
			data, err := os.ReadFile(f)
			if err != nil {
				t.Fatal(err)
			}
			var tmpl TemplateJSON
			if err := json.Unmarshal(data, &tmpl); err != nil {
				t.Fatalf("%s: %v", f, err)
			}
			var creature map[string]any
			if err := json.Unmarshal(raw, &creature); err != nil {
				t.Fatal(err)
			}
			stamped := map[string]string{} // lab_id -> list path + name
			n := 0
			walkListItems(creature["stat_block"], "", func(path string, m map[string]any) {
				name, _ := m["name"].(string)
				if name == "" {
					return
				}
				n++
				id := fmt.Sprintf("lab-%d", n)
				m["lab_id"] = id
				stamped[id] = path + "|" + name
			})

			res, err := Apply(creature, tmpl)
			if err != nil {
				continue // apply failures are the corpus sweep's job
			}
			ids, names := map[string]bool{}, map[string]bool{}
			walkListItems(res.Creature["stat_block"], "", func(path string, m map[string]any) {
				if id, ok := m["lab_id"].(string); ok {
					ids[id] = true
				}
				if name, ok := m["name"].(string); ok {
					names[path+"|"+name] = true
				}
			})
			rel, _ := filepath.Rel(root, f)
			for id, key := range stamped {
				if !ids[id] && names[key] {
					t.Errorf("%s on %s: %q came back without its lab_id", rel, c, key)
				}
			}
		}
	}
}

// walkListItems calls fn on every map that is an element of a list,
// anywhere under v, with the list's path: keys, and each enclosing list
// item's name in place of its index.
func walkListItems(v any, path string, fn func(string, map[string]any)) {
	switch x := v.(type) {
	case map[string]any:
		for k, c := range x {
			walkListItems(c, path+"."+k, fn)
		}
	case []any:
		for _, e := range x {
			name := ""
			if m, ok := e.(map[string]any); ok {
				fn(path, m)
				name, _ = m["name"].(string)
			}
			walkListItems(e, path+"["+name+"]", fn)
		}
	}
}

// TestApply_KeepsForeignFields_Inline is the fixture-free pin for CI (the
// sweep above skips without a pfsrd2-data checkout): a skill adjustment and a
// fly-over-fly replace_highest_with keep the lab_id on the items they touch.
func TestApply_KeepsForeignFields_Inline(t *testing.T) {
	creature := map[string]any{
		"stat_block": map[string]any{
			"statistics": map[string]any{"skills": []any{
				map[string]any{"name": "Athletics", "value": 10.0, "lab_id": "skill"},
			}},
			"offense": map[string]any{"speed": map[string]any{"movement": []any{
				map[string]any{"movement_type": "walk", "name": "50 feet", "value": 50.0, "lab_id": "walk"},
				map[string]any{"movement_type": "fly", "name": "fly 150 feet", "value": 150.0, "lab_id": "fly"},
			}}},
		},
	}
	tmpl := TemplateJSON{MonsterTemplate: MonsterTemplate{Changes: []Change{{
		ChangeCategory: "test",
		Effects: []Effect{
			{Target: "$.statistics.skills[*].value", Operation: "adjustment", Value: 2.0},
			{Target: "$.offense.speed.movement", Operation: "replace_highest_with",
				Item: map[string]any{"movement_type": "fly", "subtype": "speed", "type": "stat_block_section"}},
		},
	}}}}

	res, err := Apply(creature, tmpl)
	if err != nil {
		t.Fatalf("Apply: %v", err)
	}
	got := map[string]bool{}
	walkListItems(res.Creature["stat_block"], "", func(_ string, m map[string]any) {
		if id, ok := m["lab_id"].(string); ok {
			got[id] = true
		}
	})
	for _, id := range []string{"skill", "walk", "fly"} {
		if !got[id] {
			t.Errorf("lab_id %q lost", id)
		}
	}
}

// TestReplaceHighestWith_KeepOrRebuild covers both sides of the same-type
// guard: a matching type (any case) is kept, anything else is rebuilt.
func TestReplaceHighestWith_KeepOrRebuild(t *testing.T) {
	for _, tc := range []struct {
		name, highestType string
		kept              bool
	}{
		{"same type", "fly", true},
		{"same type, other case", "Fly", true},
		{"other type", "walk", false},
		{"no type", "", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			highest := map[string]any{"name": "60 feet", "value": 60.0, "lab_id": "x"}
			if tc.highestType != "" {
				highest["movement_type"] = tc.highestType
			}
			creature := map[string]any{"stat_block": map[string]any{
				"offense": map[string]any{"speed": map[string]any{"movement": []any{
					highest,
					map[string]any{"movement_type": "swim", "name": "swim 20 feet", "value": 20.0},
				}}},
			}}
			tmpl := TemplateJSON{MonsterTemplate: MonsterTemplate{Changes: []Change{{
				ChangeCategory: "speed",
				Effects: []Effect{{Target: "$.offense.speed.movement", Operation: "replace_highest_with",
					Item: map[string]any{"movement_type": "fly"}}},
			}}}}
			res, err := Apply(creature, tmpl)
			if err != nil {
				t.Fatalf("Apply: %v", err)
			}
			got := res.Creature["stat_block"].(map[string]any)["offense"].(map[string]any)["speed"].(map[string]any)["movement"].([]any)[0].(map[string]any)
			if _, has := got["lab_id"]; has != tc.kept {
				t.Errorf("kept = %v, want %v (entry %v)", has, tc.kept, got)
			}
			if !tc.kept && (got["movement_type"] != "fly" || got["name"] != "fly 60 feet" || got["value"] != 60.0) {
				t.Errorf("rebuilt entry = %v, want fly 60 feet", got)
			}
		})
	}
}
