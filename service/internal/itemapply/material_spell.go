package itemapply

import (
	"encoding/json"
	"fmt"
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
func ApplyMaterial(itemDoc map[string]any, materialAttrs json.RawMessage, facts eligibility.ItemFacts, pick MaterialPick) error {
	ok, err := eligibility.MaterialEligible(materialAttrs, facts)
	if err != nil {
		return fmt.Errorf("material attrs: %w", err) // corrupt data, not a client refusal
	}
	if !ok {
		return fmt.Errorf("%w: this material cannot be made into this item", ErrIneligible)
	}
	var m struct {
		GrantsTraits []string                         `json:"material_grants_traits"`
		GradePrices  []eligibility.MaterialGradePrice `json:"material_use_grades"`
	}
	if err := json.Unmarshal(materialAttrs, &m); err != nil {
		return err
	}
	sb, ok := itemDoc["stat_block"].(map[string]any)
	if !ok {
		return fmt.Errorf("item has no stat_block")
	}
	if pick.Grade != "" {
		row, err := gradeRow(m.GradePrices, pick)
		if err != nil {
			return err
		}
		priceMaterial(sb, row, pick.Replace)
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
	return nil
}

// MaterialPick is the grade (low/standard/high), shield form and price mode chosen
// for a material apply. An empty Grade applies only the traits.
type MaterialPick struct {
	Grade, Form string
	Replace     bool // the grade's price replaces the item's instead of adding to it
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
// sets) the grade's price: its flat price plus its per-Bulk price times the item's
// Bulk.
// ponytail: an item whose Bulk isn't a number (light, negligible) keeps its price
// when the grade charges per Bulk: the per-Bulk rule for light items isn't in the
// data. Price it here once that rule is settled.
func priceMaterial(sb map[string]any, row eligibility.MaterialGradePrice, replace bool) {
	if row.Level != nil {
		raiseLevel(sb, float64(*row.Level))
	}
	if row.PriceCp == nil || (row.CpPerBulk == nil && row.PerBulkText != "") {
		return // unpriced, or a per-Bulk price the indexer couldn't read
	}
	cp := float64(*row.PriceCp)
	if row.CpPerBulk != nil {
		bulk, _ := sb["bulk"].(map[string]any)
		b, ok := bulk["value"].(float64)
		if !ok {
			return
		}
		cp += float64(*row.CpPerBulk) * b
	}
	if replace {
		setPriceCp(sb, cp)
	} else {
		addCp(sb, cp)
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
// Mutates holderDoc in place.
func ApplySpell(holderDoc map[string]any, holderAttrs json.RawMessage, spellName string, spellAonID, spellRank int, spellIsCantrip bool) error {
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
