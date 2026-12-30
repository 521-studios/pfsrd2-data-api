package template

import (
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"math"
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
// does). Only an add_item's own item has its value worked out, so any other marked item needs one.
func checkLevelValues(effects []Effect, pool, sections []any) error {
	var errs []error
	for _, eff := range effects {
		added := map[string][]any{}
		switch eff.Operation {
		case "add_item":
			added[""] = []any{eff.Item}
		case "add_items":
			added, _ = collectPoolItems(eff, pool, sections) // applying it reports the error
		}
		for _, items := range added {
			eachMarked(items, func(m map[string]any) {
				_, err := readLevelValue(m)
				_, hasValue := m["value"]
				_, isNumber := numericItemValue(m)
				computed := eff.Operation == "add_item" && sameMap(m, eff.Item)
				switch {
				case err != nil:
				case computed && (hasValue || eff.ValueFrom != ""):
					err = fmt.Errorf("level_value on %q: it can't also have a value or value_from", abilityName(m))
				case !computed && !isNumber:
					err = fmt.Errorf("level_value on %q: it has no value", abilityName(m))
				}
				errs = append(errs, err)
			})
		}
	}
	return errors.Join(errs...)
}

// levelValueOf is a marked item's value on this creature. One with no level gets the minimum, or, if the mark
// has none, nothing.
func levelValueOf(statBlock, item map[string]any) (value float64, ok bool, err error) {
	lv, err := readLevelValue(item)
	if err != nil {
		return 0, false, err
	}
	if level, ok := creatureLevel(statBlock); ok {
		return lv.at(level), true, nil
	}
	return lv.minimum, lv.hasMinimum, nil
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
	var texts textBatch
	move := func(m map[string]any) { moveLevelValue(m, from, to, &texts) }
	onCreature := maps.Clone(statBlock)
	if ct, ok := statBlock["creature_type"].(map[string]any); ok {
		ct = maps.Clone(ct)
		delete(ct, "family")
		onCreature["creature_type"] = ct
	}
	eachMarked(onCreature, move)
	texts.flush()
}

func moveLevelValue(m map[string]any, from, to float64, texts *textBatch) {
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
	for key := range m {
		if displayTextKeys[key] {
			texts.queue(m, key, formatNum(old), formatNum(moved))
		}
	}
}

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
