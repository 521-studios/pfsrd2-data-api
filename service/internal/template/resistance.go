package template

import (
	"regexp"
	"slices"
	"strings"
)

// plainException matches a modifier that only narrows a resistance ("except silver"). "except force; double
// resistance vs. non-magical" also widens it and "see Energy Ward" points at an ability, so neither matches.
var plainException = regexp.MustCompile(`^except\b[^;]*$`)

// protection is a resistance or weakness entry as addProtection compares it.
type protection struct {
	name     string
	value    float64
	hasValue bool
	mods     []string // lower-cased and sorted
}

func readProtection(el any) protection {
	m, _ := el.(map[string]any)
	p := protection{name: strings.ToLower(abilityName(m))}
	p.value, p.hasValue = numericItemValue(m)
	mods, _ := m["modifiers"].([]any)
	for _, mod := range mods {
		p.mods = append(p.mods, strings.ToLower(abilityName(mod)))
	}
	slices.Sort(p.mods)
	return p
}

// covers reports whether p leaves o nothing to do: the same damage, at least the value, and either the same
// modifiers or none where all of o's are plain exceptions.
func (p protection) covers(o protection) bool {
	if p.name != o.name || !p.hasValue || !o.hasValue || p.value < o.value {
		return false
	}
	if len(p.mods) == 0 {
		return !slices.ContainsFunc(o.mods, func(m string) bool { return !plainException.MatchString(m) })
	}
	return slices.Equal(p.mods, o.mods)
}

func isProtection(item map[string]any) bool {
	return item["subtype"] == "resistance" || item["subtype"] == "weakness"
}

// addProtection adds a valued resistance or weakness whose name arr already has. Only the highest that applies
// counts (Player Core), and each entry keeps its own modifiers (ovqs): an item something covers changes nothing;
// else it raises the first entry with its modifiers, or joins the end, and every other entry it covers goes.
// When either has a level_value, an entry with its modifiers takes both (mergeMarked) before anything else.
func addProtection(arr []any, item map[string]any, name string) []any {
	added := readProtection(item)
	added.name = strings.ToLower(name)
	had := make([]protection, len(arr))
	for i, el := range arr {
		had[i] = readProtection(el)
	}
	named := func(p protection) bool { return p.name == added.name }
	covering := func(p protection) bool { return p.covers(added) }
	kept := slices.IndexFunc(had, func(p protection) bool { return named(p) && slices.Equal(p.mods, added.mods) })
	if kept >= 0 {
		if el, _ := arr[kept].(map[string]any); mergeMarked(el, item) {
			return dropCovered(arr, had, kept, added.name)
		}
	}
	if !slices.ContainsFunc(had, named) || slices.ContainsFunc(had, covering) {
		return arr // a bare string of the name changes nothing either
	}

	switch {
	case kept < 0:
		kept = len(arr)
		arr, had = append(slices.Clone(arr), deepCopy(item)), append(had, added)
	case !had[kept].hasValue:
		return arr
	default:
		arr[kept].(map[string]any)["value"] = added.value
	}
	return dropCovered(arr, had, kept, added.name)
}

// dropCovered removes the other entries that arr[kept], just added or raised, covers under the name it was added by,
// which an item its effect names lacks.
func dropCovered(arr []any, had []protection, kept int, name string) []any {
	by := readProtection(arr[kept])
	by.name = name
	out := make([]any, 0, len(arr))
	for i, el := range arr {
		if i == kept || !by.covers(had[i]) {
			out = append(out, el)
		}
	}
	return out
}
