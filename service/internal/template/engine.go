package template

import (
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"math"
	"reflect"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/wI2L/jsondiff"
)

// Apply applies a monster template to a creature stat block, returning grouped
// RFC 6902 patches and the modified result.
//
// The creature parameter should be the full creature JSON (with stat_block).
// The tmpl parameter is the parsed template JSON.
func Apply(creature map[string]any, tmpl TemplateJSON) (*ApplyResult, error) {
	return ApplyWithSelections(creature, tmpl, nil)
}

// ApplyWithSelections applies the template and then the caller's chosen
// selection options (the lets-roll contract): each surfaced selection
// carries an id ("c<change>/e<effect>"); the client answers with option
// indices (structured selects) or client-computed effects (descriptor
// selects like the Air spell swap, where the engine cannot fabricate the
// replacement spell). Applied selections are echoed in the patch document.
func ApplyWithSelections(creature map[string]any, tmpl TemplateJSON, chosen []SelectionChoice) (*ApplyResult, error) {
	return ApplyWithSelectionsResolver(creature, tmpl, chosen, nil)
}

// ApplyWithSelectionsResolver is ApplyWithSelections with a SpellResolver
// for choices that carry spell_swaps (server-side swap construction).
func ApplyWithSelectionsResolver(creature map[string]any, tmpl TemplateJSON, chosen []SelectionChoice, resolver SpellResolver) (*ApplyResult, error) {
	working := deepCopy(creature).(map[string]any)

	statBlock, ok := working["stat_block"].(map[string]any)
	if !ok {
		return nil, fmt.Errorf("creature has no stat_block")
	}

	var patches []PatchGroup

	changes, pool := effectiveChanges(tmpl.Rules())
	settled := settleBaseTerms(changes, statBlock)
	shareReaches(settled)

	for _, change := range settled {
		// Snapshot before this change category
		beforeBytes, err := json.Marshal(working)
		if err != nil {
			return nil, fmt.Errorf("marshal before snapshot: %w", err)
		}

		if err := applyChange(statBlock, change, pool, tmpl.Sections); err != nil {
			return nil, fmt.Errorf("apply change %q: %w", change.ChangeCategory, err)
		}

		// Diff to produce RFC 6902 operations
		afterBytes, err := json.Marshal(working)
		if err != nil {
			return nil, fmt.Errorf("marshal after snapshot: %w", err)
		}

		patch, err := jsondiff.CompareJSON(beforeBytes, afterBytes)
		if err != nil {
			return nil, fmt.Errorf("diff change %q: %w", change.ChangeCategory, err)
		}

		if len(patch) > 0 {
			ops := make([]Operation, len(patch))
			for i, op := range patch {
				ops[i] = Operation{
					Op:    op.Type,
					Path:  op.Path,
					Value: op.Value,
				}
			}
			patches = append(patches, PatchGroup{
				ChangeCategory: change.ChangeCategory,
				Description:    change.Text,
				Operations:     ops,
			})
		}
	}

	selections, byID := offeredSelections(changes, settled, statBlock, chosen)

	// NOTE: ids derive from change/effect indices — stable for a given
	// template document. Clients storing selections long-term (deep links)
	// should pin template_version; a data regen that reorders changes
	// re-points ids.
	chosen = withDefaultChoices(chosen, selections, byID)
	var missing []MissingRemoval
	applied, appliedIDs, err := applySelectionsThenStrip(creature, working, statBlock, chosen, byID, pool, tmpl.Sections, resolver, &missing)
	if err != nil {
		return nil, err
	}
	patches = append(patches, applied...)
	normalizeSenseShapes(working, patches)

	return &ApplyResult{
		PatchDoc: PatchDocument{
			AppliedPatches:    patches,
			Selections:        selections,
			AppliedSelections: appliedIDs,
			MissingRemovals:   missing,
		},
		Creature: working,
	}, nil
}

// offeredSelections collects the select operations as selections for the
// client, keyed by a stable id the selections payload answers with. One is
// offered only if its conditional holds on the creature as the changes left it
// (4dqj: Air's sub-8th fly Speed at 9th). One not offered takes no default,
// but stays in byID so a saved answer to it still applies, and is listed with
// unmet: true while chosen answers it (dguta). settled is changes after settleBaseTerms.
func offeredSelections(changes, settled []Change, statBlock map[string]any, chosen []SelectionChoice) (selections []any, byID map[string]selectRef) {
	selections = []any{}
	byID = map[string]selectRef{}
	for ci, change := range changes {
		for ei, eff := range change.Effects {
			if eff.Operation != "select" || eff.Selection == nil {
				continue
			}
			id := fmt.Sprintf("c%d/e%d", ci, ei)
			live := settled[ci].Effects[ei]
			byID[id] = selectRef{change: settled[ci], eff: live}
			unmet := !evaluateConditional(statBlock, live.Conditional, -1)
			if listed(id, unmet, chosen) {
				selections = append(selections, selectionDoc(statBlock, id, change, eff, live, unmet))
			}
		}
	}
	return selections, byID
}

// selectionDoc is one selection as the patch document lists it.
func selectionDoc(statBlock map[string]any, id string, change Change, eff, settled Effect, unmet bool) map[string]any {
	sel := map[string]any{
		"id":              id,
		"change_category": change.ChangeCategory,
		"target":          eff.Target,
		"selection":       markMissing(statBlock, eff, settled),
	}
	if eff.Conditional != "" {
		sel["conditional"] = eff.Conditional
	}
	if unmet {
		sel["unmet"] = true
	}
	return sel
}

// effectiveChanges returns the changes to apply and the ability pool they
// draw from. Ability-only templates (Twinned, Tengu, the mythic roles) carry
// no changes array — they get a synthesized one routing each ability by
// category; templates with changes get a warning for any pool ability no
// effect consumes.
func effectiveChanges(mt MonsterTemplate) ([]Change, []any) {
	pool := abilityPool(mt)
	if len(mt.Changes) == 0 && len(pool) > 0 {
		return []Change{synthesizeAbilitiesChange(mt.Abilities)}, pool
	}
	warnUnconsumedAbilities(mt.Changes, pool)
	return mt.Changes, pool
}

// abilityPool collects every ability a template defines, whether on a change
// or at the monster_template level — add_items sources resolve against it.
func abilityPool(mt MonsterTemplate) []any {
	var pool []any
	for _, c := range mt.Changes {
		pool = append(pool, c.Abilities...)
	}
	pool = append(pool, mt.Abilities...)
	return pool
}

// abilityCategoryTargets routes ability_category values to the stat_block
// container each category's abilities live in on real creatures.
var abilityCategoryTargets = map[string]string{
	"special_sense": "$.senses.special_senses",
	"hp_automatic":  "$.defense.hitpoints[*].automatic_abilities",
	"automatic":     "$.defense.automatic_abilities",
	"reactive":      "$.defense.reactive_abilities",
	"interaction":   "$.interaction_abilities",
	"offensive":     "$.offense.offensive_actions",
}

// synthesizeAbilitiesChange builds the implicit change for ability-only
// templates: one add_items effect per ability, routed by its
// ability_category. The ability travels on the effect's Item field — no
// string round-trip, so names with quotes are safe.
func synthesizeAbilitiesChange(abilities []any) Change {
	change := Change{
		ChangeCategory: "abilities",
		Text:           "- Add the following abilities.",
		Abilities:      abilities,
	}
	for _, a := range abilities {
		change.Effects = append(change.Effects, Effect{
			Operation: "add_items",
			Item:      a,
			Target:    targetForAbility(a),
		})
	}
	return change
}

// targetForAbility routes one ability by its ability_category, defaulting to
// automatic_abilities (with a warning — a silent default would hide
// misrouted data).
func targetForAbility(a any) string {
	m, _ := a.(map[string]any)
	category, _ := m["ability_category"].(string)
	if t, known := abilityCategoryTargets[category]; known {
		return t
	}
	slog.Warn("missing or unknown ability_category, defaulting to automatic_abilities",
		"ability", abilityName(a), "category", category)
	return abilityCategoryTargets["automatic"]
}

// effectConsumption classifies what one add_items effect picks up from the
// ability pool: a single named ability (via Item or a name filter), every
// ability (unfiltered, non-sense target — senses divert, the rest append),
// or only the senses (unfiltered with a special_senses target, where
// non-sense abilities are not added). An unparseable filter consumes
// nothing — collectPoolItems rejects the same shape with an error.
func effectConsumption(eff Effect) (name string, all, sensesOnly bool) {
	if eff.Item != nil {
		return abilityName(eff.Item), false, false
	}
	if eff.Source == "" {
		return "", false, false
	}
	if strings.Contains(eff.Source, "[?(") {
		if m := sourceNameFilter.FindStringSubmatch(eff.Source); m != nil {
			return unescapeFilterString(m[1]), false, false
		}
		return "", false, false
	}
	if isSenseTarget(eff.Target) {
		return "", false, true
	}
	return "", true, false
}

// consumedFromChanges aggregates every add_items effect's consumption over a
// template's changes: the set of individually named abilities, whether any
// effect sweeps the whole pool, and whether any sweeps just the senses.
func consumedFromChanges(changes []Change) (names map[string]bool, all, senses bool) {
	names = map[string]bool{}
	for _, c := range changes {
		for _, eff := range c.Effects {
			// add_items nested in selection options consume abilities too
			// (choose_skill's Official Bully) — without counting them every
			// apply logs a spurious unconsumed-ability warning.
			if eff.Operation == "select" && eff.Selection != nil {
				opts, _ := eff.Selection["options"].([]any)
				for _, opt := range opts {
					om, _ := opt.(map[string]any)
					effList, _ := om["effects"].([]any)
					for _, oe := range effList {
						oeMap, _ := oe.(map[string]any)
						if oeMap["operation"] != "add_items" {
							continue
						}
						if src, _ := oeMap["source"].(string); src != "" {
							if m := sourceNameFilter.FindStringSubmatch(src); m != nil {
								names[strings.ToLower(unescapeFilterString(m[1]))] = true
							}
						}
					}
				}
				continue
			}
			if eff.Operation != "add_items" {
				continue
			}
			name, effAll, sensesOnly := effectConsumption(eff)
			switch {
			case name != "":
				names[strings.ToLower(name)] = true
			case effAll:
				all = true
			case sensesOnly:
				senses = true
			}
		}
	}
	return names, all, senses
}

// warnUnconsumedAbilities logs pool abilities that no add_items effect can
// pick up — not named by an Item-carrying or filtered effect, and not swept
// in by an unfiltered one. These are template-data gaps (or deliberate GM
// choice pools, like the Dark Archive cryptids) — the engine surfaces them
// rather than guessing.
func warnUnconsumedAbilities(changes []Change, pool []any) {
	consumed, all, sensesConsumed := consumedFromChanges(changes)
	if all {
		return
	}
	for _, a := range pool {
		name := abilityName(a)
		if name == "" || consumed[strings.ToLower(name)] {
			continue
		}
		if sensesConsumed && isSenseAbility(a) {
			continue
		}
		slog.Warn("template ability not referenced by any add_items effect", "ability", name)
	}
}

// groupEffects groups a change's effects by target+operation. Effects
// sharing a target AND operation form a first-match conditional chain;
// different operations on the same target run as separate sequential steps.
func groupEffects(effects []Effect) [][]Effect {
	var groups [][]Effect
	seen := map[string]int{} // "target\x00operation" → index in groups
	for _, eff := range effects {
		// A select is applied only once answered (applySelections). Grouping it
		// would let the wildcard cleanup delete printed empty lists.
		if eff.Operation == "select" {
			continue
		}
		key := eff.Target + "\x00" + eff.Operation
		if idx, ok := seen[key]; ok {
			groups[idx] = append(groups[idx], eff)
		} else {
			seen[key] = len(groups)
			groups = append(groups, []Effect{eff})
		}
	}
	return groups
}

func applyAddItemsGroup(statBlock map[string]any, effects []Effect, pool []any, sections []any) error {
	for _, eff := range effects {
		if err := applyAddItems(statBlock, eff, pool, sections); err != nil {
			ident := eff.Source
			if eff.Item != nil {
				ident = "ability " + abilityName(eff.Item)
			}
			return fmt.Errorf("add_items (%s, target %q): %w", ident, eff.Target, err)
		}
	}
	return nil
}

// applyChange applies all effects within a single Change to the stat_block.
// pool is the template's full ability collection for add_items sources.
func applyChange(statBlock map[string]any, change Change, pool []any, sections []any) error {
	if err := checkRemovals(change.Effects); err != nil {
		return err
	}
	if err := checkLevelValues(change.Effects, pool, sections); err != nil {
		return err
	}
	oldLevel, _ := resolveScalar(statBlock, "$.creature_type.level")
	var texts textBatch
	for _, effects := range groupEffects(change.Effects) {
		// add_items is special — it draws items from the template's ability
		// pool. Grouping is keyed by target+operation, so an add_items group
		// contains only add_items effects.
		if effects[0].Operation == "add_items" {
			if err := applyAddItemsGroup(statBlock, effects, pool, sections); err != nil {
				return err
			}
			continue
		}
		// Before the next group, so that an item it adds isn't moved as well.
		level, hadLevel := creatureLevel(statBlock)
		if err := applyEffectGroup(statBlock, effects, &texts); err != nil {
			return err
		}
		texts.flushOthers()
		moveLevelValues(statBlock, level, hadLevel)
	}
	texts.flush()
	shiftKnowledgeDCs(statBlock, oldLevel)
	return nil
}

// isAccumulatingOp returns true for operations where multiple effects on the
// same target should all apply (not first-match-wins).
func isAccumulatingOp(op string) bool {
	return op == "add_item" || op == "remove_item" || op == "add_modifier" || op == "fill"
}

// applyEffectGroup applies a group of effects sharing the same target.
// For accumulating ops (add_item, remove_item, add_modifier), all matching
// effects apply. For others (adjustment, replace), conditionals form a
// first-match chain.
func applyEffectGroup(statBlock map[string]any, effects []Effect, texts *textBatch) error {
	if len(effects) == 0 {
		return nil
	}

	target := effects[0].Target
	hasWildcard := containsWildcard(target)

	if hasWildcard {
		return applyWildcardEffects(statBlock, effects, texts)
	}

	// Check if these effects accumulate or are first-match
	if isAccumulatingOp(effects[0].Operation) {
		for _, eff := range effects {
			if evaluateConditional(statBlock, eff.Conditional, -1) {
				if err := applySingleEffect(statBlock, eff, texts); err != nil {
					return err
				}
			}
		}
		return nil
	}

	// Non-accumulating: evaluate conditional chain, first match wins
	for _, eff := range effects {
		if evaluateConditional(statBlock, eff.Conditional, -1) {
			return applySingleEffect(statBlock, eff, texts)
		}
	}
	return nil
}

// applyWildcardEffects handles effects with [*] targets. For damage effects,
// the conditional is evaluated per-element (correlated wildcards).
func applyWildcardEffects(statBlock map[string]any, effects []Effect, texts *textBatch) error {
	target := effects[0].Target

	// Resolve the target to get all matching locations
	resolved, err := resolveFor(effects[0].Operation)(statBlock, target)
	if err != nil {
		return fmt.Errorf("resolve wildcard %q: %w", target, err)
	}

	// For add_item on a wildcard, the target array may be present on some
	// elements and absent on others (e.g. some strikes carry attack.traits and
	// others don't). resolvePath returns only the elements that already have it,
	// so an add_item to [*].attack.traits would land only on strikes that already
	// had a traits array. Create-and-resolve across ALL wildcard elements instead
	// (createAtLeaf returns existing leaves and creates missing ones), so the add
	// reaches every matching element. (o9hy) Conditional-aware creation skips
	// elements no effect targets, avoiding empty arrays that break null-checks.
	if len(effects) > 0 && effects[0].Operation == "add_item" {
		hasConditional := false
		for _, eff := range effects {
			if eff.Conditional != "" && eff.Conditional != "default" {
				hasConditional = true
				break
			}
		}
		if hasConditional {
			resolved = resolveOrCreateConditional(statBlock, target, effects)
		} else {
			resolved = resolveOrCreate(statBlock, target)
		}
	}

	accumulating := isAccumulatingOp(effects[0].Operation)

	for _, rv := range resolved {
		if err := applyToElement(statBlock, rv, effects, accumulating, texts); err != nil {
			return err
		}
	}

	// Clean up empty arrays that were created but never populated
	for _, rv := range resolved {
		if arr, ok := rv.Get().([]any); ok && len(arr) == 0 {
			if m, ok := rv.Parent.(map[string]any); ok {
				if key, ok := rv.Key.(string); ok {
					delete(m, key)
				}
			}
		}
	}

	return nil
}

// applyToElement applies a wildcard group to one resolved element: every
// matching effect for accumulating ops, else the first match only.
func applyToElement(statBlock map[string]any, rv ResolvedValue, effects []Effect, accumulating bool, texts *textBatch) error {
	for _, eff := range effects {
		if !evaluateConditional(statBlock, eff.Conditional, rv.ArrayIndex) {
			continue
		}
		if err := applyComputed(statBlock, rv, eff, texts); err != nil {
			return err
		}
		if !accumulating {
			return nil // first match wins for non-accumulating ops
		}
	}
	return nil
}

// applyComputed resolves eff's value_from, then applies it at rv.
func applyComputed(statBlock map[string]any, rv ResolvedValue, eff Effect, texts *textBatch) error {
	eff, skip, err := withComputedValue(statBlock, eff)
	if err != nil || skip {
		return err
	}
	return applyOperation(statBlock, rv, eff, texts)
}

// setMovementName rebuilds a speed item's display name around its computed
// value — "swim 15 feet", or bare "25 feet" for walk, matching how parsed
// creatures name their movement entries. No-op for non-speed items.
func setMovementName(item map[string]any, computed any) {
	mt, ok := item["movement_type"].(string)
	if !ok {
		return
	}
	v, ok := toFloat64(computed)
	if !ok {
		return
	}
	if mt == "walk" {
		item["name"] = fmt.Sprintf("%d feet", int(v))
	} else {
		item["name"] = fmt.Sprintf("%s %d feet", mt, int(v))
	}
}

// withComputedValue resolves eff.ValueFrom into eff.Value (or the item's
// "value"), for every apply path: single-target and wildcard alike. skip
// means the effect has nothing to apply on this creature.
func withComputedValue(statBlock map[string]any, eff Effect) (Effect, bool, error) {
	switch {
	case takesLevelValue(eff):
		return withLevelValue(statBlock, eff)
	case eff.ValueFrom == "":
		return eff, false, nil
	}
	computed, err := evaluateValueFrom(statBlock, eff.ValueFrom, eff.Minimum)
	if errors.Is(err, ErrValueFromPath) {
		// The creature lacks the source field entirely. A published
		// "minimum N feet" clause floors the result, so the grant still
		// lands at the minimum (Amphibious on a fly-only creature adds
		// swim 15 and land 15). Without a minimum there is nothing to
		// grant — skip as before.
		if eff.Minimum == nil {
			slog.Debug("value_from resolution skipped", "expr", eff.ValueFrom, "err", err)
			return eff, true, nil
		}
		computed, err = *eff.Minimum, nil
	}
	if errors.Is(err, ErrValueFromShape) {
		// Template/schema mismatch: skip the effect but say so loudly —
		// this hides a template bug, not a creature quirk
		slog.Warn("value_from shape mismatch, effect skipped", "expr", eff.ValueFrom, "err", err)
		return eff, true, nil
	}
	if err != nil {
		// Malformed template expression — surface it, don't skip
		return eff, false, fmt.Errorf("value_from %q: %w", eff.ValueFrom, err)
	}
	if m := eff.ItemMap(); m != nil {
		cp := make(map[string]any)
		for k, v := range m {
			cp[k] = v
		}
		cp["value"] = computed
		setMovementName(cp, computed)
		eff.Item = cp
	} else {
		eff.Value = computed
	}
	return eff, false, nil
}

// applySingleEffect resolves the target and applies the operation.
func applySingleEffect(statBlock map[string]any, eff Effect, texts *textBatch) error {
	eff, skip, err := withComputedValue(statBlock, eff)
	if err != nil || skip {
		return err
	}

	resolved, err := resolveTargets(statBlock, eff)
	if err != nil {
		return fmt.Errorf("resolve %q: %w", eff.Target, err)
	}

	for _, rv := range resolved {
		if err := applyOperation(statBlock, rv, eff, texts); err != nil {
			return err
		}
	}
	return nil
}

// makesLists is whether an add makes the list it lacks on every block that a [*] or filter in target matches. A last
// [*], [N] or filter names elements, not a list to make (2g2h).
func makesLists(target string) bool {
	return (containsWildcard(target) || strings.Contains(target, "[?(")) && !strings.HasSuffix(target, "]")
}

// resolveTargets resolves eff.Target, creating the array an add_item or set_tradition_skill needs. add_item on a
// filtered target creates it on every match, not only when no match has one (761r).
// (add_items never reaches here — applyChange intercepts those groups.)
func resolveTargets(statBlock map[string]any, eff Effect) ([]ResolvedValue, error) {
	creates := eff.Operation == "add_item" || eff.Operation == "set_tradition_skill"
	if eff.Operation == "add_item" && makesLists(eff.Target) {
		return resolveOrCreate(statBlock, eff.Target), nil
	}
	resolved, err := resolveFor(eff.Operation)(statBlock, eff.Target)
	if err == nil && creates && len(resolved) == 0 {
		resolved = resolveOrCreate(statBlock, eff.Target)
	}
	return resolved, err
}

// applyOperation performs the actual mutation on a resolved value.
// statBlock and texts are for operations that need to update ancestor text fields.
func applyOperation(statBlock map[string]any, rv ResolvedValue, eff Effect, texts *textBatch) error {
	if rv.Key == "dc" && isFlatCheck(rv.Parent) {
		return nil
	}
	if eff.Operation == "replace" && isRuneDamage(rv.Parent) {
		return nil
	}
	switch eff.Operation {
	case "adjustment":
		return applyAdjustment(statBlock, rv, eff, texts)
	case "add_modifier":
		return applyAddModifier(rv, eff)
	case "add_item":
		return applyAddItem(rv, eff)
	case "replace":
		return applyReplace(statBlock, rv, eff, texts)
	case "remove_item":
		return applyRemoveItem(rv, eff)
	case "replace_highest_with":
		return applyReplaceHighestWith(rv, eff)
	case "replace_one_die":
		return applyReplaceOneDie(rv, eff)
	case "set_reach":
		return applySetReach(rv, eff)
	case "increase_reach":
		return applyIncreaseReach(rv, eff)
	case "add_strike":
		return applyAddStrike(rv, eff)
	case "remove_all_except":
		return applyRemoveAllExcept(rv, eff)
	case "size_increment":
		return applySizeIncrement(statBlock, rv, eff)
	case "set_moral_axis":
		return applySetMoralAxis(statBlock, rv, eff)
	case "fill":
		return applyFill(rv, eff)
	case "raise_to":
		return applyRaiseTo(statBlock, rv, eff, texts)
	case "set_tradition_skill":
		return applySetTraditionSkill(statBlock, rv, eff)
	case "no_op":
		return nil
	default:
		return fmt.Errorf("unsupported operation: %s", eff.Operation)
	}
}

// isFlatCheck reports whether a saving_throw entry is a flat check, whose DC is
// fixed: it isn't one of the creature's DCs, so no template moves it.
func isFlatCheck(entry any) bool {
	m, _ := entry.(map[string]any)
	return m["save_type"] == "Flat Check"
}

// isRuneDamage reports whether a damage entry was added by a rune, which it names. A
// striking rune replaces the number of the weapon's own dice, not of these (1n3n5).
func isRuneDamage(entry any) bool {
	m, _ := entry.(map[string]any)
	_, ok := m["rune"].(string)
	return ok
}

// applyFill gives a key a value when it has none: absent or null. It never overwrites one (mot5).
func applyFill(rv ResolvedValue, eff Effect) error {
	if eff.Value == nil {
		return errors.New("fill needs a value or value_from")
	}
	if rv.Get() == nil {
		rv.Set(deepCopy(eff.Value))
	}
	return nil
}

// applyRaiseTo replaces a number only when the new value is higher, so a
// template floor never lowers a creature that already beats it (Devastating
// Magic: "uses the high spell DC" means at least high).
func applyRaiseTo(statBlock map[string]any, rv ResolvedValue, eff Effect, texts *textBatch) error {
	oldVal, oldOK := toFloat64(rv.Get())
	newVal, newOK := toFloat64(eff.Value)
	if !newOK {
		return fmt.Errorf("raise_to needs a numeric value, got %T", eff.Value)
	}
	if oldOK && oldVal >= newVal {
		return nil
	}
	return applyReplace(statBlock, rv, eff, texts)
}

// withDefaultChoices answers each unanswered listed selection that marks one
// option "default": true with that option (skeleton/zombie: an unanswered
// Mindless/Not mindless pick means Not mindless, which adds Necril).
// Caller answers always win.
func withDefaultChoices(chosen []SelectionChoice, selections []any, byID map[string]selectRef) []SelectionChoice {
	answered := map[string]bool{}
	for _, c := range chosen {
		answered[c.ID] = true
	}
	for _, sel := range selections {
		id, _ := sel.(map[string]any)["id"].(string)
		if answered[id] {
			continue
		}
		if idx, ok := defaultOption(byID[id].eff.Selection); ok {
			chosen = append(chosen, SelectionChoice{ID: id, OptionIndices: []int{idx}})
		}
	}
	return chosen
}

// defaultOption returns the index of the option flagged "default": true.
func defaultOption(sel map[string]any) (int, bool) {
	opts, _ := sel["options"].([]any)
	for i, o := range opts {
		if m, ok := o.(map[string]any); ok && m["default"] == true {
			return i, true
		}
	}
	return 0, false
}

// traditionSkills maps a spell tradition to its linked skill (mythic
// caster's Mythic Knowledge: Arcana for arcane, Nature for primal, Occultism
// for occult, Religion for divine).
var traditionSkills = map[string]string{
	"arcane": "Arcana", "primal": "Nature", "occult": "Occultism", "divine": "Religion",
}

// applySetTraditionSkill sets the skill linked to each of the creature's
// spell traditions to eff.Value, adding the skill when the creature lacks
// it. A creature with no recognised tradition is left alone, with a warning:
// the template asked for something this creature can't take.
func applySetTraditionSkill(statBlock map[string]any, rv ResolvedValue, eff Effect) error {
	names, err := traditionSkillNames(statBlock)
	if err != nil {
		return err
	}
	skills, _ := rv.Get().([]any)
	if len(names) == 0 {
		slog.Warn("set_tradition_skill: creature has no spell tradition, effect skipped")
		// Don't leave behind the empty skills array resolveOrCreate made.
		if m, ok := rv.Parent.(map[string]any); ok && len(skills) == 0 {
			delete(m, rv.Key.(string))
		}
		return nil
	}
	for _, name := range names {
		skills = setSkill(skills, name, eff.Value)
	}
	rv.Set(skills)
	return nil
}

// traditionSkillNames lists the skill linked to each recognised spell
// tradition on the creature's spellcasting blocks.
func traditionSkillNames(statBlock map[string]any) ([]string, error) {
	traditions, err := resolvePath(statBlock, "$.offense.offensive_actions[*].spells.spell_tradition")
	if err != nil {
		return nil, fmt.Errorf("resolve spell traditions: %w", err)
	}
	var names []string
	for _, t := range traditions {
		tradition, _ := t.Get().(string)
		if name, ok := traditionSkills[strings.ToLower(tradition)]; ok {
			names = append(names, name)
		}
	}
	return names, nil
}

// setSkill sets a named skill's value, adding the skill when absent.
func setSkill(skills []any, name string, value any) []any {
	for _, sk := range skills {
		if m, ok := sk.(map[string]any); ok && strings.EqualFold(abilityName(m), name) {
			m["value"] = value
			return skills
		}
	}
	return append(skills, map[string]any{
		"name": name, "value": value, "subtype": "skill", "type": "stat_block_section",
	})
}

// sizeLadder orders the PF2 size categories for size_increment stepping.
var sizeLadder = []string{"Tiny", "Small", "Medium", "Large", "Huge", "Gargantuan"}

// applySizeIncrement steps the creature's size along the size ladder by
// eff.Value steps, clamped to the ladder ends. The size string also appears
// as a trait badge on creature_type.traits, so the matching badge is renamed
// to keep the rendered trait row consistent.
func applySizeIncrement(statBlock map[string]any, rv ResolvedValue, eff Effect) error {
	steps, ok := toFloat64(eff.Value)
	if !ok {
		return fmt.Errorf("size_increment value is not numeric: %v", eff.Value)
	}
	if steps != math.Trunc(steps) {
		return fmt.Errorf("size_increment value is not a whole number: %v", eff.Value)
	}
	cur, ok := rv.Get().(string)
	if !ok {
		return fmt.Errorf("size_increment target is not a string: %T", rv.Get())
	}
	idx := -1
	for i, s := range sizeLadder {
		if strings.EqualFold(s, cur) {
			idx = i
			break
		}
	}
	if idx < 0 {
		return fmt.Errorf("size_increment: unknown size %q", cur)
	}
	next := idx + int(steps)
	if next < 0 {
		next = 0
	}
	if next > len(sizeLadder)-1 {
		next = len(sizeLadder) - 1
	}
	newSize := sizeLadder[next]
	if newSize == cur {
		return nil
	}
	rv.Set(newSize)
	ct, ok := statBlock["creature_type"].(map[string]any)
	if !ok {
		return nil
	}
	traits, ok := ct["traits"].([]any)
	if !ok {
		return nil
	}
	for _, tr := range traits {
		m, ok := tr.(map[string]any)
		if !ok {
			continue
		}
		if name, _ := m["name"].(string); strings.EqualFold(name, cur) {
			m["name"] = newSize
		}
	}
	return nil
}

// adjusted is v plus adj, clamped to the effect's minimum and then its maximum.
// "Increase by 10 feet or to 40 feet, whichever is higher" floors an increase at
// the minimum. "Reduce by 10 feet, to a minimum of 15 feet" floors a reduction
// too, but never raises a value already under it (9ll5). With value_from, the
// minimum belongs to the computed adjustment (withComputedValue), not the result.
func adjusted(v, adj float64, eff Effect) float64 {
	next := v + adj
	if eff.Minimum != nil && eff.ValueFrom == "" {
		floor := *eff.Minimum
		if adj < 0 {
			floor = min(v, floor)
		}
		next = max(next, floor)
	}
	return applyMaximum(next, eff.Maximum)
}

// applyAdjustment adds a numeric value to the resolved target.
// For arrays of numbers (like bonuses [29, 24, 19]), it adds to each element.
// After adjusting, updates sibling "text" fields that contain the old value.
func applyAdjustment(statBlock map[string]any, rv ResolvedValue, eff Effect, texts *textBatch) error {
	adj, ok := toFloat64(eff.Value)
	if !ok {
		return fmt.Errorf("adjustment value is not numeric: %v", eff.Value)
	}

	current := rv.Get()
	switch val := current.(type) {
	case float64:
		// The sibling text syncs to the clamped value.
		newVal := adjusted(val, adj, eff)
		rv.Set(newVal)
		texts.add(statBlock, eff.Target, rv, val, newVal)
	case []any:
		// Array of numbers (e.g., bonuses [29, 24, 19])
		for i, elem := range val {
			if num, ok := toFloat64(elem); ok {
				val[i] = adjusted(num, adj, eff)
			}
		}
	default:
		return fmt.Errorf("cannot adjust non-numeric value: %T", current)
	}
	return nil
}

// textEdit is one text field whose rendered numbers follow changed values.
type textEdit struct {
	m   map[string]any
	key string
	// old number → new: a dc's are written only where the text has a DC (see isDCAt), any other value's only where
	// it hasn't.
	dcs, others map[string]string
}

// textBatch holds the text rewrites of one change. They are applied together,
// in one pass per field, so that a number one of them writes isn't rewritten by
// the next: Elite on saves of DC 27 and 29 must not give 31 twice. DCs wait for
// the end of the change, since an ability's saves and its checks are separate
// effects; other numbers are written after each effect group (1n2za).
type textBatch struct {
	edits []*textEdit
	moved []movedDC
}

// movedDC is a DC this change has moved, by the entry it stands in.
type movedDC struct {
	entry    map[string]any
	was, now float64
}

// add queues the rewrite of oldVal in the text of the changed number's parent
// and of every map above it on the target path. Only display text is touched
// (see displayTextKeys), never a value stored as a string, like hands.
func (b *textBatch) add(statBlock map[string]any, target string, rv ResolvedValue, oldVal, newVal float64) {
	if oldVal == newVal {
		return
	}
	isDC := rv.Key == "dc"
	holders := collectAncestorMaps(statBlock, target, rv.Parent)
	if isDC {
		oldVal = b.printed(holders, rv.Parent, oldVal, newVal)
	}
	for _, m := range holders {
		for key := range m {
			if displayTextKeys[key] || isDC && dcTextKeys[key] {
				b.queue(m, key, isDC, formatNum(oldVal), formatNum(newVal))
			}
		}
	}
}

// printed records that entry's DC goes from old to now, and returns the DC its text
// still has: when an earlier effect of this change moved it, the one before that,
// whose rewrites in holders are dropped for the caller to queue again.
func (b *textBatch) printed(holders []map[string]any, entry any, old, now float64) float64 {
	for i := range b.moved {
		mv := &b.moved[i]
		if !sameMap(entry, mv.entry) {
			continue
		}
		for _, e := range b.edits {
			held := slices.ContainsFunc(holders, func(m map[string]any) bool { return sameMap(e.m, m) })
			if held && e.dcs[formatNum(mv.was)] == formatNum(mv.now) {
				delete(e.dcs, formatNum(mv.was))
			}
		}
		mv.now = now
		return mv.was
	}
	if m, ok := entry.(map[string]any); ok {
		b.moved = append(b.moved, movedDC{m, old, now})
	}
	return old
}

// queue adds old → new to the rewrites of m[key]. The first new value for an
// old one wins.
func (b *textBatch) queue(m map[string]any, key string, isDC bool, old, new string) {
	e := b.edit(m, key)
	news := e.others
	if isDC {
		news = e.dcs
	}
	if _, ok := news[old]; !ok {
		news[old] = new
	}
}

func (b *textBatch) edit(m map[string]any, key string) *textEdit {
	for _, e := range b.edits {
		if e.key == key && sameMap(e.m, m) {
			return e
		}
	}
	e := &textEdit{m, key, map[string]string{}, map[string]string{}}
	b.edits = append(b.edits, e)
	return e
}

// flush writes every rewrite.
func (b *textBatch) flush() {
	for _, e := range b.edits {
		e.write(e.dcs)
	}
	*b = textBatch{}
}

// flushOthers writes the rewrites of all numbers but DCs.
func (b *textBatch) flushOthers() {
	for _, e := range b.edits {
		e.write(nil)
	}
}

func (e *textEdit) write(dcs map[string]string) {
	if s, ok := e.m[e.key].(string); ok && len(dcs)+len(e.others) > 0 {
		e.m[e.key] = replaceNumbers(s, dcs, e.others)
	}
	clear(e.others)
}

// replaceNumbers swaps each whole number in s for its new one: from dcs where it is a DC, else from others.
func replaceNumbers(s string, dcs, others map[string]string) string {
	olds := slices.AppendSeq(slices.Collect(maps.Keys(dcs)), maps.Keys(others))
	return rewriteNumbers(s, olds, func(old, before, after string) (string, bool) {
		news := others
		if isDCAt(before, after) {
			news = dcs
		}
		now, ok := news[old]
		return now, ok
	})
}

// rewriteNumbers offers rewrite each of olds that stands in s as a whole number, with what is before and after it, and
// writes what it returns; on false the number stays.
func rewriteNumbers(s string, olds []string, rewrite func(old, before, after string) (string, bool)) string {
	quoted := make([]string, len(olds))
	for i, old := range olds {
		quoted[i] = regexp.QuoteMeta(old)
	}
	pattern := regexp.MustCompile(`[^\d](` + strings.Join(quoted, "|") + `)(?:$|[^\d])`)
	s = " " + s // so a number at the start has something before it
	var out strings.Builder
	done := 0 // s up to here is in out
	for at := 0; ; {
		m := pattern.FindStringSubmatchIndex(s[at:])
		if m == nil {
			return (out.String() + s[done:])[1:]
		}
		start, end := at+m[2], at+m[3]
		if now, ok := rewrite(s[start:end], s[:start], s[end:]); ok {
			out.WriteString(s[done:start] + now)
			done = end
		}
		at = end // not past the character after it, so "27/29" finds both
	}
}

// Whether a number in a text is a DC, by what stands before and after it. 521-engine's pf2e/templates.js has the same
// patterns.
var (
	// "DC" with no digit or stop between, so "DC 30", "the DC to Escape is 29" and both of "DC 27/29".
	dcLead = regexp.MustCompile(`\bDC\b[^\d.,;|\n]*(?:\d+/)?$`)
	// A flat check's DC is fixed: "flat check ... DC 20", "flat DC 15 check", "DC 16 secret flat check".
	flatBefore = regexp.MustCompile(`(?i)\bflat (?:DC |check[^.;|\n]*)$`)
	// "A DC 15 flat check, or a DC 20 Will save": a flat check that has its DC already doesn't take the next one.
	flatDone  = regexp.MustCompile(`(?i)\bDC \d+ (?:[\w-]+ )?flat check`)
	flatAfter = regexp.MustCompile(`(?i)^ (?:[\w-]+ )?flat check`)
)

func isDCAt(before, after string) bool {
	return dcLead.MatchString(before) && !flatBefore.MatchString(flatDone.ReplaceAllString(before, "")) &&
		!flatAfter.MatchString(after)
}

// collectAncestorMaps walks a JSONPath and collects all map[string]any objects
// encountered along the way (excluding the leaf). Used to find ability objects
// that contain saving_throw objects whose dc was adjusted.
func collectAncestorMaps(statBlock map[string]any, path string, parent any) []map[string]any {
	cleanPath := strings.TrimPrefix(path, "$.")
	segments := splitPath(cleanPath)
	if len(segments) <= 1 {
		return nil
	}

	// Walk the path, and for wildcards search for the element that
	// eventually contains our target parent (by identity).
	var result []map[string]any
	walkAncestors(statBlock, segments[:len(segments)-1], parent, &result)
	return result
}

// walkAncestors recursively walks path segments collecting ancestor maps.
// For wildcards, searches each array element to find the one containing target.
func walkAncestors(current any, segments []string, target any, ancestors *[]map[string]any) bool {
	if len(segments) == 0 {
		// Reached the leaf parent — check identity via pointer comparison
		return sameMap(current, target)
	}

	seg := segments[0]
	rest := segments[1:]

	if seg == "[*]" {
		arr, ok := current.([]any)
		if !ok {
			return false
		}
		for _, elem := range arr {
			if m, ok := elem.(map[string]any); ok {
				*ancestors = append(*ancestors, m)
				if walkAncestors(elem, rest, target, ancestors) {
					return true
				}
				// Not on this branch — remove the added ancestor
				*ancestors = (*ancestors)[:len(*ancestors)-1]
			}
		}
		return false
	}

	if strings.HasPrefix(seg, "[?(") {
		// Descend into matching elements just like a wildcard — bailing here
		// left every filtered target (walk-speed values etc.) without
		// sibling-text sync.
		arr, ok := current.([]any)
		if !ok {
			return false
		}
		for _, elem := range arr {
			if !matchesFilter(elem, seg) {
				continue
			}
			if m, ok := elem.(map[string]any); ok {
				*ancestors = append(*ancestors, m)
				if walkAncestors(elem, rest, target, ancestors) {
					return true
				}
				*ancestors = (*ancestors)[:len(*ancestors)-1]
			}
		}
		return false
	}

	m, ok := current.(map[string]any)
	if !ok {
		return false
	}
	next := m[seg]
	if nextM, ok := next.(map[string]any); ok {
		*ancestors = append(*ancestors, nextM)
		if walkAncestors(next, rest, target, ancestors) {
			return true
		}
		*ancestors = (*ancestors)[:len(*ancestors)-1]
	} else {
		return walkAncestors(next, rest, target, ancestors)
	}
	return false
}

func formatNum(v float64) string {
	if v == math.Trunc(v) {
		return strconv.Itoa(int(v))
	}
	return strconv.FormatFloat(v, 'f', -1, 64)
}

// applyAddModifier appends a modifier object to the target array.
func applyAddModifier(rv ResolvedValue, eff Effect) error {
	current := rv.Get()
	arr, ok := current.([]any)
	if !ok {
		// If target is nil or not an array, create a new array
		arr = []any{}
	}

	// Convert modifier map to any for JSON compatibility
	modifier := make(map[string]any)
	if eff.Modifier != nil {
		for k, v := range eff.Modifier {
			modifier[k] = v
		}
	}

	arr = append(arr, modifier)
	rv.Set(arr)
	return nil
}

func abilityName(a any) string {
	m, _ := a.(map[string]any)
	n, _ := m["name"].(string)
	return n
}

// abilityToSpecialSense converts an ability map to a special_sense map.
func abilityToSpecialSense(a any) any {
	m, ok := a.(map[string]any)
	if !ok {
		return a
	}
	ss := deepCopy(m).(map[string]any)
	ss["subtype"] = "special_sense"
	ss["type"] = "stat_block_section"
	delete(ss, "ability_type")
	return ss
}

// sourceNameFilter matches a source path's [?(@.name=='X')] filter; when
// FindStringSubmatch returns a match, the captured group is the ability name
// (backslash-escaped — run unescapeFilterString before comparing to raw
// names; choose_skill renames produce names like "Official Bully (O\'Brien
// Lore)").
var sourceNameFilter = regexp.MustCompile(`\[\?\(@\.name=='((?:[^'\\]|\\.)*)'\)\]`)

const specialSensesTarget = "$.senses.special_senses"

// isSenseTarget reports whether a target path is a special_senses container.
func isSenseTarget(target string) bool {
	return strings.HasSuffix(target, "special_senses")
}

// isSenseAbility reports whether an ability is a special sense, by its
// ability_category: every ability pfsrd2-data grants has one.
func isSenseAbility(a any) bool {
	m, _ := a.(map[string]any)
	return m["ability_category"] == "special_sense"
}

// itemForTarget prepares one ability for insertion at target: sense
// containers get the special_sense conversion, offensive_actions get the
// display wrapper, everything else a deep copy.
func itemForTarget(a any, target string) any {
	if isSenseTarget(target) {
		return abilityToSpecialSense(a)
	}
	if strings.HasSuffix(target, "offensive_actions") {
		return wrapOffensiveAbility(a)
	}
	return deepCopy(a)
}

// wrapOffensiveAbility wraps a plain ability in the offensive_action entry
// shape real creatures use ({name, ability, offensive_action_type}); the
// display layer renders wrappers, not bare abilities. Items already carrying
// a payload key (ability/attack/spells/mythic_ability) are wrappers and pass
// through unchanged.
func wrapOffensiveAbility(a any) any {
	m, ok := a.(map[string]any)
	if !ok {
		return deepCopy(a)
	}
	for _, k := range []string{"ability", "attack", "spells", "mythic_ability"} {
		if _, wrapped := m[k]; wrapped {
			return deepCopy(a)
		}
	}
	return map[string]any{
		"name":                  abilityName(a),
		"ability":               deepCopy(a),
		"offensive_action_type": "ability",
		"subtype":               "offensive_action",
		"type":                  "stat_block_section",
	}
}

// filteredPoolItems selects pool abilities matching a name filter. The
// explicit filter wins over routing heuristics, wherever the target points;
// zero matches is a template-data error. The result has a single key (the
// given target) — the map shape exists to match collectPoolItems' by-target
// contract.
func filteredPoolItems(pool []any, name, target string) (map[string][]any, error) {
	want := strings.ToLower(name)
	var items []any
	for _, a := range pool {
		if strings.ToLower(abilityName(a)) == want {
			items = append(items, itemForTarget(a, target))
		}
	}
	if len(items) == 0 {
		return nil, fmt.Errorf("no template ability matches filter %q", name)
	}
	return map[string][]any{target: items}, nil
}

// unfilteredPoolItems routes the whole pool: senses are diverted to
// special_senses (real creatures keep Darkvision there, and NPC Core
// templates target automatic_abilities with an unfiltered source), other
// abilities go to the effect's target. A non-sense ability with a sense
// target is not added — a sense container only takes senses.
func unfilteredPoolItems(pool []any, target string) map[string][]any {
	byTarget := map[string][]any{}
	for _, a := range pool {
		switch {
		case isSenseAbility(a):
			byTarget[specialSensesTarget] = append(byTarget[specialSensesTarget], abilityToSpecialSense(a))
		case !isSenseTarget(target):
			byTarget[target] = append(byTarget[target], itemForTarget(a, target))
		}
	}
	return byTarget
}

// collectPoolItems selects the abilities an add_items effect adds, keyed by
// the target they belong on. Selection modes, in order: an ability carried
// on eff.Item (synthesized changes, already routed by category); a
// name-filtered source; an unfiltered source routing the whole pool.
func collectPoolItems(eff Effect, pool []any, sections []any) (map[string][]any, error) {
	if eff.Item != nil {
		return map[string][]any{eff.Target: {itemForTarget(eff.Item, eff.Target)}}, nil
	}
	if eff.Source == "" {
		return nil, fmt.Errorf("add_items effect has neither item nor source")
	}
	if strings.HasPrefix(eff.Source, "$.sections") {
		items, err := sectionAbilities(sections, eff.Source, eff.Target)
		if err != nil {
			return nil, err
		}
		return map[string][]any{eff.Target: items}, nil
	}
	if strings.Contains(eff.Source, "[?(") {
		m := sourceNameFilter.FindStringSubmatch(eff.Source)
		if m == nil {
			return nil, fmt.Errorf("unparseable filter in add_items source %q", eff.Source)
		}
		return filteredPoolItems(pool, unescapeFilterString(m[1]), eff.Target)
	}
	return unfilteredPoolItems(pool, eff.Target), nil
}

// sectionAbilities resolves a family change source that points into the
// display sections tree ($.sections[?(@.name=='X')]...abilities): the LAST
// name filter identifies the section (family section names are unique per
// page); its abilities array is the pool. Zero matches is template-data
// error — a silent no-op loses grants.
func sectionAbilities(sections []any, source, target string) ([]any, error) {
	filters := sectionNameFilters.FindAllStringSubmatch(source, -1)
	if len(filters) == 0 {
		return nil, fmt.Errorf("no name filter in sections source %q", source)
	}
	want := strings.ToLower(filters[len(filters)-1][1])
	var found []any
	var walk func(nodes []any)
	walk = func(nodes []any) {
		for _, n := range nodes {
			sec, ok := n.(map[string]any)
			if !ok {
				continue
			}
			if strings.ToLower(fmt.Sprint(sec["name"])) == want {
				if abs, ok := sec["abilities"].([]any); ok {
					found = append(found, abs...)
				}
			}
			if subs, ok := sec["sections"].([]any); ok {
				walk(subs)
			}
		}
	}
	walk(sections)
	if len(found) == 0 {
		return nil, fmt.Errorf("sections source %q matched no abilities", source)
	}
	items := make([]any, 0, len(found))
	for _, a := range found {
		items = append(items, itemForTarget(a, target))
	}
	return items, nil
}

var sectionNameFilters = regexp.MustCompile(`\[\?\(@\.name=='((?:[^'\\]|\\.)*)'\)\]`)

// applyAddItems appends the abilities selected by collectPoolItems to their
// containers, creating missing arrays and deduplicating by name
// (case-insensitive).
func applyAddItems(statBlock map[string]any, eff Effect, pool []any, sections []any) error {
	byTarget, err := collectPoolItems(eff, pool, sections)
	if err != nil {
		return err
	}
	for target, items := range byTarget {
		if err := appendItemsAt(statBlock, target, items); err != nil {
			return err
		}
	}
	return nil
}

// appendItemsAt appends items to the array(s) at target, creating the array
// on every match that lacks one (oi7i: Orochi's body has no list, its head
// does) and skipping items whose name already exists there. Locations
// never share item maps — a [*] target (e.g. multi-headed creatures'
// hitpoints entries) gets an independent copy per location. A target that
// neither resolves nor can be created is a template-data error (a silent
// no-op here loses abilities, as zombie's Slow once did).
func appendItemsAt(statBlock map[string]any, target string, items []any) error {
	resolved, err := resolvePath(statBlock, target)
	if err != nil {
		return fmt.Errorf("resolve add_items target %q: %w", target, err)
	}
	if len(resolved) == 0 || makesLists(target) {
		resolved = resolveOrCreate(statBlock, target)
	}
	if len(resolved) == 0 {
		return fmt.Errorf("add_items target %q does not resolve and cannot be created", target)
	}

	for i, rv := range resolved {
		batch := items
		if i > 0 {
			batch = make([]any, len(items))
			for j, item := range items {
				batch[j] = deepCopy(item)
			}
		}
		appendMissing(rv, batch)
	}
	return nil
}

// appendMissing appends items that aren't already present (alreadyThere) in the
// array at rv, coercing a non-array value to a fresh array.
func appendMissing(rv ResolvedValue, items []any) {
	arr, ok := rv.Get().([]any)
	if !ok {
		arr = []any{}
	}
	for _, item := range items {
		if name := abilityName(item); name == "" || !alreadyThere(arr, item, name) {
			arr = append(arr, item)
		}
	}
	rv.Set(arr)
}

// applyAddItem appends an item to the target array.
// Deduplicates by name (case-insensitive).
// Three forms:
//   - eff.Item is a map: append the item object directly
//   - eff.Item is a string: append the string directly (e.g., spell notes)
//   - eff.Name is set: append as string or {name: eff.Name} based on array type
//
// numericItemValue extracts a numeric "value" from an item map, if any.
func numericItemValue(m map[string]any) (float64, bool) {
	if m == nil {
		return 0, false
	}
	return toFloat64(m["value"])
}

func applyAddItem(rv ResolvedValue, eff Effect) error {
	current := rv.Get()
	arr, ok := current.([]any)
	if !ok {
		arr = []any{}
	}

	// Determine the name of the item being added for dedup.
	// Prioritize ItemMap()["name"] since that's what actually gets appended.
	addName := ""
	if m := eff.ItemMap(); m != nil {
		if n, ok := m["name"].(string); ok {
			addName = n
		}
	}
	if addName == "" {
		addName = eff.Name
	}

	// Movement entries match by movement_type, not name — the name embeds
	// the value ("swim 30 feet" vs "swim 25 feet"), so name dedup misses.
	// Published "add a X Speed" semantics keep the faster of the two: bump
	// an existing slower speed, leave an equal-or-faster one alone. Never
	// append a second entry for the same movement type.
	if m := eff.ItemMap(); m != nil {
		if mt, _ := m["movement_type"].(string); mt != "" {
			for _, el := range arr {
				em, ok := el.(map[string]any)
				if !ok {
					continue
				}
				emt, _ := em["movement_type"].(string)
				if !strings.EqualFold(emt, mt) {
					continue
				}
				newVal, hasNew := toFloat64(m["value"])
				oldVal, hasOld := toFloat64(em["value"])
				if hasNew && (!hasOld || newVal > oldVal) {
					em["value"] = m["value"]
					if n, ok := m["name"].(string); ok {
						em["name"] = n
					} else {
						setMovementName(em, m["value"])
					}
				}
				return nil
			}
		}
	}

	if addName != "" && alreadyThere(arr, eff.ItemMap(), addName) {
		rv.Set(mergeNamed(arr, eff.ItemMap(), addName))
		return nil
	}

	if m := eff.ItemMap(); m != nil {
		item := deepCopy(m).(map[string]any)
		arr = append(arr, item)
	} else if s := eff.ItemString(); s != "" {
		// Item is a string (e.g., spell notes like "damage +2 at will or +4 limited use (Elite)")
		arr = append(arr, s)
	} else if eff.Name != "" {
		// Determine if target is a string array or object array.
		if len(arr) > 0 {
			if _, isStr := arr[0].(string); isStr {
				arr = append(arr, eff.Name)
			} else {
				arr = append(arr, map[string]any{"name": eff.Name})
			}
		} else {
			arr = append(arr, eff.Name)
		}
	} else {
		return fmt.Errorf("add_item requires item or name")
	}

	rv.Set(arr)
	return nil
}

// mergeNamed adds an item whose name arr already has. Published "add X with a
// modifier equal to Y" semantics RAISE an existing lower value and keep a
// higher one (Amphibious: Stingray's Athletics +5 with Stealth +7 becomes +7).
// If either has a level_value, mergeMarked joins them. Non-value items (abilities, languages) keep dedup-skip semantics.
func mergeNamed(arr []any, item map[string]any, name string) []any {
	newVal, ok := numericItemValue(item)
	if !ok {
		return arr
	}
	if isProtection(item) {
		return addProtection(arr, item, name)
	}
	for _, el := range arr {
		m, ok := el.(map[string]any)
		if !ok || !strings.EqualFold(abilityName(m), name) {
			continue
		}
		if oldVal, hasOld := toFloat64(m["value"]); !mergeMarked(m, item) && hasOld && newVal > oldVal {
			m["value"] = newVal
		}
		break
	}
	return arr
}

// alreadyThere reports whether arr has the item being added. Every Strike is
// named Melee or Ranged, so one counts as there only when its weapon matches
// too (ph0y); anything else matches by name.
func alreadyThere(arr []any, item any, name string) bool {
	weapon, strike := strikeWeapon(item)
	if !strike {
		return arrayContainsName(arr, name)
	}
	return slices.ContainsFunc(arr, func(el any) bool {
		w, ok := strikeWeapon(el)
		return ok && strings.EqualFold(w, weapon) && strings.EqualFold(abilityName(el), name)
	})
}

// strikeWeapon is the weapon of an offensive action that is a Strike.
func strikeWeapon(a any) (weapon string, ok bool) {
	m, _ := a.(map[string]any)
	attack, ok := m["attack"].(map[string]any)
	weapon, _ = attack["weapon"].(string)
	return weapon, ok
}

// arrayContainsName checks if an array already contains an item with the given name.
// Comparison is case-insensitive since data may use inconsistent casing.
func arrayContainsName(arr []any, name string) bool {
	lower := strings.ToLower(name)
	for _, elem := range arr {
		switch v := elem.(type) {
		case string:
			if strings.ToLower(v) == lower {
				return true
			}
		case map[string]any:
			if n, ok := v["name"].(string); ok && strings.ToLower(n) == lower {
				return true
			}
		}
	}
	return false
}

// applyReplace sets the target to the given value.
func applyReplace(statBlock map[string]any, rv ResolvedValue, eff Effect, texts *textBatch) error {
	// Replacing one number with another must sync sibling/ancestor text the
	// same way adjustments do — a walk speed's display name is "25 feet",
	// and replacing only the value leaves the rendered text stale (Dwarf's
	// "Change Speed to 20 feet if higher" showed a highlighted "25 feet").
	oldVal, oldOK := toFloat64(rv.Get())
	newVal, newOK := toFloat64(eff.Value)
	rv.Set(keepKeys(rv.Get(), eff))
	if oldOK && newOK {
		texts.add(statBlock, eff.Target, rv, oldVal, newVal)
	}
	return nil
}

// keepKeys is the effect's value with its Keep keys taken from the object it
// replaces: a copy, since one effect can replace several objects (wsn5).
func keepKeys(old any, eff Effect) any {
	from, _ := old.(map[string]any)
	value, _ := eff.Value.(map[string]any)
	if len(eff.Keep) == 0 || from == nil || value == nil {
		return eff.Value
	}
	value = maps.Clone(value)
	for _, k := range eff.Keep {
		if v, ok := from[k]; ok {
			value[k] = v
		}
	}
	return value
}

// applyRemoveItem removes an item from an array by name.
// For string arrays, removes the matching string.
// For object arrays, removes objects where .name matches.
func applyRemoveItem(rv ResolvedValue, eff Effect) error {
	names, err := removalNames(eff)
	if err != nil {
		return err
	}
	current := rv.Get()
	arr, ok := current.([]any)
	if !ok {
		return nil // nothing to remove from
	}

	filtered := make([]any, 0, len(arr))
	for _, elem := range arr {
		name := elem
		if m, ok := elem.(map[string]any); ok {
			name = m["name"]
		}
		if s, ok := name.(string); !ok || !slices.Contains(names, s) {
			filtered = append(filtered, elem)
		}
	}

	rv.Set(filtered)
	return nil
}

// removalNames is what a remove_item removes: its name, or each of its names (c6b6).
func removalNames(eff Effect) ([]string, error) {
	if eff.Names == nil {
		return []string{eff.Name}, nil
	}
	if eff.Name != "" {
		return nil, errors.New("remove_item: name and names together")
	}
	if len(eff.Names) == 0 {
		return nil, errors.New("remove_item: names must be a non-empty list of strings")
	}
	return eff.Names, nil
}

// checkRemovals fails a change on a malformed remove_item before anything in it applies, even one that
// wouldn't have run: its target resolves to nothing, or its conditional is false.
func checkRemovals(effects []Effect) error {
	for _, eff := range effects {
		if eff.Operation == "remove_item" {
			if _, err := removalNames(eff); err != nil {
				return err
			}
		}
	}
	return nil
}

// applyRemoveAllExcept keeps only array items matching a field value and removes the rest.
// Currently supports matching by movement_type (used by Ghost template to keep only fly speed).
func applyRemoveAllExcept(rv ResolvedValue, eff Effect) error {
	current := rv.Get()
	arr, ok := current.([]any)
	if !ok {
		return nil
	}

	if eff.MovementType == "" {
		return fmt.Errorf("remove_all_except: movement_type required")
	}

	filtered := make([]any, 0, len(arr))
	for _, elem := range arr {
		if m, ok := elem.(map[string]any); ok {
			if mt, ok := m["movement_type"].(string); ok && strings.EqualFold(mt, eff.MovementType) {
				filtered = append(filtered, elem)
			}
		}
	}

	rv.Set(filtered)
	return nil
}

// applyReplaceHighestWith replaces the highest-value speed with a new movement type.
// Used by Ghost template to replace the fastest speed with fly speed.
func applyReplaceHighestWith(rv ResolvedValue, eff Effect) error {
	current := rv.Get()
	arr, ok := current.([]any)
	if !ok {
		return nil
	}

	// Find the element with the highest "value" field
	maxIdx := -1
	maxVal := math.Inf(-1)
	for i, elem := range arr {
		if m, ok := elem.(map[string]any); ok {
			if v, ok := toFloat64(m["value"]); ok && v > maxVal {
				maxVal = v
				maxIdx = i
			}
		}
	}

	m := eff.ItemMap()
	// Already that movement type: nothing changes, and rebuilding would
	// drop fields the engine doesn't know (Monster Lab's lab_id).
	if maxIdx < 0 || m == nil || sameMovementType(arr[maxIdx].(map[string]any), m) {
		return nil
	}
	// Replace the highest speed with the new item, preserving the value
	newItem := deepCopy(m).(map[string]any)
	newItem["value"] = maxVal
	// Generate the name field (e.g., "fly 35 feet")
	if mt, ok := newItem["movement_type"].(string); ok {
		newItem["name"] = fmt.Sprintf("%s %d feet", mt, int(maxVal))
	}
	arr[maxIdx] = newItem
	rv.Set(arr)
	return nil
}

// sameMovementType reports whether two speed entries share a non-empty
// movement_type (case-insensitive).
func sameMovementType(a, b map[string]any) bool {
	at, _ := a["movement_type"].(string)
	bt, _ := b["movement_type"].(string)
	return at != "" && strings.EqualFold(at, bt)
}

// diceFormula matches "NdX" with an optional flat modifier, e.g. "2d8+9".
var diceFormula = regexp.MustCompile(`^(\d+)d(\d+)([+-]\d+)?$`)

// displayTextKeys are the stat-block string fields that carry a rendered copy of a
// number and must track the value they render — everything else that reads as a
// number is a value stored as a string and must never be text-synced. See
// textBatch.
var displayTextKeys = map[string]bool{"name": true, "text": true, "formula": true}

// dcTextKeys are the ability sentences that repeat a save's DC. They hold other
// numbers too, so only a changed dc is synced there.
var dcTextKeys = map[string]bool{
	"effect": true, "success": true, "failure": true, "critical_success": true, "critical_failure": true,
}

// diceCand is a damage entry eligible for conversion to the target type.
type diceCand struct {
	idx        int
	m          map[string]any
	count, die int
	mod        string
}

// isRider reports whether a damage entry is a rider (persistent or splash)
// rather than part of the Strike's own damage dice.
func isRider(m map[string]any) bool {
	p, _ := m["persistent"].(bool)
	s, _ := m["splash"].(bool)
	return p || s
}

// scanDiceCandidates walks a damage array and returns the entries eligible for
// conversion to newType, plus the Strike's total die count for rule-branch
// selection. Rider entries are skipped entirely. Entries already of the target
// type count toward the total (the Strike does deal those dice) but are not
// candidates.
func scanDiceCandidates(arr []any, newType string) (cands []diceCand, total int) {
	for i, elem := range arr {
		m, ok := elem.(map[string]any)
		if !ok || isRider(m) {
			continue
		}
		f, _ := m["formula"].(string)
		g := diceFormula.FindStringSubmatch(f)
		if g == nil {
			continue
		}
		// Atoi cannot fail: diceFormula only captures digit runs, and real
		// formulas are far below the int range.
		n, _ := strconv.Atoi(g[1])
		total += n
		if dt, _ := m["damage_type"].(string); dt == newType {
			continue
		}
		die, _ := strconv.Atoi(g[2])
		cands = append(cands, diceCand{idx: i, m: m, count: n, die: die, mod: g[3]})
	}
	return cands, total
}

// applyReplaceOneDie implements the elemental damage conversion rule:
// "If the creature's Strikes deal more than one die of damage, change one die
// to <type> damage. If not, add 1 <type> damage to its Strikes."
//
// Per damage array (one Strike), with dice counted by scanDiceCandidates:
//   - 2+ dice: split one die off the first 2+ die candidate (the flat
//     modifier stays with the original entry, the new-type die is inserted
//     right after it), or convert the last single-die candidate; a Strike
//     whose dice are already all the target type is left unchanged
//   - exactly one die: append a flat 1 damage entry
//   - no dice (effect-only strikes) → no change
func applyReplaceOneDie(rv ResolvedValue, eff Effect) error {
	newType, ok := eff.Value.(string)
	if !ok {
		return fmt.Errorf("replace_one_die: value must be a string, got %T", eff.Value)
	}
	arr, ok := rv.Get().([]any)
	if !ok || len(arr) == 0 {
		return nil
	}

	cands, total := scanDiceCandidates(arr, newType)
	if total == 0 {
		return nil
	}

	newEntry := func(formula string) map[string]any {
		return map[string]any{
			"damage_type": newType,
			"formula":     formula,
			"subtype":     "attack_damage",
			"type":        "stat_block_section",
		}
	}

	if total == 1 {
		rv.Set(append(arr, newEntry("1")))
		return nil
	}
	for _, c := range cands {
		if c.count >= 2 {
			c.m["formula"] = fmt.Sprintf("%dd%d%s", c.count-1, c.die, c.mod)
			out := make([]any, 0, len(arr)+1)
			out = append(out, arr[:c.idx+1]...)
			out = append(out, newEntry(fmt.Sprintf("1d%d", c.die)))
			out = append(out, arr[c.idx+1:]...)
			rv.Set(out)
			return nil
		}
	}
	if len(cands) == 0 {
		return nil // 2+ dice but all already the target type
	}
	// 2+ dice but every candidate is a single die: convert the last one.
	cands[len(cands)-1].m["damage_type"] = newType
	return nil
}

// applySetReach reduces an attack's reach (Miniature semantics).
//
// With a numeric value, each existing Reach trait on the attack is lowered
// to that many feet; attacks without a Reach trait are untouched — their
// reach is implied by the creature's size, not stored on the attack.
//
// With an object value {"baseline": B, "notable": N}, the effect encodes the
// full Tiny reach rule for melee attacks: attacks WITH a Reach trait are
// lowered to N feet, and attacks WITHOUT one — whose reach is the implicit
// baseline — gain a copy of eff.Item (the canonical Reach trait object,
// carried in the template data like Miniature's size-trait replaces) with
// its value set to "B feet". Ranged attacks are never touched: reach is a
// melee concept, and a synthesized Reach trait would corrupt them.
//
// In both forms set_reach only ever reduces, and only the trait's value is
// rewritten: its text is glossary rules prose, not a value display.
func applySetReach(rv ResolvedValue, eff Effect) error {
	baseline, notable, reachItem, err := setReachValues(eff)
	if err != nil {
		return err
	}
	attack, ok := rv.Get().(map[string]any)
	if !ok {
		return nil
	}
	if reachItem != nil && attack["attack_type"] != "melee" {
		return nil
	}
	traits, _ := attack["traits"].([]any)
	found := lowerReachTraits(traits, notable)
	if reachItem != nil && !found {
		// Baseline strike: synthesize its own copy of the Reach trait —
		// each attack must get an independent map.
		newTrait := deepCopy(reachItem).(map[string]any)
		newTrait["value"] = fmt.Sprintf("%d feet", baseline)
		attack["traits"] = append(traits, newTrait)
	}
	return nil
}

// lowerReachTraits reduces every Reach trait in traits to notable feet and
// reports whether any Reach trait exists. set_reach only ever reduces: a
// Tiny creature's existing "Reach 0 feet" must not be raised to 5.
func lowerReachTraits(traits []any, notable int) (found bool) {
	for _, tr := range traits {
		m, ok := tr.(map[string]any)
		if !ok || m["name"] != "Reach" {
			continue
		}
		found = true
		if old, okOld := m["value"].(string); okOld {
			var oldFeet int
			if _, err := fmt.Sscanf(old, "%d", &oldFeet); err == nil && oldFeet <= notable {
				continue
			}
		}
		m["value"] = fmt.Sprintf("%d feet", notable)
	}
	return found
}

// setReachValues decodes the two set_reach value forms. Numeric → lower
// existing Reach traits to that value (reachItem is nil). {"baseline": B,
// "notable": N} → baseline-synthesis form, which additionally requires
// eff.Item to be the Reach trait object to synthesize — a missing or
// non-object item is a malformed template and errors rather than silently
// skipping the baseline half of the rule. Returning the validated map makes
// the synthesis invariant structural: a non-nil reachItem IS the trait.
func setReachValues(eff Effect) (baseline, notable int, reachItem map[string]any, err error) {
	if v, ok := toFloat64(eff.Value); ok {
		return 0, int(v), nil, nil
	}
	obj, ok := eff.Value.(map[string]any)
	if !ok {
		return 0, 0, nil, fmt.Errorf(
			"set_reach: value must be numeric or a {baseline, notable} object, got %T (%v)",
			eff.Value, eff.Value)
	}
	b, okB := toFloat64(obj["baseline"])
	n, okN := toFloat64(obj["notable"])
	if !okB || !okN {
		return 0, 0, nil, fmt.Errorf(
			"set_reach: object value needs numeric baseline and notable, got %v", obj)
	}
	item := eff.ItemMap()
	if item == nil {
		return 0, 0, nil, fmt.Errorf(
			"set_reach: baseline form requires item to be the Reach trait object "+
				"to synthesize, got %T (%v)", eff.Item, eff.Item)
	}
	return int(b), int(n), item, nil
}

// averageDamage returns the expected value of a dice formula ("2d8+4" →
// 13); flat numbers return themselves, unparseable formulas return -1 so
// they never win the lowest-strike comparison. Atoi cannot fail on the
// regex captures: diceFormula only captures digit runs (with an optional
// sign), far below the int range.
func averageDamage(formula string) float64 {
	if g := diceFormula.FindStringSubmatch(formula); g != nil {
		n, _ := strconv.Atoi(g[1])
		die, _ := strconv.Atoi(g[2])
		mod := 0
		if g[3] != "" {
			mod, _ = strconv.Atoi(g[3])
		}
		return float64(n)*(float64(die)+1)/2 + float64(mod)
	}
	if v, err := strconv.Atoi(formula); err == nil {
		return float64(v)
	}
	return -1
}

// meleeStrike returns the wrapper of the melee attack whose first damage entry
// has the best average, the first of equals, among those only accepts; nil when
// there is none.
func meleeStrike(actions []any, better func(avg, best float64) bool, only func(atk map[string]any) bool) map[string]any {
	var best map[string]any
	bestAvg := 0.0
	for _, a := range actions {
		w, _ := a.(map[string]any)
		atk, _ := w["attack"].(map[string]any)
		if atk["attack_type"] != "melee" || !only(atk) {
			continue
		}
		avg := firstDamageAverage(atk)
		if avg >= 0 && (best == nil || better(avg, bestAvg)) {
			best, bestAvg = w, avg
		}
	}
	return best
}

// firstDamageAverage is averageDamage of the attack's first damage entry, -1 when it has none.
func firstDamageAverage(atk map[string]any) float64 {
	dmg, _ := atk["damage"].([]any)
	if len(dmg) == 0 {
		return -1
	}
	first, _ := dmg[0].(map[string]any)
	f, _ := first["formula"].(string)
	return averageDamage(f)
}

// weaponContains reports whether weapon wp contains want as a contiguous
// word sequence, case-insensitively: "snake fangs" contains "fangs",
// "+1 clan dagger" contains "clan dagger".
func weaponContains(wp, want string) bool {
	wpWords := strings.Fields(strings.ToLower(wp))
	wantWords := strings.Fields(strings.ToLower(want))
	if len(wantWords) == 0 || len(wpWords) < len(wantWords) {
		return false
	}
	for i := 0; i+len(wantWords) <= len(wpWords); i++ {
		match := true
		for j := range wantWords {
			if wpWords[i+j] != wantWords[j] {
				match = false
				break
			}
		}
		if match {
			return true
		}
	}
	return false
}

// hasWeapon reports whether any attack in actions uses one of the weapons —
// a creature with "snake fangs" or "+1 clan dagger" already has fangs /
// a clan dagger for dedup purposes.
func hasWeapon(actions []any, weapons []string) bool {
	for _, a := range actions {
		w, ok := a.(map[string]any)
		if !ok {
			continue
		}
		atk, ok := w["attack"].(map[string]any)
		if !ok {
			continue
		}
		wp, _ := atk["weapon"].(string)
		for _, want := range weapons {
			if weaponContains(wp, want) {
				return true
			}
		}
	}
	return false
}

// applyAddStrike adds a natural Strike derived from the creature's lowest
// melee Strike (the NPC Core "jaws Strike... deals damage equal to the
// creature's lowest melee Strike" pattern, also tengu's beak and vampire's
// fangs). Item carries the config: weapon (required), damage_type, traits
// (replacing the source strike's — a natural attack doesn't inherit weapon
// properties), and skip_if_weapons for the vampire-style dedup. Creatures
// with no melee Strike are skipped: there is nothing to derive from.
// strike_copy.go has the optional copy and extra_damage.
func applyAddStrike(rv ResolvedValue, eff Effect) error {
	cfg := eff.ItemMap()
	if cfg == nil {
		return fmt.Errorf("add_strike requires an item config")
	}
	weapon, _ := cfg["weapon"].(string)
	if weapon == "" {
		return fmt.Errorf("add_strike: item.weapon is required")
	}
	if err := checkStrikeCopy(cfg); err != nil {
		return err
	}
	actions, ok := rv.Get().([]any)
	if !ok {
		slog.Warn("add_strike target is not an action list, skipped", "weapon", weapon)
		return nil
	}

	if hasWeapon(actions, append(stringsIn(cfg["skip_if_weapons"]), weapon)) {
		return nil
	}
	source, cut := strikeSource(actions, cfg["copy"])
	if source == nil {
		slog.Warn("add_strike skipped: creature has no usable melee Strike", "weapon", weapon)
		return nil
	}

	wrapper := deepCopy(source).(map[string]any)
	atk := wrapper["attack"].(map[string]any)
	atk["weapon"] = weapon
	atk["traits"] = strikeTraits(cfg["traits"])

	entry := copiedDamage(source["attack"].(map[string]any), cfg["damage_type"])
	if cut {
		entry["formula"] = threeQuarters(entry["formula"].(string))
	}
	extra, _ := deepCopy(cfg["extra_damage"]).([]any)
	atk["damage"] = append([]any{entry}, extra...)
	if cfg["copy"] != nil {
		setAttackPenalty(atk)
	}
	eff.reachAll(atk)
	rv.Set(append(actions, wrapper))
	return nil
}

func stringsIn(list any) []string {
	items, _ := list.([]any)
	var out []string
	for _, item := range items {
		if s, ok := item.(string); ok {
			out = append(out, s)
		}
	}
	return out
}

// copiedDamage is the source Strike's first damage entry, with damageType's type if it is set. Property-rune riders,
// Grab-style effects and persistent entries after it belong to the source weapon, not the new natural attack.
func copiedDamage(source map[string]any, damageType any) map[string]any {
	first := source["damage"].([]any)[0].(map[string]any)
	entry := map[string]any{
		"damage_type": first["damage_type"],
		"formula":     first["formula"],
		"subtype":     "attack_damage",
		"type":        "stat_block_section",
	}
	if p, _ := first["persistent"].(bool); p {
		// persistent is a property of the copied primary damage, not a rider
		entry["persistent"] = true
	}
	if dt, _ := damageType.(string); dt != "" {
		entry["damage_type"] = dt
	}
	return entry
}

// strikeTraits builds an attack trait list from an add_strike config: each
// entry is a trait name string or a {name, value} map (Versatile B style).
func strikeTraits(raw any) []any {
	traits := []any{}
	entries, _ := raw.([]any)
	for _, tr := range entries {
		switch v := tr.(type) {
		case string:
			traits = append(traits, map[string]any{"name": v, "type": "stat_block_section"})
		case map[string]any:
			t := deepCopy(v).(map[string]any)
			t["type"] = "stat_block_section"
			traits = append(traits, t)
		}
	}
	return traits
}

// sameMap checks if two values point to the same underlying map by pointer.
func sameMap(a, b any) bool {
	va := reflect.ValueOf(a)
	vb := reflect.ValueOf(b)
	if va.Kind() != reflect.Map || vb.Kind() != reflect.Map {
		return false
	}
	return va.Pointer() == vb.Pointer()
}

func containsWildcard(path string) bool {
	return strings.Contains(path, "[*]")
}

// ErrBadSelection marks caller mistakes in the selections payload
// (unknown id, duplicate, out-of-range option) — handlers map it to 400.
var ErrBadSelection = errors.New("bad selection")

// selectRef pairs a surfaced selection with its source change/effect.
type selectRef struct {
	change Change
	eff    Effect
}

// SelectionChoice is one answered selection from the apply request.
type SelectionChoice struct {
	ID            string      `json:"id"`
	OptionIndices []int       `json:"option_indices,omitempty"`
	Effects       []Effect    `json:"effects,omitempty"`
	SpellSwaps    []SpellSwap `json:"spell_swaps,omitempty"`
	// Skill answers a choose_skill selection (Corrupt's official bully):
	// the engine templates it into the granted ability's text and name.
	Skill string `json:"skill,omitempty"`
	// Record and Answers are for a choose_deity option, which only the JS engine knows.
	Record  *RecordRef      `json:"record,omitempty"`
	Answers json.RawMessage `json:"answers,omitempty"`
}

// RecordRef names a published entry. The entry id is read first, then the game id.
type RecordRef struct {
	EntryID string `json:"entry_id,omitempty"`
	GameID  string `json:"game_id,omitempty"`
	Version string `json:"version,omitempty"`
	Name    string `json:"name,omitempty"`
}

// listed reports whether the patch document lists a selection: always when its conditional holds, and when it
// doesn't, only while chosen picks something for it. An empty answer, such as one a client sends to clear a
// choice, picks nothing.
func listed(id string, unmet bool, chosen []SelectionChoice) bool {
	return !unmet || slices.ContainsFunc(chosen, func(c SelectionChoice) bool {
		return c.ID == id && (len(c.OptionIndices) > 0 || len(c.Effects) > 0 || len(c.SpellSwaps) > 0 || strings.TrimSpace(c.Skill) != "")
	})
}

// applySelections applies the chosen options for each answered selection,
// producing one patch group per selection (attributed to the selection's
// change text so the display can highlight and name it). It adds each picked
// option's removal that finds nothing to missing.
func applySelections(working, statBlock map[string]any, chosen []SelectionChoice, byID map[string]selectRef, pool []any, sections []any, resolver SpellResolver, missing *[]MissingRemoval) ([]PatchGroup, []string, error) {
	var groups []PatchGroup
	var appliedIDs []string
	seen := map[string]bool{}
	for _, choice := range chosen {
		if seen[choice.ID] {
			return nil, nil, fmt.Errorf("%w: selection %q answered twice", ErrBadSelection, choice.ID)
		}
		seen[choice.ID] = true
		ref, ok := byID[choice.ID]
		if !ok {
			return nil, nil, fmt.Errorf("%w: selection %q does not exist on this template", ErrBadSelection, choice.ID)
		}
		effects := append([]Effect{}, choice.Effects...)
		choicePool := pool
		var skillRenames map[string]string
		if choice.Skill != "" {
			choice.Skill = strings.TrimSpace(choice.Skill)
			action, _ := ref.eff.Selection["action"].(string)
			if action != "choose_skill" {
				return nil, nil, fmt.Errorf("%w: selection %q does not take a skill", ErrBadSelection, choice.ID)
			}
			if !skillNameRe.MatchString(choice.Skill) {
				return nil, nil, fmt.Errorf("%w: invalid skill name %q", ErrBadSelection, choice.Skill)
			}
			choicePool, skillRenames = poolWithSkillTemplated(pool, choice.Skill)
			// A skill answer implies the selection's sole option when the
			// client sent no explicit option indices.
			if len(choice.OptionIndices) == 0 && len(effects) == 0 {
				opts, _ := ref.eff.Selection["options"].([]any)
				if len(opts) == 0 {
					return nil, nil, fmt.Errorf("%w: selection %q has no options to apply", ErrBadSelection, choice.ID)
				}
				if len(opts) > 1 {
					return nil, nil, fmt.Errorf("%w: selection %q has %d options; send option_indices with the skill",
						ErrBadSelection, choice.ID, len(opts))
				}
				parsed, err := pickedEffects(opts, 0, ref.eff.Target)
				if err != nil {
					return nil, nil, fmt.Errorf("%w: selection %q: %v", ErrBadSelection, choice.ID, err)
				}
				effects = append(effects, parsed...)
			}
		}
		if len(choice.SpellSwaps) > 0 {
			swapEffs, err := spellSwapEffects(statBlock, ref, choice.SpellSwaps, resolver)
			if err != nil {
				return nil, nil, fmt.Errorf("selection %q: %w", choice.ID, err)
			}
			effects = append(effects, swapEffs...)
		}
		if len(choice.OptionIndices) > 0 {
			opts, _ := ref.eff.Selection["options"].([]any)
			if maxOpts, ok := selectionMax(ref.eff.Selection); ok && len(choice.OptionIndices) > maxOpts {
				return nil, nil, fmt.Errorf("%w: selection %q allows at most %d option(s), got %d",
					ErrBadSelection, choice.ID, maxOpts, len(choice.OptionIndices))
			}
			seenIdx := map[int]bool{}
			for _, idx := range choice.OptionIndices {
				if seenIdx[idx] {
					return nil, nil, fmt.Errorf("%w: selection %q: option %d chosen twice", ErrBadSelection, choice.ID, idx)
				}
				seenIdx[idx] = true
				if idx < 0 || idx >= len(opts) {
					return nil, nil, fmt.Errorf("%w: selection %q: option index %d out of range (%d options)",
						ErrBadSelection, choice.ID, idx, len(opts))
				}
				parsed, err := pickedEffects(opts, idx, ref.eff.Target)
				if err != nil {
					return nil, nil, fmt.Errorf("%w: selection %q option %d: %v", ErrBadSelection, choice.ID, idx, err)
				}
				effects = append(effects, parsed...)
			}
		}
		if len(effects) == 0 {
			continue
		}
		// choose_skill renamed the templated pool ability — rewrite
		// name-filtered sources AFTER all effect assembly so explicit
		// option_indices effects are covered too. The needle is the raw
		// authored literal (data sources are written unescaped); the
		// replacement is escaped for the filter parser.
		if len(skillRenames) > 0 {
			for i := range effects {
				if effects[i].Source == "" {
					continue
				}
				for oldName, newName := range skillRenames {
					effects[i].Source = strings.ReplaceAll(effects[i].Source,
						"=='"+oldName+"'", "=='"+escapeFilterName(newName)+"'")
				}
			}
		}
		beforeBytes, err := json.Marshal(working)
		if err != nil {
			return nil, nil, fmt.Errorf("selection %q: marshal before: %w", choice.ID, err)
		}
		// Each effect applies as its own change: within one change,
		// non-accumulating ops sharing target+operation collapse to
		// first-match, which would silently drop multi-option picks.
		for _, eff := range effects {
			eff.reaches = ref.eff.reaches
			*missing = append(*missing, missingRemoval(statBlock, choice.ID, eff)...)
			selChange := Change{
				ChangeCategory: ref.change.ChangeCategory,
				Text:           ref.change.Text,
				Effects:        []Effect{eff},
			}
			if err := applyChange(statBlock, selChange, choicePool, sections); err != nil {
				return nil, nil, fmt.Errorf("apply selection %q: %w", choice.ID, err)
			}
		}
		afterBytes, err := json.Marshal(working)
		if err != nil {
			return nil, nil, fmt.Errorf("selection %q: marshal after: %w", choice.ID, err)
		}
		patch, err := jsondiff.CompareJSON(beforeBytes, afterBytes)
		if err != nil {
			return nil, nil, fmt.Errorf("diff selection %q: %w", choice.ID, err)
		}
		if len(patch) > 0 {
			ops := make([]Operation, len(patch))
			for i, op := range patch {
				ops[i] = Operation{Op: op.Type, Path: op.Path, Value: op.Value}
			}
			groups = append(groups, PatchGroup{
				ChangeCategory: ref.change.ChangeCategory,
				Description:    ref.change.Text,
				SelectionID:    choice.ID,
				Operations:     ops,
			})
			appliedIDs = append(appliedIDs, choice.ID)
		}
	}
	if appliedIDs == nil {
		appliedIDs = []string{}
	}
	return groups, appliedIDs, nil
}

// selectionMax reads selection.max as an int when present.
func selectionMax(sel map[string]any) (int, bool) {
	if v, ok := toFloat64(sel["max"]); ok && v > 0 {
		return int(v), true
	}
	return 0, false
}

// pickedEffects is effectsFromOption for a picked option: each effect carries the option's index.
func pickedEffects(opts []any, idx int, target string) ([]Effect, error) {
	effects, err := effectsFromOption(opts[idx], target)
	for i := range effects {
		effects[i].Option = &idx
	}
	return effects, err
}

// effectsFromOption parses a selection option: a single effect object, a
// {"effects": [...]} bundle (badge-mirrored trait options), or a bare
// named object (shipped metal/vampire options are ability objects with no
// operation) — the latter becomes add_item of that object at the
// selection's target.
func effectsFromOption(opt any, target string) ([]Effect, error) {
	raw, err := json.Marshal(opt)
	if err != nil {
		return nil, err
	}
	var bundle struct {
		Effects []Effect `json:"effects"`
	}
	if err := json.Unmarshal(raw, &bundle); err == nil && len(bundle.Effects) > 0 {
		return bundle.Effects, nil
	}
	var single Effect
	if err := json.Unmarshal(raw, &single); err != nil {
		return nil, err
	}
	if single.Operation == "" {
		if m, ok := opt.(map[string]any); ok {
			if name, _ := m["name"].(string); name != "" && target != "" {
				return []Effect{{Operation: "add_item", Target: target, Item: m}}, nil
			}
		}
		return nil, fmt.Errorf("option has no operation and no name/target to add")
	}
	return []Effect{single}, nil
}
