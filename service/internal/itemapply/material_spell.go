package itemapply

import (
	"encoding/json"
	"fmt"
	"math"
	"slices"
	"strconv"
	"strings"

	"github.com/521studios/pfsrd2-data-api/internal/eligibility"
)

// rarityRank orders PF2 rarities; an item has exactly one, so a material's rarity
// doesn't union in — the more restrictive of the two wins.
var rarityRank = map[string]int{"common": 0, "uncommon": 1, "rare": 2, "unique": 3}

func isRarity(name string) bool {
	_, ok := rarityRank[strings.ToLower(name)]
	return ok
}

// ApplyMaterial makes the item out of a precious material: it gains the material's
// granted traits (except `precious`, which classifies the material itself), and its
// rarity becomes the more restrictive of its own and the material's. Boundary
// (eligibility.MaterialEligible): the material must have a use page for this host — a
// mismatch is ErrIneligible (→ 409); a malformed material blob is a data-integrity
// error (→ 500). Mutates itemDoc in place.
// With a grade picked, the item also takes the grade's level (if higher) and price:
// added to its own by default (low-grade cold iron longsword: 1 + 40 + 4/Bulk = 45 gp),
// or in place of it when pick.Replace (7r9w).
// The material is recorded in stat_block.material, replacing one already there.
func ApplyMaterial(itemDoc map[string]any, ref Ref, materialAttrs json.RawMessage, facts eligibility.ItemFacts, pick MaterialPick) error {
	ok, err := eligibility.MaterialEligible(materialAttrs, facts)
	if err != nil {
		return fmt.Errorf("material attrs: %w", err) // corrupt data, not a client refusal
	}
	if !ok {
		return fmt.Errorf("%w: this material cannot be made into this item", ErrIneligible)
	}
	var m struct {
		Host         string                           `json:"material_use_host"`
		GrantsTraits []string                         `json:"material_grants_traits"`
		Traits       []string                         `json:"traits"` // the page's own
		GradePrices  []eligibility.MaterialGradePrice `json:"material_use_grades"`
	}
	if err := json.Unmarshal(materialAttrs, &m); err != nil {
		return err
	}
	sb, ok := itemDoc["stat_block"].(map[string]any)
	if !ok {
		return fmt.Errorf("item has no stat_block")
	}
	traits, _ := sb["traits"].([]any)

	// Separate the item's current rarity (if any) from its other traits.
	present := map[string]bool{}
	itemRarity, hadRarity := "common", false
	kept := traits[:0:0]
	for _, t := range traits {
		tm, ok := t.(map[string]any)
		if !ok {
			kept = append(kept, t)
			continue
		}
		name, _ := tm["name"].(string)
		if isRarity(name) {
			itemRarity, hadRarity = strings.ToLower(name), true
			continue // drop the existing rarity; the winner is re-added below
		}
		present[strings.ToLower(name)] = true
		kept = append(kept, t)
	}

	// A use page ("Silver Weapon") has the material's rarity as its own trait and grants
	// none; only the material's page lists what it grants (ufatr).
	rarities := slices.DeleteFunc(m.Traits, func(t string) bool { return !isRarity(t) })
	m.GrantsTraits = append(m.GrantsTraits, rarities...)

	// Granted non-rarity traits union in; the granted rarity competes for the max.
	winner, grantedRarity := itemRarity, false
	for _, gt := range m.GrantsTraits {
		if strings.EqualFold(gt, "precious") {
			continue
		}
		if isRarity(gt) {
			grantedRarity = true
			if rarityRank[strings.ToLower(gt)] > rarityRank[winner] {
				winner = strings.ToLower(gt)
			}
			continue
		}
		if !present[strings.ToLower(gt)] {
			kept = append(kept, map[string]any{"name": gt})
			present[strings.ToLower(gt)] = true
		}
	}
	// Only carry a rarity trait if the item already had one or the material granted
	// one — never fabricate a "Common" trait on an item that had no explicit rarity.
	if hadRarity || grantedRarity {
		kept = append(kept, map[string]any{"name": capitalize(winner)})
	}
	sb["traits"] = kept
	sb["material"] = materialRecord(ref, m.Host, pick.Grade)
	return applyGrade(sb, m.GradePrices, pick)
}

// materialRecord is {name, grade} and the ids of the material's use page. The page is
// named for its host ("Silver Weapon"); the material is just "Silver".
func materialRecord(ref Ref, host, grade string) map[string]any {
	rec := map[string]any{"name": strings.TrimSuffix(ref.Name, " "+capitalize(host))}
	if grade != "" {
		rec["grade"] = strings.ToLower(grade)
	}
	ref.addIDs(rec)
	return rec
}

// MaterialPick is the grade (low/standard/high), shield form and price mode chosen
// for a material apply. An empty Grade applies only the traits.
type MaterialPick struct {
	Grade, Form string
	Replace     bool // the grade's price replaces the item's instead of adding to it
}

// applyGrade prices the item for the picked grade; no grade is a no-op.
func applyGrade(sb map[string]any, rows []eligibility.MaterialGradePrice, pick MaterialPick) error {
	if pick.Grade == "" {
		return nil
	}
	row, err := gradeRow(rows, pick)
	if err != nil {
		return err
	}
	priceMaterial(sb, row, pick.Replace)
	return nil
}

// gradeRow finds the use page's price row for the pick; an unknown grade, or a
// shield grade with several forms and none named, is ErrIneligible.
func gradeRow(rows []eligibility.MaterialGradePrice, pick MaterialPick) (eligibility.MaterialGradePrice, error) {
	var hits []eligibility.MaterialGradePrice
	for _, r := range rows {
		if strings.EqualFold(r.Grade, pick.Grade) && (pick.Form == "" || strings.EqualFold(r.Form, pick.Form)) {
			hits = append(hits, r)
		}
	}
	switch len(hits) {
	case 1:
		return hits[0], nil
	case 0:
		return eligibility.MaterialGradePrice{}, fmt.Errorf("%w: no %q grade for this item", ErrIneligible, pick.Grade)
	default:
		return hits[0], fmt.Errorf("%w: grade %q has several forms; pass form", ErrIneligible, pick.Grade)
	}
}

// priceMaterial raises the item to the grade's level and adds (or, with replace,
// sets) the grade's price. The per-Bulk rule matches encounter-builder-web's
// materialPriceCp (76bn, Devon: "count from 1st Bulk"): a shield form or ammunition
// takes the flat price; a weapon pays per Bulk with L/negligible counting as 1; armor
// pays per CARRIED Bulk (worn + 1, L armor = 1). E.g. low-grade cold iron (40 gp + 4
// gp/Bulk): longsword or dagger 44 gp.
func priceMaterial(sb map[string]any, row eligibility.MaterialGradePrice, replace bool) {
	if row.Level != nil {
		raiseLevel(sb, float64(*row.Level))
	}
	cp, ok := materialCp(sb, row)
	if !ok {
		return
	}
	if replace {
		setPriceCp(sb, cp)
	} else {
		addCp(sb, cp)
	}
}

// materialCp is the grade's price for this item in copper; ok=false when it is
// unpriced, its per-Bulk price couldn't be read, or the item's Bulk is unreadable.
func materialCp(sb map[string]any, row eligibility.MaterialGradePrice) (float64, bool) {
	if row.PriceCp == nil || (row.CpPerBulk == nil && row.PerBulkText != "") {
		return 0, false
	}
	cp := float64(*row.PriceCp)
	stats, _ := sb["statistics"].(map[string]any)
	if row.CpPerBulk == nil || row.Form != "" || stats["category"] == "Ammunition" {
		return cp, true // flat: no per-Bulk add, a shield form, or ammunition
	}
	worn, ok := numericBulk(sb["bulk"])
	if !ok {
		return 0, false
	}
	bulk := math.Max(worn, 1)
	if sb["item_category"] == "Armor" && worn >= 1 {
		bulk = worn + 1
	}
	return cp + float64(*row.CpPerBulk)*bulk, true
}

// numericBulk reads a bulk section as a number: its value when numeric, else its
// text (L, –, —, - or empty → 0; "2" → 2). ok=false when unreadable.
func numericBulk(b any) (float64, bool) {
	bm, _ := b.(map[string]any)
	if v, ok := bm["value"].(float64); ok {
		return v, true
	}
	text, _ := bm["text"].(string)
	switch t := strings.TrimSpace(text); t {
	case "L", "–", "—", "-", "":
		return 0, bm != nil
	default:
		v, err := strconv.ParseFloat(t, 64)
		return v, err == nil
	}
}

func capitalize(s string) string {
	if s == "" {
		return s
	}
	return strings.ToUpper(s[:1]) + s[1:]
}

// ApplySpell writes a chosen spell into a holder's slot after the eligibility
// boundary (eligibility.SpellFits) passes: holder, rank, and cantrip-exclusion.
// castRank heightens the spell: a 3rd-rank scroll holds a 1st-rank spell at 3rd.
// 0 means the spell's own rank. Mutates holderDoc in place.
func ApplySpell(holderDoc map[string]any, holderAttrs json.RawMessage, spellName string, spellAonID, spellRank, castRank int, spellIsCantrip bool) error {
	if castRank != 0 {
		if spellIsCantrip {
			return fmt.Errorf("%w: a cantrip has no rank to choose", ErrIneligible)
		}
		if castRank < spellRank {
			return fmt.Errorf("%w: rank %d is below %s's own rank %d", ErrIneligible, castRank, spellName, spellRank)
		}
		spellRank = castRank
	}
	// SpellFits already classifies its errors: boundary refusals wrap ErrIneligible
	// (→ 409), a malformed holder blob is returned bare (→ 500).
	if err := eligibility.SpellFits(holderAttrs, spellRank, spellIsCantrip); err != nil {
		return err
	}
	sb, ok := holderDoc["stat_block"].(map[string]any)
	if !ok {
		return fmt.Errorf("holder has no stat_block")
	}
	ss, ok := sb["spell_slots"].(map[string]any)
	if !ok {
		return fmt.Errorf("holder has no spell_slots")
	}
	spell := map[string]any{"name": spellName, "rank": spellRank}
	if spellAonID != 0 {
		spell["aonid"] = spellAonID
	}
	ss["spell"] = spell
	return nil
}

// TakeSpellRarity gives a scroll or wand its spell's rarity, as the books say, or keeps
// the holder's own when that is rarer (ppy8m). The holder's comes from the index, not
// holderDoc, which may still have the rarity of a spell this one replaces.
func TakeSpellRarity(holderDoc map[string]any, holderAttrs, spellAttrs json.RawMessage) error {
	rarity := ""
	for _, attrs := range []json.RawMessage{holderAttrs, spellAttrs} {
		var a struct {
			Traits []string `json:"traits"`
		}
		if err := json.Unmarshal(attrs, &a); err != nil {
			return fmt.Errorf("traits: %w", err)
		}
		rarity = rarest(append(a.Traits, rarity))
	}
	sb, ok := holderDoc["stat_block"].(map[string]any)
	if !ok {
		return fmt.Errorf("holder has no stat_block")
	}
	traits, _ := sb["traits"].([]any)
	names := make([]string, len(traits))
	for i, t := range traits {
		names[i] = traitName(t)
	}
	if rarest(names) == rarity {
		return nil // leaves the trait as the holder's page has it
	}
	kept := slices.DeleteFunc(traits, func(t any) bool { return isRarity(traitName(t)) })
	if rarity != "" {
		kept = append(kept, map[string]any{"name": capitalize(rarity)})
	}
	sb["traits"] = kept
	return nil
}

// rarest is the rarest rarity in names, in lower case, or "" for common.
func rarest(names []string) string {
	best := ""
	for _, n := range names {
		if n = strings.ToLower(n); rarityRank[n] > rarityRank[best] {
			best = n
		}
	}
	return best
}

func traitName(t any) string {
	m, _ := t.(map[string]any)
	name, _ := m["name"].(string)
	return name
}
