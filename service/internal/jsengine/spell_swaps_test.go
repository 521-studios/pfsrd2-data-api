package jsengine

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/wI2L/jsondiff"

	"github.com/521studios/pfsrd2-data-api/internal/template"
)

// Swaps in one answer all replace the creature's own spells, whatever another swap puts in (dlgs). Each swap is
// "from>to"; the creature has gust, breeze (at will) and squall at 1st rank.
func TestSpellSwapsReplaceTheOriginals(t *testing.T) {
	const (
		creature = `{"stat_block":{"offense":{"offensive_actions":[{"spells":{"spell_list":[{"level":1,"spells":[
			{"name":"gust"},{"name":"breeze","count_text":"at will"},{"name":"squall"}]}]}}]}}}`
		tmpl = `{"monster_template":{"changes":[{"change_category":"spells","text":"swap","effects":[{"operation":"select",
			"target":"$.offense.offensive_actions[*].spells.spell_list[*].spells",
			"selection":{"action":"replace","constraint":"air"}}]}]}}`
	)
	find := func(id string) (map[string]any, error) {
		return map[string]any{"name": id, "aonid": 1.0, "spell": map[string]any{"rank": 1.0, "traits": []any{map[string]any{"name": "Air"}}}}, nil
	}
	for _, tc := range []struct{ swaps, want, err string }{
		{"gust>zephyr", "zephyr breeze* squall", ""},
		{"gust>breeze", "breeze breeze* squall", ""},
		{"gust>breeze breeze>squall", "breeze squall* squall", ""},
		{"breeze>squall gust>breeze", "breeze squall* squall", ""},
		{"gust>breeze breeze>gust", "breeze gust* squall", ""},
		{"gust>breeze breeze>squall squall>gust", "breeze squall* gust", ""},
		{"gust>gust breeze>zephyr", "gust zephyr* squall", ""},
		{"gust>zephyr Gust>squall", "", `"Gust" is swapped twice`},
		{"gust>zephyr >squall", "", "requires from"},
	} {
		t.Run(tc.swaps, func(t *testing.T) {
			var swaps []template.SpellSwap
			for _, s := range strings.Fields(tc.swaps) {
				from, to, _ := strings.Cut(s, ">")
				swaps = append(swaps, template.SpellSwap{From: from, ReplacementGameID: to})
			}
			chosen := []template.SelectionChoice{{ID: "c0/e0", SpellSwaps: swaps}}
			var c map[string]any
			var tj template.TemplateJSON
			if err := errors.Join(json.Unmarshal([]byte(creature), &c), json.Unmarshal([]byte(tmpl), &tj)); err != nil {
				t.Fatal(err)
			}
			answers, err := json.Marshal(chosen)
			if err != nil {
				t.Fatal(err)
			}
			res, goErr := template.ApplyWithSelectionsResolver(c, tj, chosen, find)
			js, _, jsErr := Apply(t.Context(), []byte(creature), []byte(tmpl), answers,
				func(_ context.Context, id string) (map[string]any, error) { return find(id) })
			if tc.err != "" {
				for engine, err := range map[string]error{"go": goErr, "js": jsErr} {
					if !errors.Is(err, template.ErrBadSelection) || !strings.Contains(err.Error(), tc.err) {
						t.Errorf("%s err = %v, want %s", engine, err, tc.err)
					}
				}
				return
			}
			if goErr != nil || jsErr != nil {
				t.Fatalf("go err = %v, js err = %v", goErr, jsErr)
			}
			goJSON, err := json.Marshal(res)
			if err != nil {
				t.Fatal(err)
			}
			if patch, err := jsondiff.CompareJSON(goJSON, js); err != nil || len(patch) > 0 {
				t.Errorf("go to js: %v %s", err, patch)
			}
			if got := spellNames(t, res.Creature); got != tc.want {
				t.Errorf("spells = %s, want %s", got, tc.want)
			}
		})
	}
}

// spellNames lists the first spell list's names, a * on each cast at will.
func spellNames(t *testing.T, creature map[string]any) string {
	t.Helper()
	b, err := json.Marshal(creature)
	if err != nil {
		t.Fatal(err)
	}
	var doc struct {
		StatBlock struct {
			Offense struct {
				Actions []struct {
					Spells struct {
						List []struct {
							Spells []struct {
								Name  string `json:"name"`
								Count string `json:"count_text"`
							} `json:"spells"`
						} `json:"spell_list"`
					} `json:"spells"`
				} `json:"offensive_actions"`
			} `json:"offense"`
		} `json:"stat_block"`
	}
	if err := json.Unmarshal(b, &doc); err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, s := range doc.StatBlock.Offense.Actions[0].Spells.List[0].Spells {
		if s.Count == "at will" {
			s.Name += "*"
		}
		names = append(names, s.Name)
	}
	return strings.Join(names, " ")
}
