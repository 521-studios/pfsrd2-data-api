package jsengine

import (
	"fmt"
	"testing"
)

// Go and JS agree on level_value (6vuhg), over every pairing of an entry, an item and a level change. The rule's own
// cases are in internal/template/level_value_test.go.
func TestLevelValuesMatch(t *testing.T) {
	entry := func(rest string) string {
		return `{"name":"all","text":"7 at 17, within 7 feet, 7 or 9 rounds, 7d7, DC 7, level 7, 7.5, 7-9 weeks, 7–9 or 12 Feet, 7/9 years, a d7, 7 footmen, 7stone, then 7","formula":"7 for 7 turns","subtype":"resistance"` + rest + `}`
	}
	const silver = `,"modifiers":[{"name":"except silver"}]`
	rests := []string{``, `,"value":7`, `,"value":3` + silver, `,"value":20`}
	for _, mark := range []string{`{"times":1}`, `{"times":0.5,"minimum":3}`, `{"times":2,"minimum":0}`, `{"times":3}`} {
		for _, rest := range []string{``, `,"value":7`, silver + `,"value":4`} {
			rests = append(rests, rest+`,"level_value":`+mark)
		}
	}
	var stepped []string
	for _, mark := range []string{`{"steps":[[-1,5],[8,10],[16,15]]}`, `{"steps":[[8,3]],"minimum":4}`, `{"steps":[[9,1],[8,2]]}`, `{"steps":[[1,5]],"times":1}`} {
		stepped = append(stepped, `,"level_value":`+mark, `,"value":7,"level_value":`+mark)
	}
	step := func(by int) string {
		return fmt.Sprintf(`{"operation":"adjustment","target":"$.creature_type.level","value":%d}`, by)
	}
	applied, refused := 0, 0
	match := func(level, have, op, item string, nameless bool) {
		creature := fmt.Sprintf(`{"stat_block":{"creature_type":{"level":%s,"family":{"options":[%s]}},"defense":{"hitpoints":[{"text":"HP 7","resistances":[%s,%s,{"name":"fire 7","value":7,"level_value":{"times":1}}]}]}}}`,
			level, entry(have), entry(have), entry(`,"value":5`+silver))
		add := fmt.Sprintf(`{"operation":%q,"target":"$.defense.hitpoints[*].resistances","item":%s}`, op, entry(item))
		if nameless { // the effect names it instead
			add = fmt.Sprintf(`{"operation":%q,"target":"$.defense.hitpoints[*].resistances","name":"all","item":{"subtype":"resistance"%s}}`, op, item)
		}
		changes := fmt.Sprintf(`{"effects":[%s,%s]},{"effects":[%s]}`, step(1), add, step(-3))
		if level == "null" {
			changes = fmt.Sprintf(`{"effects":[%s]}`, add) // a level that isn't there can't be adjusted
		}
		tmpl := fmt.Sprintf(`{"monster_template":{"changes":[%s]}}`, changes)
		if _, _, err := applyBoth(t, creature, tmpl); err != nil {
			refused++
		} else {
			applied++
		}
		if t.Failed() {
			t.Fatalf("creature %s\ntemplate %s", creature, tmpl)
		}
	}
	for _, level := range []string{"-1", "7", "null"} {
		for _, item := range rests {
			match(level, rests[0], "add_items", item, false)
			for _, have := range rests {
				match(level, have, "add_item", item, false)
				if level == "7" {
					match(level, have, "add_item", item, true)
				}
			}
		}
	}
	// Steps (a2s8d) against no value, a number, a times mark and steps: every pairing of all would take minutes under -race.
	for _, level := range []string{"-1", "7", "null"} {
		for _, s := range stepped {
			match(level, rests[0], "add_items", s, false)
			for _, other := range []string{rests[0], rests[1], `,"value":7,"level_value":{"times":1}`, stepped[1]} {
				match(level, other, "add_item", s, false)
				match(level, s, "add_item", other, false)
			}
		}
	}
	if applied == 0 || refused == 0 {
		t.Errorf("applied %d, refused %d: want some of each", applied, refused)
	}
	t.Logf("applied %d, refused %d", applied, refused)
}
