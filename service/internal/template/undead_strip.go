package template

import (
	"encoding/json"
	"fmt"
	"strings"
)

// Undead strip (kdmm). Devon's rule: an undead template replaces the base's
// creature type and removes what can't work without a living body; anything
// else the published blocks omit is a space cut, which we keep. Applies when
// the template turns a living creature undead. It runs last, after
// selections, so a chosen Mindless is already on the creature.
//
// Stripped, from the BASE creature only (template-granted abilities such as
// Ghoul Fever are never touched):
//   - traits classed creature_type (humanoid, animal, giant, …), plus the
//     matching creature_types entries. Ancestry traits stay (Devon).
//   - abilities with the disease trait (Putrid Plague)
//   - olfactory auras (Stench)
//   - breath abilities: Deep Breath, Hold Breath
//   - Swallow Whole, on skeletons only (no gut)
const undeadStripCategory = "undead"

var undeadBreathAbilities = map[string]bool{"deep breath": true, "hold breath": true}

// abilityListPaths are the stat_block arrays that hold abilities.
var abilityListPaths = [][]string{
	{"senses", "special_senses"},
	{"defense", "automatic_abilities"},
	{"defense", "reactive_abilities"},
	{"interaction_abilities"},
	{"offense", "offensive_actions"},
}

func hasTraitNamed(traits []any, name string) bool {
	for _, t := range traits {
		if strings.EqualFold(traitName(t), name) {
			return true
		}
	}
	return false
}

func traitName(t any) string {
	switch v := t.(type) {
	case string:
		return v
	case map[string]any:
		n, _ := v["name"].(string)
		return n
	}
	return ""
}

func creatureTraits(sb map[string]any) []any {
	ct, _ := sb["creature_type"].(map[string]any)
	tr, _ := ct["traits"].([]any)
	return tr
}

// isUndeadTransform reports whether the template made a living base undead.
func isUndeadTransform(base, result map[string]any) bool {
	return !hasTraitNamed(creatureTraits(base), "undead") && hasTraitNamed(creatureTraits(result), "undead")
}

// abilityCore unwraps an offensive_actions entry ({ability: {...}}).
func abilityCore(a any) map[string]any {
	m, _ := a.(map[string]any)
	if inner, ok := m["ability"].(map[string]any); ok {
		return inner
	}
	return m
}

func livingBiologyAbility(a any, skeleton bool) bool {
	m := abilityCore(a)
	if m == nil {
		return false
	}
	name := strings.ToLower(strings.TrimSpace(abilityName(m)))
	traits, _ := m["traits"].([]any)
	switch {
	case hasTraitNamed(traits, "disease"):
		return true
	case hasTraitNamed(traits, "aura") && hasTraitNamed(traits, "olfactory"):
		return true
	case undeadBreathAbilities[name]:
		return true
	case skeleton && name == "swallow whole":
		return true
	}
	return false
}

// eachAbilityList calls fn on every ability array, writing back its result.
func eachAbilityList(sb map[string]any, fn func([]any) []any) {
	for _, p := range abilityListPaths {
		parent := mapAt(sb, p[:len(p)-1])
		rewriteList(parent, p[len(p)-1], fn)
	}
	for _, hp := range gslice(mapAt(sb, []string{"defense"})["hitpoints"]) {
		h, _ := hp.(map[string]any)
		rewriteList(h, "automatic_abilities", fn)
	}
}

func mapAt(m map[string]any, keys []string) map[string]any {
	for _, k := range keys {
		m, _ = m[k].(map[string]any)
	}
	return m
}

func rewriteList(parent map[string]any, key string, fn func([]any) []any) {
	if arr, ok := parent[key].([]any); ok {
		parent[key] = fn(arr)
	}
}

func gslice(v any) []any { s, _ := v.([]any); return s }

// applySelectionsThenStrip applies the chosen selections, then the undead
// strip: last, so a chosen Mindless is already on the creature.
func applySelectionsThenStrip(creature, working, statBlock map[string]any, chosen []SelectionChoice, byID map[string]selectRef, pool, sections []any, resolver SpellResolver, missing *[]MissingRemoval) ([]PatchGroup, []string, error) {
	applied, ids, err := applySelections(working, statBlock, chosen, byID, pool, sections, resolver, missing)
	if err != nil {
		return nil, nil, err
	}
	strip, err := undeadStripPatch(creature, working, statBlock)
	if err != nil {
		return nil, nil, err
	}
	return append(applied, strip...), ids, nil
}

// undeadStripPatch runs stripUndead when the template made a living base
// undead, returning its patch group (none otherwise).
func undeadStripPatch(creature, working, statBlock map[string]any) ([]PatchGroup, error) {
	baseSB, ok := creature["stat_block"].(map[string]any)
	if !ok || !isUndeadTransform(baseSB, statBlock) {
		return nil, nil
	}
	before, err := json.Marshal(working)
	if err != nil {
		return nil, fmt.Errorf("undead strip: marshal before: %w", err)
	}
	stripUndead(baseSB, statBlock)
	after, err := json.Marshal(working)
	if err != nil {
		return nil, fmt.Errorf("undead strip: marshal after: %w", err)
	}
	return DiffPatch(before, after, undeadStripCategory,
		"- Remove the base creature's creature-type traits and abilities that need a living body.")
}

// stripUndead removes, from result, the base's creature-type traits and
// living-biology abilities. base and result are stat blocks.
func stripUndead(base, result map[string]any) {
	stripCreatureTypes(base, result)
	stripLivingAbilities(base, result)
}

func creatureTypeTraitNames(sb map[string]any) map[string]bool {
	out := map[string]bool{}
	for _, t := range creatureTraits(sb) {
		m, _ := t.(map[string]any)
		for _, c := range gslice(m["classes"]) {
			if c == "creature_type" {
				out[strings.ToLower(traitName(t))] = true
			}
		}
	}
	delete(out, "undead")
	return out
}

func stripCreatureTypes(base, result map[string]any) {
	strip := creatureTypeTraitNames(base)
	ct := mapAt(result, []string{"creature_type"})
	for _, key := range []string{"traits", "creature_types"} {
		rewriteList(ct, key, func(arr []any) []any {
			return filterAny(arr, func(t any) bool { return !strip[strings.ToLower(traitName(t))] })
		})
	}
}

func stripLivingAbilities(base, result map[string]any) {
	skeleton := hasTraitNamed(creatureTraits(result), "skeleton")
	gone := map[string]bool{} // base ability names to drop
	eachAbilityList(base, func(arr []any) []any {
		for _, a := range arr {
			if livingBiologyAbility(a, skeleton) {
				gone[strings.ToLower(abilityName(abilityCore(a)))] = true
			}
		}
		return arr
	})
	if len(gone) == 0 {
		return
	}
	eachAbilityList(result, func(arr []any) []any {
		return filterAny(arr, func(a any) bool {
			return !gone[strings.ToLower(abilityName(abilityCore(a)))]
		})
	})
}

func filterAny(arr []any, keep func(any) bool) []any {
	out := arr[:0:0]
	for _, x := range arr {
		if keep(x) {
			out = append(out, x)
		}
	}
	return out
}
