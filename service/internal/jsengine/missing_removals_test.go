package jsengine

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"github.com/521studios/pfsrd2-data-api/internal/template"
)

// An option that replaces something the creature lacks is marked before the pick and reported after it, by Go and
// JS alike (a2cw). The rest of the option still applies.
func TestMissingRemovals(t *testing.T) {
	const (
		oa       = `$.offense.offensive_actions`
		creature = `{"stat_block":{"level":5,"traits":["Beast"],"notes":"none","offense":{"offensive_actions":[
			{"name":"Melee","traits":["agile","trip"],"level":1},{"name":"Pack Attack","traits":["trip"],"level":9},{"name":"Howl"}]}}}`
		pick0 = `[{"id":"c1/e0","option_indices":[0]}]`
	)
	rm := func(target, name, extra string) string {
		return fmt.Sprintf(`{"operation":"remove_item","target":%q,"name":%q%s}`, target, name, extra)
	}
	opt := func(effects string) string {
		return fmt.Sprintf(`{"name":"o","effects":[%s,{"operation":"add_item","target":"$.traits","item":"Added"}]}`, effects)
	}
	gust := `[{"selection_id":"c1/e0","option_index":0,"name":"Gust","target":"` + oa + `"}]`
	for _, tc := range []struct {
		name, options, answers string
		marks, reports         string // each option's missing; missing_removals
	}{
		{"has it", opt(rm(oa, "Howl", "")), pick0, `[null]`, `null`},
		{"lacks it", opt(rm(oa, "Gust", "")), pick0, `[["Gust"]]`, gust},
		{"not picked", opt(rm(oa, "Gust", "")), `null`, `[["Gust"]]`, `null`},
		{"an unanswered default", `{"default":true,` + opt(rm(oa, "Gust", ""))[1:], `null`, `[["Gust"]]`, gust},
		{"the option is the effect", rm(oa, "Gust", ""), pick0, `[["Gust"]]`, gust},
		{"exact case", opt(rm(oa, "howl", "")), pick0, `[["howl"]]`,
			`[{"selection_id":"c1/e0","option_index":0,"name":"howl","target":"` + oa + `"}]`},
		{"a list of strings", opt(rm("$.traits", "Beast", "") + "," + rm("$.traits", "Fire", "")), pick0, `[["Fire"]]`,
			`[{"selection_id":"c1/e0","option_index":0,"name":"Fire","target":"$.traits"}]`},
		{"a list of names", opt(`{"operation":"remove_item","target":"$.traits","names":["Fire","Beast","Cold"]}`), pick0, `[["Fire","Cold"]]`,
			`[{"selection_id":"c1/e0","option_index":0,"name":"Fire","target":"$.traits"},
				{"selection_id":"c1/e0","option_index":0,"name":"Cold","target":"$.traits"}]`},
		{"a name listed twice", opt(`{"operation":"remove_item","target":"$.traits","names":["Fire","Fire"]}`), pick0, `[["Fire"]]`,
			`[{"selection_id":"c1/e0","option_index":0,"name":"Fire","target":"$.traits"},
				{"selection_id":"c1/e0","option_index":0,"name":"Fire","target":"$.traits"}]`},
		{"false conditional", opt(rm(oa, "Gust", `,"conditional":"$.level >= 9"`)), pick0, `[null]`, `null`},
		{"no such list", opt(rm("$.defense.reactions", "Gust", "")), pick0, `[["Gust"]]`,
			`[{"selection_id":"c1/e0","option_index":0,"name":"Gust","target":"$.defense.reactions"}]`},
		{"not a list", opt(rm("$.notes", "none", "")), pick0, `[["none"]]`,
			`[{"selection_id":"c1/e0","option_index":0,"name":"none","target":"$.notes"}]`},
		{"wildcard, one list has it", opt(rm(oa+"[*].traits", "agile", "")), pick0, `[null]`, `null`},
		{"wildcard, no list has it", opt(rm(oa+"[*].traits", "reach", "")), pick0, `[["reach"]]`,
			`[{"selection_id":"c1/e0","option_index":0,"name":"reach","target":"` + oa + `[*].traits"}]`},
		{"wildcard, only a list it skips has it", opt(rm(oa+"[*].traits", "agile", `,"conditional":"`+oa+`[*].level >= 9"`)), pick0,
			`[["agile"]]`, `[{"selection_id":"c1/e0","option_index":0,"name":"agile","target":"` + oa + `[*].traits"}]`},
		{"wildcard, it skips every list", opt(rm(oa+"[*].traits", "reach", `,"conditional":"`+oa+`[*].level >= 20"`)), pick0, `[null]`, `null`},
		{"each name marked once, each removal reported", opt(rm(oa, "Gust", "") + "," + rm("$.traits", "Fire", "") + "," + rm(oa, "Gust", "")), pick0,
			`[["Gust","Fire"]]`, `[{"selection_id":"c1/e0","option_index":0,"name":"Gust","target":"` + oa + `"},
				{"selection_id":"c1/e0","option_index":0,"name":"Fire","target":"$.traits"},
				{"selection_id":"c1/e0","option_index":0,"name":"Gust","target":"` + oa + `"}]`},
		{"an earlier pick took it", opt(rm(oa, "Howl", "")) + "," + opt(rm(oa, "Howl", "")), `[{"id":"c1/e0","option_indices":[1,0]}]`,
			`[null,null]`, `[{"selection_id":"c1/e0","option_index":0,"name":"Howl","target":"` + oa + `"}]`},
		{"the template's own change took it", opt(rm("$.traits", "Own", "")), pick0, `[["Own"]]`,
			`[{"selection_id":"c1/e0","option_index":0,"name":"Own","target":"$.traits"}]`},
		{"the client's own effects", opt(rm(oa, "Howl", "")), `[{"id":"c1/e0","effects":[` + rm(oa, "Gust", "") + `]}]`, `[null]`, `null`},
		{"an option that can't be applied", `{"note":"x"},"text",` + opt(rm(oa, "Gust", "")), `null`, `[null,null,["Gust"]]`, `null`},
		{"no target, offered", opt(`{"operation":"remove_item","name":"Gust"}`), `null`, `[null]`, `null`},
		{"a target of $, offered", opt(rm("$", "Gust", "")), `null`, `[null]`, `null`},
		{"an empty path, offered", opt(rm("$.", "Gust", "")), `null`, `[null]`, `null`},
		{"a target that isn't a string, offered", opt(`{"operation":"remove_item","name":"Gust","target":7}`), `null`, `[null]`, `null`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			// The template's own change adds Own and takes it away again, then looks for an Own that's gone.
			tmpl := fmt.Sprintf(`{"monster_template":{"changes":[
				{"change_category":"own","effects":[{"operation":"add_item","target":"$.traits","item":"Own"},%s]},
				{"change_category":"pick","effects":[{"operation":"select","target":%q,"selection":{"max":3,"options":[%s]}}]},
				{"change_category":"own","effects":[%s]}]}}`,
				rm("$.traits", "Own", ""), oa, tc.options, rm(oa, "Nothing", ""))
			got, err := applyBothWith(t, creature, tmpl, tc.answers)
			if err != nil {
				t.Fatal(err)
			}
			var marks []any
			for _, o := range got.PatchDoc.Selections[0].(map[string]any)["selection"].(map[string]any)["options"].([]any) {
				m, _ := o.(map[string]any)
				marks = append(marks, m["missing"])
			}
			sameJSON(t, "marks", marks, tc.marks)
			sameJSON(t, "missing_removals", got.PatchDoc.MissingRemovals, tc.reports)
		})
	}
}

// Picking an option whose removal has no readable target fails in both engines.
func TestUnreadableRemovalTargetFailsWhenPicked(t *testing.T) {
	for _, target := range []string{``, `,"target":"$"`, `,"target":7`} {
		_, err := applyBothWith(t, `{"stat_block":{"traits":[]}}`, fmt.Sprintf(`{"monster_template":{"changes":[{"effects":[
			{"operation":"select","target":"$.traits","selection":{"options":[{"effects":[{"operation":"remove_item","name":"Gust"%s}]}]}}]}]}}`, target),
			`[{"id":"c0/e0","option_indices":[0]}]`)
		if err == nil {
			t.Errorf("target %q: no error", target)
		}
	}
}

// A remove_item with names removes each, exactly, and skips what isn't there (c6b6). Both name and names, or
// names that aren't a list of at least one string, fail in both engines.
func TestRemoveItemNames(t *testing.T) {
	const creature = `{"stat_block":{"types":["Human","Humanoid","Elf","human"],"traits":[{"name":"Human"},{"name":"Medium"},{"name":"Elf"}],
		"groups":[{"list":["Elf","Orc"]},{"list":["Human","Elf"]}]}}`
	apply := func(t *testing.T, names string) (*template.ApplyResult, error) {
		return applyBothWith(t, creature, fmt.Sprintf(`{"monster_template":{"changes":[{"effects":[
			{"operation":"remove_item","target":"$.types",%[1]s},{"operation":"remove_item","target":"$.traits",%[1]s},
			{"operation":"remove_item","target":"$.groups[*].list",%[1]s}]}]}}`, names), `null`)
	}
	got, err := apply(t, `"names":["Elf","Dwarf","Human"]`)
	if err != nil {
		t.Fatal(err)
	}
	sb := got.Creature["stat_block"].(map[string]any)
	sameJSON(t, "types", sb["types"], `["Humanoid","human"]`)
	sameJSON(t, "traits", sb["traits"], `[{"name":"Medium"}]`)
	sameJSON(t, "groups", sb["groups"], `[{"list":["Orc"]},{}]`)
	sameJSON(t, "missing_removals", got.PatchDoc.MissingRemovals, `null`)

	for _, bad := range []string{`"name":"Elf","names":["Human"]`, `"names":[]`} {
		if _, err := apply(t, bad); err == nil {
			t.Errorf("%s: no error", bad)
		}
		for _, idle := range []string{`"target":"$.nowhere"`, `"target":"$.types","conditional":"$.level >= 9"`} {
			if _, err := applyBothWith(t, creature, `{"monster_template":{"changes":[{"effects":[{"operation":"remove_item",`+idle+`,`+bad+`}]}]}}`, `null`); err == nil {
				t.Errorf("%s, %s: no error", idle, bad)
			}
		}
	}
}

// An option with a bad names isn't marked, and picking it fails.
func TestBadRemoveItemNamesInAnOption(t *testing.T) {
	for _, bad := range []string{`"name":"Elf","names":["Human"]`, `"names":[]`, `"names":"Elf"`, `"names":["Elf",7]`} {
		tmpl := `{"monster_template":{"changes":[{"effects":[{"operation":"select","target":"$.types","selection":{"options":[
			{"effects":[{"operation":"remove_item","target":"$.types",` + bad + `}]}]}}]}]}}`
		got, err := applyBothWith(t, `{"stat_block":{"types":["Beast"]}}`, tmpl, `null`)
		if err != nil {
			t.Fatal(err)
		}
		if s, _ := json.Marshal(got.PatchDoc.Selections); strings.Contains(string(s), `"missing"`) {
			t.Errorf("%s: marked: %s", bad, s)
		}
		if _, err := applyBothWith(t, `{"stat_block":{"types":["Beast"]}}`, tmpl, `[{"id":"c0/e0","option_indices":[0]}]`); err == nil {
			t.Errorf("%s: no error when picked", bad)
		}
	}
}

func sameJSON(t *testing.T, what string, got any, want string) {
	t.Helper()
	var w any
	if err := json.Unmarshal([]byte(want), &w); err != nil {
		t.Fatal(err)
	}
	g, err := json.Marshal(got)
	if err != nil {
		t.Fatal(err)
	}
	var gv any
	if err := json.Unmarshal(g, &gv); err != nil {
		t.Fatal(err)
	}
	if fmt.Sprint(gv) != fmt.Sprint(w) {
		t.Errorf("%s = %s, want %s", what, g, want)
	}
}
