package template

import (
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
		parent := sb
		for _, k := range p[:len(p)-1] {
			parent, _ = parent[k].(map[string]any)
		}
		if arr, ok := parent[p[len(p)-1]].([]any); ok && parent != nil {
			parent[p[len(p)-1]] = fn(arr)
		}
	}
	if def, ok := sb["defense"].(map[string]any); ok {
		for _, hp := range gslice(def["hitpoints"]) {
			if h, ok := hp.(map[string]any); ok {
				if arr, ok := h["automatic_abilities"].([]any); ok {
					h["automatic_abilities"] = fn(arr)
				}
			}
		}
	}
}

func gslice(v any) []any { s, _ := v.([]any); return s }

// stripUndead removes, from result, the base's creature-type traits and
// living-biology abilities. base and result are stat blocks.
func stripUndead(base, result map[string]any) {
	skeleton := hasTraitNamed(creatureTraits(result), "skeleton")

	strip := map[string]bool{} // lowercased creature-type trait names
	for _, t := range creatureTraits(base) {
		if m, ok := t.(map[string]any); ok {
			for _, c := range gslice(m["classes"]) {
				if c == "creature_type" {
					strip[strings.ToLower(traitName(t))] = true
				}
			}
		}
	}
	delete(strip, "undead")
	if ct, ok := result["creature_type"].(map[string]any); ok {
		for _, key := range []string{"traits", "creature_types"} {
			if arr, ok := ct[key].([]any); ok {
				ct[key] = filterAny(arr, func(t any) bool { return !strip[strings.ToLower(traitName(t))] })
			}
		}
	}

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
