package template

import (
	"maps"
	"slices"
)

// MissingRemoval is a picked option's remove_item that found nothing to remove:
// the creature lacks the ability the option replaces (a2cw). The option's other
// effects still applied; the client warns the GM.
type MissingRemoval struct {
	SelectionID string `json:"selection_id"`
	OptionIndex int    `json:"option_index"`
	Name        string `json:"name"`
	Target      string `json:"target"`
}

// missingRemoval is eff's report if it's an option's removal: one for each name it
// wouldn't find on the creature as it is now. The client's own effects
// aren't reported.
func missingRemoval(statBlock map[string]any, selectionID string, eff Effect) []MissingRemoval {
	if eff.Option == nil {
		return nil
	}
	var out []MissingRemoval
	for _, name := range namesMissing(statBlock, eff) {
		out = append(out, MissingRemoval{SelectionID: selectionID, OptionIndex: *eff.Option, Name: name, Target: eff.Target})
	}
	return out
}

// namesMissing is the names a remove_item wouldn't find, nil for any other effect. A
// false conditional isn't missing; a target that resolves to nothing, or to no
// array, is. With several lists (a wildcard) it's missing only if none of those
// its conditional holds for has the name.
func namesMissing(statBlock map[string]any, eff Effect) []string {
	if eff.Operation != "remove_item" {
		return nil
	}
	names, err := removalNames(eff)
	if err != nil {
		return nil // picking the option fails on it
	}
	wildcard := containsWildcard(eff.Target)
	if !wildcard && !evaluateConditional(statBlock, eff.Conditional, -1) {
		return nil
	}
	resolved, err := resolvePath(statBlock, eff.Target)
	if err != nil {
		return nil // not a readable target: picking the option fails on it
	}
	lists := slices.DeleteFunc(slices.Clone(resolved), func(rv ResolvedValue) bool {
		return wildcard && !evaluateConditional(statBlock, eff.Conditional, rv.ArrayIndex)
	})
	if len(resolved) > 0 && len(lists) == 0 {
		return nil
	}
	return slices.DeleteFunc(slices.Clone(names), func(name string) bool {
		return slices.ContainsFunc(lists, func(rv ResolvedValue) bool { return listHasName(rv.Get(), name) })
	})
}

// listHasName matches names as applyRemoveItem does: exactly.
func listHasName(list any, name string) bool {
	return slices.ContainsFunc(gslice(list), func(elem any) bool {
		if m, ok := elem.(map[string]any); ok {
			elem = m["name"]
		}
		return elem == any(name)
	})
}

// markMissing returns the selection with "missing": [names] on each option whose
// removals would find nothing, so the picker can warn before the pick. It marks
// copies: the template's own document is left alone. settled is eff after settleBaseTerms.
func markMissing(statBlock map[string]any, eff, settled Effect) map[string]any {
	opts, live := gslice(eff.Selection["options"]), gslice(settled.Selection["options"])
	var marked []any
	for i, opt := range opts {
		names := missingNames(statBlock, live[i], eff.Target)
		if len(names) == 0 {
			continue
		}
		if marked == nil {
			marked = slices.Clone(opts)
		}
		m := maps.Clone(opt.(map[string]any)) // only an object has removals
		m["missing"] = names
		marked[i] = m
	}
	if marked == nil {
		return eff.Selection
	}
	sel := maps.Clone(eff.Selection)
	sel["options"] = marked
	return sel
}

// missingNames is what an option's removals would miss, in effect order, once
// each. An option that doesn't parse has none; picking it is what fails.
func missingNames(statBlock map[string]any, opt any, target string) []string {
	effects, err := effectsFromOption(opt, target)
	if err != nil {
		return nil
	}
	var names []string
	for _, e := range effects {
		for _, name := range namesMissing(statBlock, e) {
			if !slices.Contains(names, name) {
				names = append(names, name)
			}
		}
	}
	return names
}
