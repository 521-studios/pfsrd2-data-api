package template

import (
	"reflect"
	"testing"
)

func stripFixture(baseTraits []any, extra map[string]any) map[string]any {
	sb := map[string]any{
		"creature_type": map[string]any{
			"traits":         baseTraits,
			"creature_types": []any{"Human", "Humanoid"},
		},
		"senses": map[string]any{"special_senses": []any{
			map[string]any{"name": "Low-Light Vision", "subtype": "ability"},
		}},
		"defense": map[string]any{
			"automatic_abilities": []any{
				map[string]any{"name": "Stench", "traits": []any{map[string]any{"name": "Aura"}, map[string]any{"name": "Olfactory"}}},
				map[string]any{"name": "Ferocity"},
			},
			"hitpoints": []any{map[string]any{"automatic_abilities": []any{}}},
		},
		"interaction_abilities": []any{map[string]any{"name": "Deep Breath"}},
		"offense": map[string]any{"offensive_actions": []any{
			map[string]any{"ability": map[string]any{"name": "Putrid Plague", "traits": []any{map[string]any{"name": "Disease"}}}},
			map[string]any{"ability": map[string]any{"name": "Swallow Whole"}},
			map[string]any{"ability": map[string]any{"name": "Pack Attack"}},
		}},
	}
	for k, v := range extra {
		sb[k] = v
	}
	return sb
}

func trait(name string, classes ...any) map[string]any {
	return map[string]any{"name": name, "classes": classes}
}

func names(arr any) []string {
	var out []string
	for _, a := range gslice(arr) {
		out = append(out, abilityName(abilityCore(a)))
	}
	return out
}

func TestStripUndead(t *testing.T) {
	baseTraits := []any{trait("Medium", "size"), trait("Human", "monsters"), trait("Humanoid", "creature_type")}
	for _, tc := range []struct {
		name     string
		added    []string
		wantOff  []string
		wantTrts []string
	}{
		// Zombie: Swallow Whole stays (only skeletons lack a gut).
		{"zombie", []string{"Undead", "Zombie"}, []string{"Swallow Whole", "Pack Attack", "Ghoul Fever"}, []string{"Medium", "Human", "Humanoid", "Undead", "Zombie"}},
		{"skeleton", []string{"Undead", "Skeleton"}, []string{"Pack Attack", "Ghoul Fever"}, []string{"Medium", "Human", "Humanoid", "Undead", "Skeleton"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			base := stripFixture(baseTraits, nil)
			result := deepCopy(base).(map[string]any)
			ct := result["creature_type"].(map[string]any)
			for _, a := range tc.added {
				ct["traits"] = append(gslice(ct["traits"]), trait(a, "creature_type"))
			}
			// Template-granted disease ability: never stripped.
			off := result["offense"].(map[string]any)
			off["offensive_actions"] = append(gslice(off["offensive_actions"]),
				map[string]any{"ability": map[string]any{"name": "Ghoul Fever", "traits": []any{map[string]any{"name": "Disease"}}}})

			if !isUndeadTransform(base, result) {
				t.Fatal("want undead transform")
			}
			stripUndead(base, result)

			if got := names(ct["traits"]); !reflect.DeepEqual(got, tc.wantTrts) {
				t.Errorf("traits = %v, want %v (the creature keeps its own type)", got, tc.wantTrts)
			}
			if got := ct["creature_types"]; !reflect.DeepEqual(got, []any{"Human", "Humanoid"}) {
				t.Errorf("creature_types = %v", got)
			}
			if got := names(off["offensive_actions"]); !reflect.DeepEqual(got, tc.wantOff) {
				t.Errorf("offensive = %v, want %v", got, tc.wantOff)
			}
			def := result["defense"].(map[string]any)
			if got := names(def["automatic_abilities"]); !reflect.DeepEqual(got, []string{"Ferocity"}) {
				t.Errorf("automatic = %v (Stench goes, Ferocity is a space cut and stays)", got)
			}
			if got := names(result["interaction_abilities"]); len(got) != 0 {
				t.Errorf("interaction = %v (Deep Breath goes)", got)
			}
			if got := names(result["senses"].(map[string]any)["special_senses"]); !reflect.DeepEqual(got, []string{"Low-Light Vision"}) {
				t.Errorf("senses = %v (low-light vision is kept)", got)
			}
		})
	}

	// An already-undead base (e.g. Elite on a skeleton) is not a transform.
	undeadBase := stripFixture([]any{trait("Undead", "creature_type")}, nil)
	if isUndeadTransform(undeadBase, deepCopy(undeadBase).(map[string]any)) {
		t.Error("undead base: want no transform")
	}
}

// The standing rules fail when a listed name no longer fits.
func TestGoldenStandingRulesStale(t *testing.T) {
	facts := func(abil string) goldenFacts {
		return goldenFacts{sets: map[string]string{"abilities": abil}, numbers: map[string]float64{}}
	}
	ok := goldenCase{Trimmed: map[string][]string{"abilities": {"ferocity"}}, VariantAuthored: map[string][]string{"abilities": {"rib skewer"}}}
	got, want := facts("ferocity, melee"), facts("melee, rib skewer")
	if p := applyStandingRules(got, want, ok); len(p) != 0 || got.sets["abilities"] != want.sets["abilities"] {
		t.Errorf("fitting rules: problems %v, got %q want %q", p, got.sets["abilities"], want.sets["abilities"])
	}
	// Published now has ferocity (no longer trimmed); engine now has rib skewer.
	if p := applyStandingRules(facts("ferocity, melee, rib skewer"), facts("ferocity, melee, rib skewer"), ok); len(p) != 2 {
		t.Errorf("stale rules: want 2 problems, got %v", p)
	}
}
