package template

import (
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"math"
	"regexp"
	"slices"
)

// levelValueKey marks an item whose number print makes equal to the creature's level, half of it or twice it
// (6vuhg): {"times": 0.5|1|2, "minimum": N} beside its "value". add_item works the value out, and it follows
// every later level change. It moves by the difference, so a GM's own bonus on it stays.
const levelValueKey = "level_value"

type levelValue struct {
	times, minimum float64
	hasMinimum     bool
}

func readLevelValue(m map[string]any) (levelValue, error) {
	mark, _ := m[levelValueKey].(map[string]any)
	var lv levelValue
	lv.times, _ = toFloat64(mark["times"])
	if lv.times != 0.5 && lv.times != 1 && lv.times != 2 {
		return lv, fmt.Errorf("level_value on %q: times must be 0.5, 1 or 2: %v", abilityName(m), m[levelValueKey])
	}
	if v, ok := mark["minimum"]; ok {
		if lv.minimum, lv.hasMinimum = toFloat64(v); !lv.hasMinimum {
			return lv, fmt.Errorf("level_value on %q: minimum is not a number: %v", abilityName(m), v)
		}
	}
	return lv, nil
}

// at is the number at a level, never below the minimum, which is 0 when absent.
func (lv levelValue) at(level float64) float64 {
	return max(lv.minimum, math.Floor(lv.times*level))
}

func isMarked(m map[string]any) bool { _, ok := m[levelValueKey]; return ok }

// eachMarked calls fn on every marked item in v.
func eachMarked(v any, fn func(map[string]any)) {
	switch v := v.(type) {
	case []any:
		for _, el := range v {
			eachMarked(el, fn)
		}
	case map[string]any:
		if isMarked(v) {
			fn(v)
		}
		for _, el := range v {
			eachMarked(el, fn)
		}
	}
}

// checkLevelValues fails a change on a bad mark in what it adds, before anything in it applies (as checkRemovals
// does).
func checkLevelValues(effects []Effect, pool, sections []any) error {
	var errs []error
	for _, eff := range effects {
		eachMarked(addedItems(eff, pool, sections), func(m map[string]any) { errs = append(errs, checkMark(m, eff)) })
	}
	return errors.Join(errs...)
}

func addedItems(eff Effect, pool, sections []any) []any {
	switch eff.Operation {
	case "add_item":
		return []any{eff.Item}
	case "add_items":
		byTarget, _ := collectPoolItems(eff, pool, sections) // applying it reports the error
		return slices.Concat(slices.Collect(maps.Values(byTarget))...)
	}
	return nil
}

// checkMark checks a marked item that eff adds. Only an add_item's own item has its value worked out, so any other
// needs one.
func checkMark(m map[string]any, eff Effect) error {
	if _, err := readLevelValue(m); err != nil {
		return err
	}
	if eff.Operation == "add_item" && sameMap(m, eff.Item) {
		if _, ok := m["value"]; ok || eff.ValueFrom != "" {
			return fmt.Errorf("level_value on %q: it can't also have a value or value_from", abilityName(m))
		}
		return nil
	}
	if _, ok := numericItemValue(m); !ok {
		return fmt.Errorf("level_value on %q: it has no value", abilityName(m))
	}
	return nil
}

func takesLevelValue(eff Effect) bool { return eff.Operation == "add_item" && isMarked(eff.ItemMap()) }

// withLevelValue is withComputedValue for a marked item. On a creature with no level the value is the minimum, or, if
// the mark has none, the effect is skipped.
func withLevelValue(statBlock map[string]any, eff Effect) (Effect, bool, error) {
	lv, err := readLevelValue(eff.ItemMap())
	if err != nil {
		return eff, false, err
	}
	value := lv.minimum
	if level, ok := creatureLevel(statBlock); ok {
		value = lv.at(level)
	} else if !lv.hasMinimum {
		return eff, true, nil
	}
	item := maps.Clone(eff.ItemMap())
	item["value"] = value
	eff.Item = item
	return eff, false, nil
}

func creatureLevel(statBlock map[string]any) (float64, bool) {
	ct, _ := statBlock["creature_type"].(map[string]any)
	return toFloat64(ct["level"])
}

// moveLevelValues moves every marked item's value, and the numbers in its own display text, from the old level to
// the creature's current one. The options in an embedded family aren't on the creature, so they stay.
func moveLevelValues(statBlock map[string]any, from float64, hadLevel bool) {
	to, ok := creatureLevel(statBlock)
	if !ok || !hadLevel || from == to {
		return
	}
	onCreature := maps.Clone(statBlock)
	if ct, ok := statBlock["creature_type"].(map[string]any); ok {
		ct = maps.Clone(ct)
		delete(ct, "family")
		onCreature["creature_type"] = ct
	}
	eachMarked(onCreature, func(m map[string]any) { moveLevelValue(m, from, to) })
}

func moveLevelValue(m map[string]any, from, to float64) {
	lv, err := readLevelValue(m)
	old, isNumber := numericItemValue(m)
	if err != nil || !isNumber {
		slog.Warn("bad level_value on the creature, left alone", "item", abilityName(m), "err", err)
		return
	}
	moved := old + lv.at(to) - lv.at(from)
	if moved == old {
		return
	}
	m["value"] = moved
	for key := range displayTextKeys {
		if s, ok := m[key].(string); ok {
			m[key] = moveMarkedNumber(s, formatNum(old), formatNum(moved))
		}
	}
}

// moveMarkedNumber writes now for old in a marked item's own text, except where an equal number is something else's
// (jkjej): a distance, a duration, dice, an ordinal, a level, a percentage, a DC (a flat check's too), an AC, or part of
// a longer number ("6.5", "6,000"). 521-engine's pf2e/level.js has the same patterns.
func moveMarkedNumber(s, old, now string) string {
	return rewriteNumbers(s, []string{old}, func(_, before, after string) (string, bool) {
		other := otherBefore.MatchString(before) || otherAfter.MatchString(after) || dcLead.MatchString(before)
		return now, !other
	})
}

var (
	otherBefore = regexp.MustCompile(`(?i)(?:\d[.,]|\dd|\bd|\b(?:levels?|AC) )$`)
	otherAfter  = regexp.MustCompile(`(?i)^(?:[.,]\d|d\d|%|(?:st|nd|rd|th)\b|(?:(?: (?:to|or) |[-–/])\d+)*[ -](?:f(?:oo|ee)?t|miles?|squares?|rounds?|turns?|seconds?|minutes?|hours?|days?|weeks?|months?|years?)\b)`)
)

// mergeMarked merges item into el, an entry it matches, when either has a mark; it reports whether it did. el
// takes the higher value and the mark, whose minimum rises to the unmarked one's value: a printed 7 that meets a
// marked 6 stays 7, and becomes 8 at level 8. Of two marks, the higher value's stays.
func mergeMarked(el, item map[string]any) bool {
	had, okHad := numericItemValue(el)
	added, okAdded := numericItemValue(item)
	if !okHad || !okAdded {
		return false
	}
	elMark, elErr := readLevelValue(el)
	itemMark, itemErr := readLevelValue(item)
	switch {
	case elErr != nil && itemErr != nil: // no mark, or only a bad one on the creature
		return false
	case elErr == nil && itemErr == nil:
		if added > had {
			el[levelValueKey] = deepCopy(item[levelValueKey])
		}
	case elErr == nil:
		el[levelValueKey] = map[string]any{"times": elMark.times, "minimum": max(elMark.minimum, added)}
	default:
		el[levelValueKey] = map[string]any{"times": itemMark.times, "minimum": max(itemMark.minimum, had)}
	}
	el["value"] = max(had, added)
	return true
}
