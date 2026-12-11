package template

import (
	"fmt"
	"strconv"
	"strings"
)

// Schema 1.4 creatures list special senses as abilities ({subtype: ability,
// ability_type: special_sense}); 1.3 uses {subtype: special_sense}. The
// engine adds senses in the 1.3 shape, so for a 1.4+ creature this final
// pass rewrites them, in the result and in the patch values that carried
// them, to match the creature's own entries.
func normalizeSenseShapes(creature map[string]any, patches []PatchGroup) {
	if !schemaAtLeast(creature["schema_version"], 1, 4) {
		return
	}
	if sb, ok := creature["stat_block"].(map[string]any); ok {
		sensesAsAbilities(mapAt(sb, []string{"senses"})["special_senses"])
	}
	for _, g := range patches {
		for _, op := range g.Operations {
			if strings.Contains(op.Path, "/special_senses") {
				sensesAsAbilities(op.Value)
			}
		}
	}
}

// sensesAsAbilities rewrites one sense, or each sense in a list.
func sensesAsAbilities(v any) {
	senseAsAbility(v)
	for _, s := range gslice(v) {
		senseAsAbility(s)
	}
}

func senseAsAbility(v any) {
	m, ok := v.(map[string]any)
	if !ok || m["subtype"] != "special_sense" {
		return
	}
	m["subtype"] = "ability"
	m["ability_type"] = "special_sense"
	delete(m, "ability_category")
}

func schemaAtLeast(v any, major, minor int) bool {
	parts := strings.SplitN(fmt.Sprint(v), ".", 2)
	if len(parts) != 2 {
		return false
	}
	ma, err1 := strconv.Atoi(parts[0])
	mi, err2 := strconv.Atoi(parts[1])
	return err1 == nil && err2 == nil && (ma > major || (ma == major && mi >= minor))
}
