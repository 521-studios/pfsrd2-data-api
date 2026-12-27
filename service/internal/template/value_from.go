package template

import (
	"errors"
	"fmt"
	"math"
	"strings"
)

// ErrValueFromPath marks value_from failures caused by the creature lacking
// the referenced data (a swim-only creature has no walk speed). Callers skip
// these silently; every unmarked value_from error is a malformed template
// expression and must propagate.
var ErrValueFromPath = errors.New("value_from path unavailable")

// ErrValueFromShape marks failures where the path resolved but the values
// have the wrong shape (non-numeric where a number is required). These are
// template/schema mismatches, not per-creature gaps — callers skip them but
// warn loudly. Known producers (the attack.damage | min expressions in
// dwarf/kholo/ratfolk/vampire) are tracked for data fixes; once the corpus
// is clean this class should become a hard error.
var ErrValueFromShape = errors.New("value_from values have wrong shape")

// evaluateValueFrom resolves a value_from expression against the stat_block.
// Supported forms:
//
//	$.path[*].field | max          — maximum of all resolved values
//	$.path[*].field | min          — minimum of all resolved values
//	$.path[*].field | max / 2      — aggregate, then divide (5-foot floor)
//	$.path[?(@.x=='y')].field / 2 — single value divided by 2 (5-foot floor)
//	$.path | high_for_level        — lookup from a table by the creature's level
//	$.path | dc_for_level + 2      — any of the piped forms, plus or minus N
//
// levelOffset shifts the level a *_for_level operator looks up. The minimum
// applies to every numeric result, last. Divisions floor to the nearest
// 5 feet — the PF2 halved-Speed convention, and both division consumers are
// speeds.
func evaluateValueFrom(statBlock map[string]any, expr string, minimum, levelOffset *float64) (any, error) {
	expr = strings.TrimSpace(expr)

	// Split on pipe or division operator
	if idx := strings.LastIndex(expr, " | "); idx >= 0 {
		num, err := evaluatePiped(statBlock, strings.TrimSpace(expr[:idx]), strings.TrimSpace(expr[idx+3:]), levelOffset)
		if err != nil {
			return nil, err
		}
		return applyMinimum(num, minimum), nil
	}
	if err := noLevelOffset(levelOffset); err != nil {
		return nil, err
	}

	if idx := strings.LastIndex(expr, " / "); idx >= 0 {
		num, err := evaluateDivided(statBlock, strings.TrimSpace(expr[:idx]), strings.TrimSpace(expr[idx+3:]))
		if err != nil {
			return nil, err
		}
		return applyMinimum(num, minimum), nil
	}

	// Plain path — resolve single value
	val, ok := resolveScalar(statBlock, expr)
	if !ok {
		return nil, fmt.Errorf("%w: %s", ErrValueFromPath, expr)
	}
	if num, numOk := toFloat64(val); numOk {
		return applyMinimum(num, minimum), nil
	}
	return val, nil
}

var errLevelOffset = errors.New("level_offset needs a value_from with a *_for_level operator")

// noLevelOffset is the error for a level_offset where no level is looked up.
func noLevelOffset(levelOffset *float64) error {
	if levelOffset != nil {
		return errLevelOffset
	}
	return nil
}

// evaluateDivided divides the one value at path.
func evaluateDivided(statBlock map[string]any, path, by string) (float64, error) {
	divisor, ok := toFloat64(parseRHS(by))
	if !ok || divisor == 0 {
		return 0, fmt.Errorf("invalid divisor in value_from: %s", by)
	}
	val, err := resolveSingleNumeric(statBlock, path)
	return divideToFive(val, divisor), err
}

// evaluatePiped evaluates what follows the pipe: "op", "op / N", "op + N" or "op - N".
func evaluatePiped(statBlock map[string]any, path, op string, levelOffset *float64) (float64, error) {
	op, plus, err := splitPlus(op)
	if err != nil {
		return 0, err
	}
	// "max / 2" — aggregate then divide (sandbound: half the fastest speed)
	name, by, divides := strings.Cut(op, " / ")
	if !divides {
		num, err := evaluateAggregateOp(statBlock, path, op, levelOffset)
		return num + plus, err
	}
	divisor, ok := toFloat64(parseRHS(by))
	if !ok || divisor == 0 {
		return 0, fmt.Errorf("invalid divisor in value_from: %s", op)
	}
	num, err := evaluateAggregateOp(statBlock, path, strings.TrimSpace(name), levelOffset)
	return divideToFive(num, divisor), err
}

// splitPlus splits "op + N" or "op - N" into the operator and the signed N, 0 when there is none.
func splitPlus(op string) (string, float64, error) {
	name, rest, ok := strings.Cut(op, " ")
	rest = strings.TrimSpace(rest)
	if !ok || !strings.ContainsAny(rest, "+-") {
		return op, 0, nil
	}
	n, isNum := toFloat64(parseRHS(strings.TrimSpace(rest[1:])))
	if !isNum || n < 0 || strings.Contains(rest, "/") || (rest[0] != '+' && rest[0] != '-') {
		return "", 0, fmt.Errorf("invalid offset in value_from: %s", op)
	}
	if rest[0] == '-' {
		n = -n
	}
	return name, n, nil
}

// divideToFive divides and rounds down to the nearest 5 feet — the PF2
// halved-Speed convention (both division consumers are speeds).
func divideToFive(num, divisor float64) float64 {
	return math.Floor(num/divisor/5) * 5
}

// applyMinimum clamps a numeric result up to the effect's minimum.
func applyMinimum(v float64, minimum *float64) float64 {
	if minimum != nil && v < *minimum {
		return *minimum
	}
	return v
}

// applyMaximum clamps a numeric result down to the effect's maximum. Mirrors
// applyMinimum; used by the adjustment operation for reinforcing-rune caps
// (e.g. "Hardness increases by 3" capped at 8).
func applyMaximum(v float64, maximum *float64) float64 {
	if maximum != nil && v > *maximum {
		return *maximum
	}
	return v
}

// levelTable is a column looked up by level, clamped to the levels the table covers.
type levelTable struct {
	byLevel   map[int]float64
	low, high int
	plus      float64
}

var levelTables = map[string]levelTable{
	"high_for_level":                 {highSkill, -1, 24, 0},
	"extreme_for_level":              {extremeSkill, -1, 24, 0},
	"high_spell_dc_for_level":        {highSpellDC, -1, 24, 0},
	"extreme_spell_dc_for_level":     {extremeSpellDC, -1, 24, 0},
	"moderate_spell_dc_for_level":    {moderateSpellDC, -1, 24, 0},
	"high_spell_attack_for_level":    {highSpellDC, -1, 24, -spellAttackBelowDC},
	"extreme_spell_attack_for_level": {extremeSpellDC, -1, 24, -spellAttackBelowDC},
	// The book's DCs by Level start at 0, so level -1 takes level 0's.
	"dc_for_level": {levelDC, 0, 25, 0},
}

func evaluateAggregateOp(statBlock map[string]any, path, op string, levelOffset *float64) (float64, error) {
	if table, ok := levelTables[op]; ok {
		return table.lookUp(statBlock, op, levelOffset)
	}
	if err := noLevelOffset(levelOffset); err != nil {
		return 0, err
	}
	switch op {
	case "max":
		return resolveAggregate(statBlock, path, math.Max)
	case "min":
		return resolveAggregate(statBlock, path, math.Min)
	default:
		return 0, fmt.Errorf("unknown value_from operator: %s", op)
	}
}

func resolveAggregate(statBlock map[string]any, path string, fn func(float64, float64) float64) (float64, error) {
	resolved, err := resolvePath(statBlock, path)
	if err != nil {
		return 0, fmt.Errorf("resolve %q: %w", path, err)
	}
	if len(resolved) == 0 {
		return 0, fmt.Errorf("%w: no values at %q", ErrValueFromPath, path)
	}

	first := true
	var result float64
	for _, rv := range resolved {
		v, ok := toFloat64(rv.Get())
		if !ok {
			continue
		}
		if first {
			result = v
			first = false
		} else {
			result = fn(result, v)
		}
	}
	if first {
		return 0, fmt.Errorf("%w: no numeric values at %q", ErrValueFromShape, path)
	}
	return result, nil
}

func resolveSingleNumeric(statBlock map[string]any, path string) (float64, error) {
	resolved, err := resolvePath(statBlock, path)
	if err != nil {
		return 0, fmt.Errorf("resolve %q: %w", path, err)
	}
	if len(resolved) == 0 {
		return 0, fmt.Errorf("%w: no value at %q", ErrValueFromPath, path)
	}
	v, ok := toFloat64(resolved[0].Get())
	if !ok {
		return 0, fmt.Errorf("%w: non-numeric value at %q", ErrValueFromShape, path)
	}
	return v, nil
}

// PF2e building rules, skills table (GM Core p.116 / AoN Rules 2874), by
// creature level. Corrupt uses HIGH; the mythic roles' "extreme skill value
// for a creature of its level" (War of Immortals) use EXTREME. Mixing the two
// once gave Corrupt on a level-10 creature +25 instead of +22.
var highSkill = map[int]float64{
	-1: 5, 0: 6, 1: 7, 2: 8, 3: 10, 4: 12, 5: 13,
	6: 15, 7: 17, 8: 18, 9: 20, 10: 22, 11: 23, 12: 25,
	13: 27, 14: 28, 15: 30, 16: 32, 17: 33, 18: 35,
	19: 37, 20: 38, 21: 40, 22: 42, 23: 43, 24: 45,
}

var extremeSkill = map[int]float64{
	-1: 8, 0: 9, 1: 10, 2: 11, 3: 13, 4: 15, 5: 16,
	6: 18, 7: 20, 8: 21, 9: 23, 10: 25, 11: 26, 12: 28,
	13: 30, 14: 31, 15: 33, 16: 35, 17: 36, 18: 38,
	19: 40, 20: 41, 21: 43, 22: 45, 23: 46, 24: 48,
}

// PF2e building rules, spell DC and spell attack table (GM Core / AoN Rules
// 1020), by creature level. Devastating Magic (mythic caster) uses HIGH, or
// EXTREME from 11th level. Every row's attack bonus is its DC minus 8.
var highSpellDC = map[int]float64{
	-1: 16, 0: 16, 1: 17, 2: 18, 3: 20, 4: 21, 5: 22,
	6: 24, 7: 25, 8: 26, 9: 28, 10: 29, 11: 30, 12: 32,
	13: 33, 14: 34, 15: 36, 16: 37, 17: 38, 18: 40,
	19: 41, 20: 42, 21: 44, 22: 45, 23: 46, 24: 48,
}

var extremeSpellDC = map[int]float64{
	-1: 19, 0: 19, 1: 20, 2: 22, 3: 23, 4: 25, 5: 26,
	6: 27, 7: 29, 8: 30, 9: 32, 10: 33, 11: 34, 12: 36,
	13: 37, 14: 39, 15: 40, 16: 41, 17: 43, 18: 44,
	19: 46, 20: 47, 21: 48, 22: 50, 23: 51, 24: 52,
}

var moderateSpellDC = map[int]float64{
	-1: 13, 0: 13, 1: 14, 2: 15, 3: 17, 4: 18, 5: 19,
	6: 21, 7: 22, 8: 23, 9: 25, 10: 26, 11: 27, 12: 29,
	13: 30, 14: 31, 15: 33, 16: 34, 17: 35, 18: 37,
	19: 38, 20: 39, 21: 41, 22: 42, 23: 43, 24: 45,
}

const spellAttackBelowDC = 8

// lookUp finds the creature's level, as it is when the effect runs, plus levelOffset. The value_from path is
// unused: these operators always derive from level.
func (t levelTable) lookUp(statBlock map[string]any, op string, levelOffset *float64) (float64, error) {
	offset := 0
	if levelOffset != nil {
		offset = int(*levelOffset)
		if float64(offset) != *levelOffset {
			return 0, fmt.Errorf("level_offset must be a whole number, got %v", *levelOffset)
		}
	}
	level, ok := resolveScalar(statBlock, "$.creature_type.level")
	if !ok {
		return 0, fmt.Errorf("%w: no creature level for %s", ErrValueFromPath, op)
	}
	lvl, ok := toFloat64(level)
	if !ok {
		return 0, fmt.Errorf("%w: creature level is not numeric (%T: %v)", ErrValueFromShape, level, level)
	}
	return t.byLevel[max(t.low, min(t.high, int(lvl)+offset))] + t.plus, nil
}
