package template

import (
	"fmt"
	"slices"
	"strings"
)

var (
	ethics = []string{"Lawful", "Neutral", "Chaotic"}
	morals = []string{"Good", "Neutral", "Evil"}
)

// applySetMoralAxis is a legacy template's "it becomes evil" (3shq): the alignment's
// moral word becomes eff.Value (NG→NE, N→NE), and the alignment traits and
// creature_types follow. eff.Item is the value's trait. An alignment that isn't
// one of the nine ("Any") stays as it is.
func applySetMoralAxis(statBlock map[string]any, rv ResolvedValue, eff Effect) error {
	value, _ := eff.Value.(string)
	if !slices.Contains(morals, value) {
		return fmt.Errorf("set_moral_axis value is not Good, Neutral or Evil: %v", eff.Value)
	}
	item := eff.ItemMap()
	if item["name"] != value {
		return fmt.Errorf("set_moral_axis item is not the %s trait", value)
	}
	ethic, moral := splitAlignment(rv.Get())
	if moral == "" || moral == value {
		return nil
	}
	words := []string{ethic, value}
	if ethic == value {
		words = words[:1] // Neutral, not Neutral Neutral
	}
	rv.Set(strings.Join(words, " "))

	ct, _ := statBlock["creature_type"].(map[string]any)
	if traits, ok := ct["traits"].([]any); ok {
		ct["traits"] = realignTraits(traits, words, item)
	}
	types := gslice(ct["creature_types"])
	for i, t := range types {
		if t == moral {
			types[i] = value
		}
	}
	return nil
}

// splitAlignment returns an alignment's two words ("Neutral" is both), or two
// empty strings when it isn't one of the nine.
func splitAlignment(alignment any) (ethic, moral string) {
	s, _ := alignment.(string)
	if s == "Neutral" {
		return s, s
	}
	ethic, moral, _ = strings.Cut(s, " ")
	if !slices.Contains(ethics, ethic) || !slices.Contains(morals, moral) {
		return "", ""
	}
	return ethic, moral
}

// realignTraits puts one alignment trait per word where the first one was, or at
// the front. A word keeps its trait; only item's word can get a new one, so an
// ethic word that had no trait (an edited creature) still has none.
func realignTraits(traits []any, words []string, item map[string]any) []any {
	var old, kept []any
	first := 0
	for i, t := range traits {
		m, _ := t.(map[string]any)
		if !slices.Contains(gslice(m["classes"]), any("alignment")) {
			kept = append(kept, t)
			continue
		}
		if len(old) == 0 {
			first = i
		}
		old = append(old, t)
	}
	var aligned []any
	for _, w := range words {
		if i := slices.IndexFunc(old, func(t any) bool { return traitName(t) == w }); i >= 0 {
			aligned = append(aligned, old[i])
		} else if w == item["name"] {
			aligned = append(aligned, deepCopy(item))
		}
	}
	return slices.Insert(kept, first, aligned...)
}
