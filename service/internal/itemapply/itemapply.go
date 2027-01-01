// Package itemapply applies a rune, material, or spell to an item and returns the
// modified item — the write side of "what can I apply to this?". Rune effects reuse
// the template engine (they share its effect vocabulary); materials and spells are
// non-engine state changes. Every apply is boundary-checked through the eligibility
// package: runes reuse RuneEligible (the exact predicate the read side's BuildRunes
// uses, so they can't drift); materials and spells enforce their host/rank/cantrip
// boundaries via MaterialEligible / SpellFits at apply time. So the API is the single
// authority: an ineligible apply is refused (ErrIneligible → 409), not silently
// performed. Pure/testable; the handler wires the DB + S3 fetches.
package itemapply

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"reflect"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/521studios/pfsrd2-data-api/internal/eligibility"
	"github.com/521studios/pfsrd2-data-api/internal/template"
)

// ErrIneligible wraps a boundary refusal (the effect can't legally apply to the
// item) so the handler maps it to 409 Conflict, distinct from a 500 data-integrity
// error like a malformed document. It is the eligibility package's sentinel, so a
// refusal from either the boundary predicates or this package compares equal.
var ErrIneligible = eligibility.ErrIneligible

// Kind classifies the thing being applied, derived from the effect entry.
type Kind int

const (
	KindUnknown Kind = iota
	KindRune
	KindMaterial
	KindSpell
)

// KindOf reports what an effect entry is: a rune (equipment with rune_host), a
// material (equipment with a material block), or a spell (type "spells").
func KindOf(effectType string, attrs json.RawMessage) Kind {
	if effectType == "spells" {
		return KindSpell
	}
	var probe struct {
		RuneHost         string          `json:"rune_host"`
		MaterialUseHost  string          `json:"material_use_host"`
		MaterialPrecious *bool           `json:"material_precious"`
		MaterialGrades   json.RawMessage `json:"material_grades"`
	}
	_ = json.Unmarshal(attrs, &probe)
	switch {
	case probe.RuneHost != "":
		return KindRune
	case probe.MaterialUseHost != "" || probe.MaterialPrecious != nil || len(probe.MaterialGrades) > 0:
		return KindMaterial
	}
	return KindUnknown
}

// normalizeTarget rewrites a rune effect's target from doc-relative
// ("$.stat_block.offense…") to the stat_block-relative form the engine expects
// ("$.offense…"); monster-template effects already use the short form.
func normalizeTarget(t string) string {
	if strings.HasPrefix(t, "$.stat_block.") {
		return "$." + strings.TrimPrefix(t, "$.stat_block.")
	}
	return t
}

// RuneVariantEffects returns the effects for the requested grade level of a rune,
// with targets normalized for the engine. grade<=0 selects the single/first grade.
// The rune doc is the full item JSON (map with stat_block.variants[].effects, or
// stat_block.effects for an ungraded rune). A property rune carries its mechanics
// as prose, so its grade has no effects: that returns nil effects, not an error,
// and the apply only records the rune (AppendRune).
func RuneVariantEffects(runeDoc map[string]any, grade int) ([]template.Effect, string, error) {
	sb, _ := runeDoc["stat_block"].(map[string]any)
	if sb == nil {
		return nil, "", fmt.Errorf("rune has no stat_block")
	}
	v, err := selectVariant(sb, grade)
	if err != nil {
		return nil, "", err
	}
	label, _ := v["name"].(string)
	if v["effects"] == nil {
		return nil, label, nil
	}
	effs, err := decodeEffects(v["effects"])
	if err != nil {
		return nil, "", err
	}
	for i := range effs {
		effs[i].Target = normalizeTarget(effs[i].Target)
		if effs[i].Operation == "add_item" && effs[i].ItemMap() == nil {
			return nil, "", fmt.Errorf("%s has an add_item effect without an item", label)
		}
	}
	return effs, label, nil
}

// selectVariant picks a graded rune's variant (or the stat_block itself for an
// ungraded rune, whose effects/level/price sit there). grade<=0 means "unspecified"
// and takes the first (lowest) grade; an explicit grade that matches no variant is an
// error rather than a silent downgrade.
func selectVariant(sb map[string]any, grade int) (map[string]any, error) {
	variants, _ := sb["variants"].([]any)
	if len(variants) == 0 {
		return sb, nil // ungraded rune
	}
	if grade > 0 {
		if vm := variantAtLevel(variants, grade); vm != nil {
			return vm, nil
		}
		return nil, fmt.Errorf("this rune has no grade at level %d", grade)
	}
	first, _ := variants[0].(map[string]any) // unspecified → first (lowest) grade
	if first == nil {
		return nil, fmt.Errorf("rune has a malformed variant")
	}
	return first, nil
}

func variantAtLevel(variants []any, level int) map[string]any {
	for _, v := range variants {
		vm, _ := v.(map[string]any)
		if lvl, ok := vm["level"].(float64); ok && int(lvl) == level {
			return vm
		}
	}
	return nil
}

// Ref is the index entry of the rune or material being applied.
type Ref struct {
	Name            string
	AonID           *int64
	GameID, EntryID string // EntryID is "" on an index without entry ids
}

// addIDs writes the entry's ids on rec under the names a document's own ids have, so
// a reader of the finished item can link what was applied. An id it lacks is left out.
func (r Ref) addIDs(rec map[string]any) {
	rec["game-id"] = r.GameID
	if r.EntryID != "" {
		rec["entry-id"] = r.EntryID
	}
	if r.AonID != nil {
		rec["aonid"] = *r.AonID
		rec["game-obj"] = "Equipment" // every rune and material is equipment (KindOf)
	}
}

// ErrBadItem marks an item document a rune can't be recorded on (no stat_block,
// or a stat_block.runes that isn't a list): a client error (400), checked before
// anything is applied.
var ErrBadItem = errors.New("bad item")

// CheckRunesTarget reports whether AppendRune can record onto itemDoc. A null
// runes counts as empty.
func CheckRunesTarget(itemDoc map[string]any) error {
	sb, ok := itemDoc["stat_block"].(map[string]any)
	if !ok {
		return fmt.Errorf("%w: item has no stat_block", ErrBadItem)
	}
	if v, has := sb["runes"]; has && v != nil {
		if _, ok := v.([]any); !ok {
			return fmt.Errorf("%w: stat_block.runes must be a list", ErrBadItem)
		}
	}
	return nil
}

// Limits on a rune's choices: a few short words, well above what any rune prints.
const (
	maxChoices      = 8
	maxChoiceValues = 20
	maxChoiceLen    = 100 // bytes, for a key or a value
)

// ParseChoices reads what was chosen when a rune was made, a JSON object from what's
// chosen to the answer or list of answers: {"damage_type":"fire"}. It checks shape and
// size only, never whether the book allows the answer (521-architect content-ref.md).
// An empty raw or an empty object is no choices (nil).
func ParseChoices(raw string) (map[string]any, error) {
	if raw == "" {
		return nil, nil
	}
	var choices map[string]any
	if err := json.Unmarshal([]byte(raw), &choices); err != nil {
		return nil, fmt.Errorf("choices must be a JSON object: %w", err)
	}
	if len(choices) == 0 {
		return nil, nil
	}
	if len(choices) > maxChoices {
		return nil, fmt.Errorf("choices takes at most %d keys", maxChoices)
	}
	for k, v := range choices {
		if !choiceWord(k) || !choiceAnswer(v) {
			return nil, fmt.Errorf("choices: each key and answer must be 1 to %d bytes of text, and a list must have 1 to %d answers",
				maxChoiceLen, maxChoiceValues)
		}
	}
	return choices, nil
}

func choiceWord(s string) bool {
	return strings.TrimSpace(s) != "" && len(s) <= maxChoiceLen
}

func choiceAnswer(v any) bool {
	list, ok := v.([]any)
	if !ok {
		list = []any{v}
	}
	if len(list) == 0 || len(list) > maxChoiceValues {
		return false
	}
	for _, el := range list {
		if s, ok := el.(string); !ok || !choiceWord(s) {
			return false
		}
	}
	return true
}

// Host is what AppendRune needs to know of the plain item.
type Host struct {
	Level     int  // to fall back to when a lower grade replaces a higher
	Handwraps bool // the rune's requires are recorded, to check on each attack
}

// AppendRune records an applied rune on the item, in stat_block.runes (created if
// absent): {name, level, price, form, slot, edition, effects_complete} and ref's ids, plus choices when there are
// any, and the rune's requires on handwraps. A weapon's runes were checked when etched.
func AppendRune(itemDoc, runeDoc map[string]any, grade int, ref Ref, choices map[string]any, host Host) error {
	sb, ok := itemDoc["stat_block"].(map[string]any)
	if !ok {
		return fmt.Errorf("item has no stat_block")
	}
	rsb, _ := runeDoc["stat_block"].(map[string]any)
	if rsb == nil {
		return fmt.Errorf("rune has no stat_block")
	}
	v, err := selectVariant(rsb, grade)
	if err != nil {
		return err
	}
	rec := runeRecord(runeDoc, rsb, v)
	ref.addIDs(rec)
	addEtching(rec, rsb, choices, host)
	runes, _ := sb["runes"].([]any)
	newCp, priced := priceCp(rec["price"])
	// A fundamental rune fills its slot once: +1 → +2 potency replaces the +1
	// record and charges only the difference (7r9w). So does a property rune etched
	// again, at any grade; the damage it added goes too (1n3n5).
	if i := replacedIndex(runes, rec); i >= 0 {
		old := runes[i].(map[string]any)
		if oldCp, ok := priceCp(old["price"]); ok {
			newCp, priced = newCp-oldCp, true
		}
		runes[i] = rec
		dropLevel(sb, runes, old["level"], host.Level)
		dropRuneDamage(sb, baseRune(rec["name"]))
	} else {
		sb["runes"] = append(runes, rec)
	}
	raiseLevel(sb, rec["level"])
	if priced {
		addCp(sb, newCp)
	}
	return nil
}

// addEtching writes on rec what this etching of the rune adds to it: the choices made,
// and on handwraps the rune's requires.
func addEtching(rec, rsb, choices map[string]any, host Host) {
	if len(choices) > 0 {
		rec["choices"] = choices
	}
	rune, _ := rsb["rune"].(map[string]any)
	if requires, ok := rune["requires"]; ok && host.Handwraps {
		rec["requires"] = requires
	}
}

// replacedIndex is the index of the recorded rune that rec takes the place of, or -1:
// for a fundamental rune the one in its slot, for a property rune the same rune at any
// grade and in either edition. Other choices make it another rune.
func replacedIndex(runes []any, rec map[string]any) int {
	return slices.IndexFunc(runes, func(r any) bool {
		old, ok := r.(map[string]any)
		if !ok || (old["form"] == "fundamental") != (rec["form"] == "fundamental") {
			return false
		}
		if rec["form"] == "fundamental" {
			slot, _ := rec["slot"].(string)
			return slot != "" && old["slot"] == slot
		}
		name := baseRune(rec["name"])
		if rec["choices"] == nil && stackingRunes[name] {
			return false
		}
		return baseRune(old["name"]) == name && reflect.DeepEqual(old["choices"], rec["choices"])
	})
}

// stackingRunes print that several can be etched on one armor, each for its own damage
// type. Without choices the types aren't known, so another one is kept beside the first.
var stackingRunes = map[string]bool{"energy-resistant": true, "energy-absorbing": true}

// runeGrade is the grade in a rune's name: "Flaming (Greater)", "Greater Kols's Oath".
var runeGrade = regexp.MustCompile(`^greater | \([^()]*\)$`)

// baseRune is a rune's name in lower case without its grade, as the damage it adds
// names it in "rune".
func baseRune(name any) string {
	s, _ := name.(string)
	return runeGrade.ReplaceAllString(strings.ToLower(s), "")
}

func dropRuneDamage(sb map[string]any, name string) {
	walkLeaf(sb, []string{"offense", "weapon_modes[*]", "damage"}, func(m map[string]any, key string) {
		if damage, ok := m[key].([]any); ok {
			m[key] = slices.DeleteFunc(slices.Clone(damage), func(d any) bool {
				dm, _ := d.(map[string]any)
				return dm["rune"] == name
			})
		}
	})
}

// AddItems applies the add_item effects, a property rune's damage, and returns the
// other effects, for the engine. Only a list with something in it is added to:
// ammunition's mode has no damage, its launcher does. skipped tells of each mode left out.
func AddItems(itemDoc map[string]any, effects []template.Effect) (rest []template.Effect, skipped []string) {
	for _, e := range effects {
		if e.Operation != "add_item" {
			rest = append(rest, e)
			continue
		}
		walkLeaf(itemDoc["stat_block"], splitTarget(e.Target), func(m map[string]any, key string) {
			list, _ := m[key].([]any)
			if len(list) == 0 {
				mode, _ := m["weapon_type"].(string)
				skipped = append(skipped, strings.TrimSpace(mode+" mode has no "+key+", so nothing was added to it"))
				return
			}
			m[key] = append(list, e.ItemMap())
		})
	}
	return rest, skipped
}

// dropLevel takes the item's level back down when the replaced rune (level was) had
// set it: to the highest of the runes left and the plain item. A material's level isn't
// recorded, so an item with one keeps its level.
func dropLevel(sb map[string]any, runes []any, was any, base int) {
	old, ok := was.(float64)
	if level, _ := sb["level"].(float64); !ok || level != old || sb["material"] != nil {
		return
	}
	sb["level"] = float64(base)
	for _, r := range runes {
		rm, _ := r.(map[string]any)
		raiseLevel(sb, rm["level"])
	}
}

// raiseLevel sets the item's level to the rune's when higher: an item is the
// level of its highest-level rune (7r9w).
func raiseLevel(sb map[string]any, runeLevel any) {
	rl, ok := runeLevel.(float64)
	if !ok {
		return
	}
	if il, ok := sb["level"].(float64); !ok || rl > il {
		sb["level"] = rl
	}
}

// coinCp is copper per coin, for summing prices across currencies.
var coinCp = map[string]float64{"pp": 1000, "gp": 100, "sp": 10, "cp": 1}

// priceCp reads a {currency, value} price section as copper; ok=false when absent
// or unreadable.
func priceCp(p any) (float64, bool) {
	pm, _ := p.(map[string]any)
	val, ok := pm["value"].(float64)
	cur, _ := pm["currency"].(string)
	per, known := coinCp[cur]
	if !ok || !known {
		return 0, false
	}
	return val * per, true
}

// addCp adds cp copper to the item's price (7r9w). The result is stated in gp, with
// text like the display's formatGp ("1,501 gp"); an unpriced item starts from 0.
// An item price this can't sum (unknown currency, text only, or per a quantity
// like ammunition's "per 10") is left as is rather than overwritten.
func addCp(sb map[string]any, cp float64) {
	var base float64
	price, _ := sb["price"].(map[string]any)
	if sb["price"] != nil {
		var ok bool
		if base, ok = priceCp(sb["price"]); !ok || price["per"] != nil {
			return
		}
	}
	setPriceCp(sb, base+cp)
}

// setPriceCp states the item's price as cp copper, in gp, keeping any other fields
// the price section carries.
func setPriceCp(sb map[string]any, cp float64) {
	price, _ := sb["price"].(map[string]any)
	out := map[string]any{"type": "stat_block_section", "subtype": "price"}
	for k, v := range price {
		out[k] = v
	}
	gp := cp / 100
	out["currency"], out["value"], out["text"] = "gp", gp, formatGp(gp)
	sb["price"] = out
}

// formatGp renders gp with thousands separators and up to 2 decimals: 1501 →
// "1,501 gp", 1.5 → "1.5 gp". Works from whole copper, so rounding never yields a
// malformed fraction.
func formatGp(gp float64) string {
	cp := int64(math.Round(gp * 100))
	sign := ""
	if cp < 0 {
		sign, cp = "-", -cp
	}
	frac := strings.TrimRight(fmt.Sprintf(".%02d", cp%100), "0")
	if frac == "." {
		frac = ""
	}
	digits := strconv.FormatInt(cp/100, 10)
	var b strings.Builder
	for i, c := range digits {
		if i > 0 && (len(digits)-i)%3 == 0 {
			b.WriteByte(',')
		}
		b.WriteRune(c)
	}
	return sign + b.String() + frac + " gp"
}

// runeRecord is the {name, level, price, form, slot, edition, effects_complete} entry for the chosen variant v; a
// field the variant lacks falls back to the rune's own stat_block (or doc name).
func runeRecord(runeDoc, rsb, v map[string]any) map[string]any {
	name, _ := v["name"].(string)
	if name == "" {
		name, _ = runeDoc["name"].(string)
	}
	rec := map[string]any{"name": name}
	for _, k := range []string{"level", "price"} {
		if val, ok := v[k]; ok {
			rec[k] = val
		} else if val, ok := rsb[k]; ok {
			rec[k] = val
		}
	}
	rn, _ := rsb["rune"].(map[string]any)
	for _, k := range []string{"form", "slot"} {
		if val, ok := rn[k].(string); ok {
			rec[k] = val
		}
	}
	if edition, ok := runeDoc["edition"].(string); ok {
		rec["edition"] = edition
	}
	// Judged per grade; absent means nobody has judged it.
	grade, _ := v["rune"].(map[string]any)
	if complete, ok := grade["effects_complete"].(bool); ok {
		rec["effects_complete"] = complete
	}
	return rec
}

func decodeEffects(raw any) ([]template.Effect, error) {
	b, err := json.Marshal(raw)
	if err != nil {
		return nil, err
	}
	var effs []template.Effect
	if err := json.Unmarshal(b, &effs); err != nil {
		return nil, err
	}
	return effs, nil
}

// AsTemplate wraps rune effects as a single-change TemplateJSON so they run through
// the existing engine (template.Apply) and produce the same RFC 6902 patch document.
func AsTemplate(effects []template.Effect, label string) template.TemplateJSON {
	if label == "" {
		label = "rune"
	}
	return template.TemplateJSON{
		Name: label,
		MonsterTemplate: template.MonsterTemplate{
			Changes: []template.Change{{
				Text:           label,
				ChangeCategory: "rune",
				Effects:        effects,
			}},
		},
	}
}

// EnsureModifierTargets pre-creates the leaf array each add_modifier effect targets,
// so the engine appends to it rather than no-op'ing on a missing target. This is how
// a weapon potency rune grants an attack bonus to a base weapon whose strikes carry
// no modifier list (weapon_modes[*].modifiers is absent). The engine deliberately
// won't fabricate a missing target for monster templates (it shouldn't invent stats),
// so item-apply seeds the target here instead. Only add_modifier targets are touched;
// intermediate objects are never created (only the leaf array). An item bonus the
// rune supersedes is removed first.
func EnsureModifierTargets(itemDoc map[string]any, effects []template.Effect) {
	sb, ok := itemDoc["stat_block"].(map[string]any)
	if !ok {
		return
	}
	for _, e := range effects {
		if e.Operation != "add_modifier" {
			continue
		}
		subtype, _ := e.Modifier["subtype"].(string)
		bonusType, _ := e.Modifier["bonus_type"].(string)
		walkLeaf(sb, splitTarget(e.Target), func(m map[string]any, key string) {
			mods, ok := m[key].([]any)
			switch {
			case !ok:
				m[key] = []any{}
			case bonusType == "item":
				m[key] = dropItemBonus(mods, subtype)
			}
		})
	}
}

// dropItemBonus removes item bonuses of the given subtype. Item bonuses don't
// stack: the rune's replaces an earlier one (a +2 potency upgrade drops the +1), so
// the card shows one.
func dropItemBonus(mods []any, subtype string) []any {
	kept := mods[:0:0]
	for _, mod := range mods {
		if mm, _ := mod.(map[string]any); mm != nil && mm["bonus_type"] == "item" && mm["subtype"] == subtype {
			continue
		}
		kept = append(kept, mod)
	}
	return kept
}

// splitTarget strips the "$." root and splits a stat_block-relative path into
// segments (a "[*]" wildcard stays attached to its segment).
func splitTarget(target string) []string {
	t := strings.TrimPrefix(target, "$.")
	if t == "" {
		return nil
	}
	return strings.Split(t, ".")
}

// walkLeaf calls fn(parent, key) for every leaf the segments reach, expanding "[*]"
// wildcards; it never fabricates intermediate objects.
func walkLeaf(node any, segs []string, fn func(m map[string]any, key string)) {
	if len(segs) == 0 {
		return
	}
	m, ok := node.(map[string]any)
	if !ok {
		return
	}
	seg, rest := segs[0], segs[1:]
	if key, wild := strings.CutSuffix(seg, "[*]"); wild {
		arr, _ := m[key].([]any)
		for _, el := range arr {
			walkLeaf(el, rest, fn)
		}
		return
	}
	if len(rest) == 0 {
		fn(m, seg)
		return
	}
	if child, exists := m[seg]; exists {
		walkLeaf(child, rest, fn)
	}
}

// CheckRuneBoundary refuses an ineligible rune apply (the API is the authority):
// the same predicate the eligibility read side uses.
func CheckRuneBoundary(runeAttrs json.RawMessage, facts eligibility.ItemFacts) error {
	var ri eligibility.RuneInfo
	if err := json.Unmarshal(runeAttrs, &ri); err != nil {
		return err
	}
	if !eligibility.RuneEligible(ri, facts) {
		return fmt.Errorf("%w: this rune is not eligible for this item", ErrIneligible)
	}
	return nil
}
