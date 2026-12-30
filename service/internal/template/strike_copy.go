package template

import (
	"errors"
	"fmt"
	"log/slog"
	"math"
	"regexp"
	"strconv"
	"strings"
)

// What Mana Wastes Mutant needs of add_strike, and increase_reach (e9zx7; Impossible Lands p. 332-333, as
// PFSRD2-Parser-03mm reads it). 521-engine's pf2e/templates.js has the same rules.

// checkStrikeCopy checks add_strike's optional copy ("highest" or "agile") and extra_damage, the damage entries to add
// after the copied one ("plus Grab").
func checkStrikeCopy(cfg map[string]any) error {
	if how, ok := cfg["copy"]; ok && how != "highest" && how != "agile" {
		return fmt.Errorf("add_strike: item.copy is not highest or agile: %v", how)
	}
	raw, ok := cfg["extra_damage"]
	if !ok {
		return nil
	}
	entries, ok := raw.([]any)
	for _, e := range entries {
		_, isMap := e.(map[string]any)
		ok = ok && isMap
	}
	if !ok {
		return errors.New("add_strike: item.extra_damage is not a list of damage entries")
	}
	return nil
}

// strikeSource is the melee Strike add_strike copies: the least damaging; with "highest", the most damaging; with
// "agile", the most damaging agile one or, when none is agile, the most damaging with its damage to be cut.
func strikeSource(actions []any, how any) (source map[string]any, cut bool) {
	higher := func(avg, best float64) bool { return avg > best }
	every := func(map[string]any) bool { return true }
	switch how {
	case "highest":
		return meleeStrike(actions, higher, every), false
	case "agile":
		if agile := meleeStrike(actions, higher, isAgile); agile != nil {
			return agile, false
		}
		return meleeStrike(actions, higher, every), true
	}
	return meleeStrike(actions, func(avg, best float64) bool { return avg < best }, every), false
}

func isAgile(atk map[string]any) bool {
	traits, _ := atk["traits"].([]any)
	for _, tr := range traits {
		t, _ := tr.(map[string]any)
		if name, _ := t["name"].(string); strings.EqualFold(name, "agile") {
			return true
		}
	}
	return false
}

// threeQuarters cuts a formula to three-quarters of its average ("three-quarters that damage"; print gives no rounding,
// so pm-masterwork-tools ruled it). A cut that would average more than the source, 1d4 from a 1d4-1, leaves it as it
// is: otherwise a maw picked after the tentacle would copy the tentacle.
func threeQuarters(formula string) string {
	if cut := cutFormula(formula); averageDamage(cut) <= averageDamage(formula) {
		return cut
	}
	return formula
}

// cutFormula keeps the dice if their own average fits, else steps the die down, then the number of dice, to 1d4 at the
// least; what is left over is the flat bonus, rounded down.
func cutFormula(formula string) string {
	g := diceFormula.FindStringSubmatch(formula)
	if g == nil {
		n, _ := strconv.Atoi(formula)
		return strconv.Itoa(max(1, n*3/4))
	}
	count, _ := strconv.Atoi(g[1])
	die, _ := strconv.Atoi(g[2])
	mod, _ := strconv.Atoi(g[3])
	// In eighths, so nothing is rounded before the end: 3/4 of N(S+1)/2 + M.
	target := 3 * (count*(die+1) + 2*mod)
	fits := func() bool { return 4*count*(die+1) <= target }
	for _, smaller := range []int{12, 10, 8, 6, 4} {
		if !fits() && smaller < die {
			die = smaller
		}
	}
	for !fits() && count > 1 {
		count--
	}
	cut := fmt.Sprintf("%dd%d", count, die)
	if flat := (target - 4*count*(die+1)) / 8; flat > 0 {
		cut += fmt.Sprintf("+%d", flat)
	}
	return cut
}

// setAttackPenalty works out the second and third attack bonus again from the first and the Strike's own traits.
func setAttackPenalty(atk map[string]any) {
	bonus, _ := atk["bonus"].(map[string]any)
	bonuses, _ := bonus["bonuses"].([]any)
	if len(bonuses) != 3 {
		return
	}
	first, ok := toFloat64(bonuses[0])
	if !ok {
		return
	}
	step := 5.0
	if isAgile(atk) {
		step = 4
	}
	bonus["bonuses"] = []any{first, first - step, first - 2*step}
	link, _ := bonus["link"].(map[string]any)
	for _, key := range []string{"name", "alt"} {
		if _, ok := link[key].(string); ok {
			link[key] = signed(first-step) + "/" + signed(first-2*step)
		}
	}
}

func signed(n float64) string {
	if n < 0 {
		return formatNum(n)
	}
	return "+" + formatNum(n)
}

// applyIncreaseReach grows a melee Strike's reach by value feet. One for every Strike is kept in eff.reaches, so the
// order of the picks doesn't matter.
func applyIncreaseReach(rv ResolvedValue, eff Effect) error {
	feet, ok := toFloat64(eff.Value)
	if !ok || feet <= 0 || feet != math.Trunc(feet) || eff.ValueFrom != "" {
		return fmt.Errorf("increase_reach value is not a whole number of feet: %v %s", eff.Value, eff.ValueFrom)
	}
	if eff.ItemMap() == nil {
		return errors.New("increase_reach requires item to be the Reach trait object")
	}
	if eff.reaches != nil && strings.HasSuffix(eff.Target, "[*].attack") {
		keepReach(eff)
	}
	if atk, ok := rv.Get().(map[string]any); ok {
		increaseReach(atk, eff)
	}
	return nil
}

// shareReaches gives every effect of one apply the same reaches. A picked option's effects get it from their select.
func shareReaches(changes []Change) {
	reaches := &[]Effect{}
	for _, change := range changes {
		for i := range change.Effects {
			change.Effects[i].reaches = reaches
		}
	}
}

// reachAll gives a new Strike the longer reaches applied before it.
func (eff Effect) reachAll(atk map[string]any) {
	if eff.reaches == nil {
		return
	}
	for _, longer := range *eff.reaches {
		increaseReach(atk, longer)
	}
}

// keepReach adds eff to eff.reaches once, though it is applied to each Strike in turn.
func keepReach(eff Effect) {
	for _, kept := range *eff.reaches {
		if sameMap(kept.Item, eff.Item) {
			return
		}
	}
	*eff.reaches = append(*eff.reaches, eff)
}

// reachFeet is the number a Reach value starts with, and the text after it: "10 feet [with wild morph]".
var reachFeet = regexp.MustCompile(`(?s)^\s*(\d+)(?:\s*feet)?(.*)$`)

// increaseReach grows atk's reach. A Reach trait with no value is the weapon trait's 10 feet (Core Rulebook p. 283); no
// Reach trait is 5 feet, so eff's item, the trait, is added.
func increaseReach(atk map[string]any, eff Effect) {
	if atk["attack_type"] != "melee" {
		return
	}
	feet, _ := toFloat64(eff.Value)
	traits, _ := atk["traits"].([]any)
	found := false
	for _, tr := range traits {
		if t, _ := tr.(map[string]any); t["name"] == "Reach" {
			found = true
			growReach(t, int(feet))
		}
	}
	if !found {
		reach := deepCopy(eff.ItemMap()).(map[string]any)
		reach["value"] = fmt.Sprintf("%d feet", 5+int(feet))
		atk["traits"] = append(traits, reach)
	}
}

func growReach(trait map[string]any, feet int) {
	value := "10"
	if v := trait["value"]; v != nil {
		value = fmt.Sprint(v)
	}
	m := reachFeet.FindStringSubmatch(value)
	if m == nil {
		slog.Warn("increase_reach: a Reach value has no number of feet, left alone", "value", value)
		return
	}
	n, _ := strconv.Atoi(m[1])
	trait["value"] = fmt.Sprintf("%d feet%s", n+feet, m[2])
}
