package jsengine

import "testing"

// Both engines make add_item's missing list on every element a filter matches (761r).
func TestAddItemOnFilteredTargetParity(t *testing.T) {
	const tmpl = `{"monster_template":{"changes":[{"effects":[{"operation":"add_item","item":"new",
		"target":"$.offense.offensive_actions[?(@.spells.spell_type != 'Rituals')].spells.notes"}]}]}}`
	for name, actions := range map[string]string{
		"one match has the list":     `{"spells":{"spell_type":"Innate"}},{"spells":{"spell_type":"Prepared","notes":["old"]}}`,
		"no match has it":            `{"spells":{"spell_type":"Innate"}},{"spells":{"spell_type":"Prepared"}}`,
		"one is left out":            `{"spells":{"spell_type":"Rituals"}},{"spells":{"spell_type":"Innate","notes":["old"]}}`,
		"a match without the parent": `{"name":"Strike"},{"spells":{"spell_type":"Innate","notes":["old"]}}`,
	} {
		t.Run(name, func(t *testing.T) {
			_, patches, err := applyBoth(t, `{"stat_block":{"offense":{"offensive_actions":[`+actions+`]}}}`, tmpl)
			if err != nil || patches != 1 {
				t.Errorf("err = %v, %d patches", err, patches)
			}
		})
	}
}
