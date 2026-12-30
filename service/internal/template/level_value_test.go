package template

import (
	"encoding/json"
	"reflect"
	"testing"
)

const (
	lvResist = `$.defense.hitpoints[*].resistances`
	lvHeal   = `$.defense.hitpoints[*].automatic_abilities`
)

func lvUp(by string) string {
	return `{"operation":"adjustment","target":"$.creature_type.level","value":` + by + `}`
}

func lvAdd(target, item string) string {
	return `{"operation":"add_item","target":"` + target + `","item":` + item + `}`
}

func lvJSON(t *testing.T, s string, into any) {
	t.Helper()
	if err := json.Unmarshal([]byte(s), into); err != nil {
		t.Fatalf("%s: %v", s, err)
	}
}

// applyLevelValue applies each step, a list of effects, as one change, to a creature with one hitpoints entry.
func applyLevelValue(t *testing.T, creatureType, hitpoints string, steps ...string) (map[string]any, error) {
	t.Helper()
	var creature map[string]any
	lvJSON(t, `{"stat_block":{"creature_type":`+creatureType+`,"defense":{"hitpoints":[`+hitpoints+`]}}}`, &creature)
	var tmpl TemplateJSON
	for _, s := range steps {
		var effects []Effect
		lvJSON(t, "["+s+"]", &effects)
		tmpl.MonsterTemplate.Changes = append(tmpl.MonsterTemplate.Changes, Change{ChangeCategory: "test", Effects: effects})
	}
	res, err := Apply(creature, tmpl)
	if err != nil {
		return nil, err
	}
	return res.Creature["stat_block"].(map[string]any), nil
}

func TestLevelValue(t *testing.T) {
	resist := func(rest string) string { return `{"name":"all","subtype":"resistance",` + rest + `}` }
	mark := func(m string) string { return `"level_value":{` + m + `}` }
	one := mark(`"times":1`)
	add := func(rest string) string { return lvAdd(lvResist, resist(rest)) }
	has := func(entries string) string { return `{"resistances":[` + entries + `]}` }
	const silver = `"modifiers":[{"name":"except silver"}],`

	for name, c := range map[string]struct {
		level, hp string
		steps     []string
		want      string // the hitpoints entry
	}{
		"added at the level, then follows it": {"7", `{}`, []string{add(one), lvUp("1")}, has(resist(`"value":8,` + one))},
		"twice the level":                     {"7", `{}`, []string{add(mark(`"times":2`)), lvUp("1")}, has(resist(`"value":16,` + mark(`"times":2`)))},
		"half the level, rounded down":        {"7", `{}`, []string{add(mark(`"times":0.5`))}, has(resist(`"value":3,` + mark(`"times":0.5`)))},
		"half the level, odd to even":         {"7", `{}`, []string{add(mark(`"times":0.5`)), lvUp("1")}, has(resist(`"value":4,` + mark(`"times":0.5`)))},
		"not moved by its own change":         {"6", `{}`, []string{lvUp("1") + "," + add(one)}, has(resist(`"value":7,` + one))},
		"minimum holds, then passes":          {"1", `{}`, []string{add(mark(`"times":1,"minimum":3`)), lvUp("1"), lvUp("2")}, has(resist(`"value":4,` + mark(`"times":1,"minimum":3`)))},
		"level -1 gives 0":                    {"-1", `{}`, []string{add(one)}, has(resist(`"value":0,` + one))},
		"from level -1 up":                    {"-1", `{}`, []string{add(one), lvUp("2")}, has(resist(`"value":1,` + one))},
		"a GM's bonus stays":                  {"7", has(resist(`"value":10,` + one)), []string{lvUp("1")}, has(resist(`"value":11,` + one))},
		"weak lowers it":                      {"7", has(resist(`"value":7,` + one)), []string{lvUp("-1")}, has(resist(`"value":6,` + one))},
		"its own text follows": {"7", `{"text":"HP 7","resistances":[{"name":"all 7","text":"7, not 17","value":7,` + one + `}]}`, []string{lvUp("1")},
			`{"text":"HP 7","resistances":[{"name":"all 8","text":"8, not 17","value":8,` + one + `}]}`},
		"unmarked stays": {"7", has(resist(`"value":7`)), []string{lvUp("1")}, has(resist(`"value":7`))},

		"printed tie takes the mark":           {"7", has(resist(`"value":7`)), []string{add(one), lvUp("1")}, has(resist(`"value":8,` + mark(`"times":1,"minimum":7`)))},
		"printed higher waits for the level":   {"6", has(resist(`"value":7`)), []string{add(one), lvUp("1")}, has(resist(`"value":7,` + mark(`"times":1,"minimum":7`)))},
		"printed lower":                        {"7", has(resist(`"value":3`)), []string{add(one)}, has(resist(`"value":7,` + mark(`"times":1,"minimum":3`)))},
		"marked, then an unmarked higher":      {"5", has(resist(`"value":5,` + one)), []string{add(`"value":9`)}, has(resist(`"value":9,` + mark(`"times":1,"minimum":9`)))},
		"marked, then an unmarked lower":       {"5", has(resist(`"value":5,` + one)), []string{add(`"value":3`)}, has(resist(`"value":5,` + mark(`"times":1,"minimum":3`)))},
		"the mark's own minimum is higher":     {"2", has(resist(`"value":2`)), []string{add(mark(`"times":1,"minimum":6`))}, has(resist(`"value":6,` + mark(`"times":1,"minimum":6`)))},
		"two marks, the higher's stays":        {"5", has(resist(`"value":5,` + one)), []string{add(mark(`"times":2`))}, has(resist(`"value":10,` + mark(`"times":2`)))},
		"two marks, the first is higher":       {"5", has(resist(`"value":10,` + mark(`"times":2`))), []string{add(one)}, has(resist(`"value":10,` + mark(`"times":2`)))},
		"two marks, a tie keeps the first":     {"5", has(resist(`"value":5,` + one)), []string{add(mark(`"times":1,"minimum":2`))}, has(resist(`"value":5,` + one))},
		"other modifiers join, each as it was": {"5", has(resist(silver + `"value":9`)), []string{add(one)}, has(resist(silver+`"value":9`) + "," + resist(`"value":5,`+one))},
		"covered by other modifiers only":      {"5", has(resist(`"value":9`)), []string{add(silver + one)}, has(resist(`"value":9`))},
		"merges, then drops what it covers":    {"5", has(resist(silver+`"value":5`) + "," + resist(`"value":3`)), []string{add(one)}, has(resist(`"value":5,` + mark(`"times":1,"minimum":3`)))},
		"merges though a broader one covers":   {"5", has(resist(`"value":9`) + "," + resist(silver+`"value":3`)), []string{add(silver + one)}, has(resist(`"value":9`) + "," + resist(silver+`"value":5,`+mark(`"times":1,"minimum":3`)))},
		"fast healing merges as well": {"7", `{"automatic_abilities":[{"name":"Fast Healing","value":10}]}`, []string{lvAdd(lvHeal, `{"name":"fast healing",`+one+`}`), lvUp("3"), lvUp("1")},
			`{"automatic_abilities":[{"name":"Fast Healing","value":11,` + mark(`"times":1,"minimum":10`) + `}]}`},

		"printed 7 over a mark at 6, up two":    {"6", has(resist(`"value":7`)), []string{add(one), lvUp("1"), lvUp("1")}, has(resist(`"value":8,` + mark(`"times":1,"minimum":7`)))},
		"and never drops under the printed one": {"6", has(resist(`"value":7`)), []string{add(one), lvUp("2"), lvUp("-4")}, has(resist(`"value":7,` + mark(`"times":1,"minimum":7`)))},
		"half of level -1, then up":             {"-1", `{}`, []string{add(mark(`"times":0.5`)), lvUp("3")}, has(resist(`"value":1,` + mark(`"times":0.5`)))},
		"added at level 0, then up":             {"0", `{}`, []string{lvAdd(lvHeal, `{"name":"fast healing",`+one+`}`), lvUp("1")}, `{"automatic_abilities":[{"name":"fast healing","value":1,` + one + `}]}`},
		"the level change first":                {"7", `{}`, []string{lvUp("1"), add(one)}, has(resist(`"value":8,` + one))},

		"no level, minimum":                 {"null", `{}`, []string{add(mark(`"times":1,"minimum":3`))}, has(resist(`"value":3,` + mark(`"times":1,"minimum":3`)))},
		"no level, no minimum":              {"null", `{}`, []string{add(one)}, `{}`},
		"a bad mark on the creature stays":  {"7", has(resist(`"value":7,` + mark(`"times":3`))), []string{lvUp("1")}, has(resist(`"value":7,` + mark(`"times":3`)))},
		"a mark with no number there stays": {"7", has(resist(one)), []string{lvUp("1")}, has(resist(one))},
		"a good mark replaces a bad one":    {"7", has(resist(`"value":7,` + mark(`"times":3`))), []string{add(one)}, has(resist(`"value":7,` + mark(`"times":1,"minimum":7`)))},
		"add_items keeps the number given": {"7", `{"automatic_abilities":[]}`, []string{`{"operation":"add_items","target":"` + lvHeal + `","item":{"name":"x","value":9,` + one + `}}`, lvUp("1")},
			`{"automatic_abilities":[{"name":"x","value":10,` + one + `}]}`},
	} {
		t.Run(name, func(t *testing.T) {
			sb, err := applyLevelValue(t, `{"level":`+c.level+`}`, c.hp, c.steps...)
			if err != nil {
				t.Fatal(err)
			}
			var want any
			lvJSON(t, c.want, &want)
			if got := sb["defense"].(map[string]any)["hitpoints"].([]any)[0]; !reflect.DeepEqual(got, want) {
				g, _ := json.Marshal(got)
				t.Errorf("got  %s\nwant %s", g, c.want)
			}
		})
	}
}

// An embedded family's options aren't on the creature, so a level change leaves them alone.
func TestLevelValueSkipsTheEmbeddedFamily(t *testing.T) {
	const family = `{"options":[{"name":"all","value":7,"level_value":{"times":1}}]}`
	sb, err := applyLevelValue(t, `{"level":7,"family":`+family+`}`, `{}`, lvUp("1"))
	if err != nil {
		t.Fatal(err)
	}
	var want any
	lvJSON(t, family, &want)
	if got := sb["creature_type"].(map[string]any)["family"]; !reflect.DeepEqual(got, want) {
		t.Errorf("family = %v, want %v", got, want)
	}
}

func TestBadLevelValueFailsTheApply(t *testing.T) {
	item := func(rest string) string { return `{"name":"all","subtype":"resistance",` + rest + `}` }
	const good = `"level_value":{"times":1}`
	for name, effect := range map[string]string{
		"times":                      lvAdd(lvResist, item(`"level_value":{"times":3}`)),
		"no times":                   lvAdd(lvResist, item(`"level_value":{}`)),
		"not an object":              lvAdd(lvResist, item(`"level_value":1`)),
		"minimum":                    lvAdd(lvResist, item(`"level_value":{"times":1,"minimum":"3"}`)),
		"with a value":               lvAdd(lvResist, item(`"value":5,`+good)),
		"with value_from":            `{"operation":"add_item","target":"` + lvResist + `","value_from":"$.creature_type.level","item":` + item(good) + `}`,
		"add_items without a number": `{"operation":"add_items","target":"` + lvHeal + `","item":` + item(good) + `}`,
		"one inside the item":        lvAdd(lvHeal, `{"name":"x","ability":`+item(good)+`}`),
		"conditional is false":       `{"operation":"add_item","conditional":"$.creature_type.level > 20","target":"` + lvResist + `","item":` + item(`"level_value":{"times":3}`) + `}`,
		"target finds nothing":       lvAdd("$.nowhere[*].list", item(`"level_value":{"times":3}`)),
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := applyLevelValue(t, `{"level":7}`, `{}`, effect); err == nil {
				t.Error("applied, want an error")
			}
		})
	}
}

// Abilities that add_items takes from the pool or a section are checked like an inline item.
func TestBadLevelValueInAPoolOrSectionFailsTheApply(t *testing.T) {
	for name, source := range map[string]string{
		"pool":          "$.monster_template.abilities",
		"pool, by name": "$.monster_template.abilities[?(@.name=='x')]",
		"section":       "$.sections[?(@.name=='S')].abilities",
	} {
		for ability, wantErr := range map[string]bool{
			`{"name":"x","value":7,"level_value":{"times":1}}`: false,
			`{"name":"x","value":7,"level_value":{"times":3}}`: true,
			`{"name":"x","level_value":{"times":1}}`:           true,
		} {
			t.Run(name+" "+ability, func(t *testing.T) {
				var creature map[string]any
				lvJSON(t, `{"stat_block":{"creature_type":{"level":7},"defense":{"automatic_abilities":[]}}}`, &creature)
				var tmpl TemplateJSON
				lvJSON(t, `{"monster_template":{"abilities":[`+ability+`],"changes":[{"change_category":"abilities","effects":[
					{"operation":"add_items","target":"$.defense.automatic_abilities","source":"`+source+`"}]}]},
					"sections":[{"name":"S","abilities":[`+ability+`]}]}`, &tmpl)
				if _, err := Apply(creature, tmpl); (err != nil) != wantErr {
					t.Errorf("err = %v, want an error: %v", err, wantErr)
				}
			})
		}
	}
}
