package template

import (
	"encoding/json"
	"fmt"
	"math"
	"slices"
	"strings"
)

// knowledgeSkills is what Recall Knowledge about each creature type uses, as print has it.
var knowledgeSkills = map[string][]string{
	"Aberration": {"Occultism"}, "Animal": {"Nature"}, "Astral": {"Occultism"}, "Beast": {"Arcana", "Nature"},
	"Celestial": {"Religion"}, "Construct": {"Arcana", "Crafting"}, "Dragon": {"Arcana"}, "Dream": {"Occultism"},
	"Elemental": {"Arcana", "Nature"}, "Ethereal": {"Occultism"}, "Fey": {"Nature"}, "Fiend": {"Religion"},
	"Fungus": {"Nature"}, "Humanoid": {"Society"}, "Monitor": {"Religion"}, "Ooze": {"Occultism"},
	"Petitioner": {"Religion"}, "Plant": {"Nature"}, "Shade": {"Religion"}, "Spirit": {"Occultism"},
	"Time": {"Occultism"}, "Undead": {"Religion"},
}

// skillAonIDs are the Core Rulebook's; Player Core's are 33 more.
var skillAonIDs = map[string]int{"Arcana": 2, "Crafting": 4, "Nature": 10, "Occultism": 11, "Religion": 13, "Society": 14}

func knowledgeEntry(creatureType string, dc float64, edition any) map[string]any {
	link := func(name string, aonid int, obj string) map[string]any {
		return map[string]any{"type": "link", "name": name, "alt": name, "game-obj": obj, "aonid": float64(aonid)}
	}
	later := 33
	if edition == "legacy" {
		later = 0
	}
	var skills []any
	for _, s := range knowledgeSkills[creatureType] {
		skills = append(skills, map[string]any{"type": "stat_block_section", "subtype": "knowledge_skill", "name": s,
			"link": link(s, skillAonIDs[s]+later, "Skills")})
	}
	return map[string]any{"type": "stat_block_section", "subtype": "knowledge", "name": creatureType, "dc": dc,
		"link": link("Recall Knowledge - "+creatureType, 2638, "Rules"), "skills": skills}
}

// moveKnowledgeTypes makes the Recall Knowledge line follow the creature's types (b7db9), as 521-engine's function of
// the same name does: a type that went takes its entry with it, and one that came gets one, by name. Any other entry
// stays. A creature with no line gets none; one whose last type went keeps an empty list.
func moveKnowledgeTypes(base, result map[string]any, edition any) {
	ct, _ := result["creature_type"].(map[string]any)
	line, ok := ct["knowledge"].([]any)
	if !ok {
		return
	}
	had, has := creatureTraits(base), creatureTraits(result)
	dc, okDC := knowledgeDC(line, ct["level"], has) // before any entry goes
	var came []string
	for t := range knowledgeSkills {
		before, after := hasTraitNamed(had, t), hasTraitNamed(has, t)
		if before && !after {
			line = filterAny(line, func(e any) bool { return !strings.EqualFold(traitName(e), t) })
		}
		if after && !before {
			came = append(came, t)
		}
	}
	if okDC {
		line = addKnowledge(line, came, dc, edition)
	}
	ct["knowledge"] = line
}

// addKnowledge puts an entry for each of types not on the line before the first later name, so the order of types
// makes no difference.
func addKnowledge(line []any, types []string, dc float64, edition any) []any {
	for _, t := range types {
		if hasTraitNamed(line, t) {
			continue
		}
		at := slices.IndexFunc(line, func(e any) bool { return strings.ToLower(traitName(e)) > strings.ToLower(t) })
		if at < 0 {
			at = len(line)
		}
		line = slices.Insert(line, at, any(knowledgeEntry(t, dc, edition)))
	}
	return line
}

// knowledgeDC is the DC of a new entry: the line's own, or for a line with none the level's, adjusted for rarity.
func knowledgeDC(line []any, level any, traits []any) (float64, bool) {
	for _, e := range line {
		m, _ := e.(map[string]any)
		if dc, ok := toFloat64(m["dc"]); ok {
			return dc, true
		}
	}
	l, ok := toFloat64(level)
	dc, onTable := levelDC[int(l)]
	if !ok || !onTable || l != math.Trunc(l) {
		return 0, false
	}
	switch {
	case hasTraitNamed(traits, "uncommon"):
		dc += 2
	case hasTraitNamed(traits, "rare"):
		dc += 5
	case hasTraitNamed(traits, "unique"):
		dc += 10
	}
	return dc, true
}

// knowledgePatch runs moveKnowledgeTypes once, at the end: one change can take Humanoid off and a later one add Undead.
func knowledgePatch(creature, working, statBlock map[string]any) ([]PatchGroup, error) {
	base, _ := creature["stat_block"].(map[string]any)
	before, err := json.Marshal(working)
	if err != nil {
		return nil, fmt.Errorf("knowledge: marshal before: %w", err)
	}
	moveKnowledgeTypes(base, statBlock, creature["edition"])
	after, err := json.Marshal(working)
	if err != nil {
		return nil, fmt.Errorf("knowledge: marshal after: %w", err)
	}
	return DiffPatch(before, after, "knowledge", "- Change Recall Knowledge to match the creature's types.")
}
