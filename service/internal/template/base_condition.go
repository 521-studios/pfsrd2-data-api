package template

import (
	"strings"
	"sync"
)

// baseHasNoDC is a condition term: the creature, as the template received it, has no DC in any of its saves (mot5).
// Every other term reads the stat block as the changes so far have left it.
const baseHasNoDC = "base_has_no_dc"

// settleBaseTerms returns changes with every base_has_no_dc replaced by its answer for statBlock, which no change
// may have touched yet. changes itself stays as it is: it's what clients are shown.
func settleBaseTerms(changes []Change, statBlock map[string]any) []Change {
	answer := sync.OnceValue(func() string {
		if hasSaveDC(statBlock) {
			return "1 == 0"
		}
		return "1 == 1"
	})
	settled := make([]Change, len(changes))
	for i, change := range changes {
		effects := make([]Effect, len(change.Effects))
		for j, eff := range change.Effects {
			eff.Conditional = settleCondition(eff.Conditional, answer)
			if eff.Selection != nil {
				eff.Selection = deepCopy(eff.Selection).(map[string]any)
				settleIn(eff.Selection, answer)
			}
			effects[j] = eff
		}
		change.Effects = effects
		settled[i] = change
	}
	return settled
}

func settleCondition(cond string, answer func() string) string {
	if !strings.Contains(cond, baseHasNoDC) {
		return cond
	}
	terms := strings.Split(cond, "&&")
	for i, term := range terms {
		if strings.TrimSpace(term) == baseHasNoDC {
			terms[i] = answer()
		}
	}
	return strings.Join(terms, "&&")
}

// settleIn settles the conditions of the effects a selection's options hold.
func settleIn(v any, answer func() string) {
	switch v := v.(type) {
	case []any:
		for _, x := range v {
			settleIn(x, answer)
		}
	case map[string]any:
		if cond, ok := v["conditional"].(string); ok {
			v["conditional"] = settleCondition(cond, answer)
		}
		for _, x := range v {
			settleIn(x, answer)
		}
	}
}

// hasSaveDC reports whether any save of the creature's abilities or spells has a DC. Neither knowledge DCs nor its
// family's text count.
func hasSaveDC(statBlock map[string]any) bool {
	for _, path := range []string{
		"$.offense.offensive_actions[*].ability.saving_throw",
		"$.offense.offensive_actions[*].spells.saving_throw",
		"$.defense.automatic_abilities[*].saving_throw",
		"$.defense.reactive_abilities[*].saving_throw",
		"$.interaction_abilities[*].saving_throw",
	} {
		found, _ := resolvePath(statBlock, path) // these paths are all well formed
		for _, rv := range found {
			if anySaveDC(rv.Get()) {
				return true
			}
		}
	}
	return false
}

// anySaveDC is for an ability's list of saves or a spell list's one. A flat check's DC is fixed, not the creature's.
func anySaveDC(saves any) bool {
	if list, ok := saves.([]any); ok {
		for _, save := range list {
			if anySaveDC(save) {
				return true
			}
		}
		return false
	}
	save, _ := saves.(map[string]any)
	_, ok := toFloat64(save["dc"])
	return ok && !isFlatCheck(save)
}
