package template

import (
	"reflect"
	"testing"
)

func TestAddItemKeepsEachResistancesExceptions(t *testing.T) {
	entry := func(name, subtype string, value any, mods ...string) any {
		m := map[string]any{"name": name, "subtype": subtype}
		if value != nil {
			m["value"] = value
		}
		if len(mods) > 0 {
			l := []any{}
			for _, mod := range mods {
				l = append(l, map[string]any{"name": mod})
			}
			m["modifiers"] = l
		}
		return m
	}
	r := func(value float64, mods ...string) any { return entry("physical", "resistance", value, mods...) }
	const ghost = "except force, ghost touch, or spirit; double resistance vs. non-magical"
	fire := entry("fire", "resistance", 5.0)
	noValue := entry("physical", "resistance", nil)

	for name, c := range map[string]struct {
		have []any
		item any
		want []any
	}{
		"higher and unconditional replaces":     {[]any{r(3, "except silver")}, r(5), []any{r(5)}},
		"equal and unconditional replaces":      {[]any{r(5, "except silver")}, r(5), []any{r(5)}},
		"lower and unconditional joins":         {[]any{r(5, "except silver")}, r(3), []any{r(5, "except silver"), r(3)}},
		"same exceptions raise":                 {[]any{r(3, "except silver")}, r(5, "Except Silver"), []any{r(5, "except silver")}},
		"same exceptions in another order":      {[]any{r(3, "except a", "except b")}, r(5, "except b", "except a"), []any{r(5, "except a", "except b")}},
		"different exceptions join":             {[]any{r(3, "except adamantine")}, r(5, "except silver"), []any{r(3, "except adamantine"), r(5, "except silver")}},
		"covered by an unconditional one":       {[]any{r(5)}, r(5, "except silver"), []any{r(5)}},
		"covered before any raise":              {[]any{r(5), r(3, "except silver")}, r(4, "except silver"), []any{r(5), r(3, "except silver")}},
		"covered by a later entry":              {[]any{r(3), r(7)}, r(5), []any{r(3), r(7)}},
		"lower changes nothing":                 {[]any{r(5)}, r(3), []any{r(5)}},
		"a raise drops what it now covers":      {[]any{r(3), r(5, "except silver")}, r(7), []any{r(7)}},
		"the uncovered one keeps its place":     {[]any{r(3, "except adamantine"), r(7, "except silver")}, r(5), []any{r(7, "except silver"), r(5)}},
		"double resistance stays":               {[]any{r(15, ghost)}, r(15), []any{r(15, ghost), r(15)}},
		"a pointer to an ability stays":         {[]any{r(5, "see Energy Ward")}, r(10), []any{r(5, "see Energy Ward"), r(10)}},
		"other names are untouched by a raise":  {[]any{r(3), fire}, r(7), []any{r(7), fire}},
		"other names are untouched by a join":   {[]any{fire, r(3, "except silver")}, r(7), []any{fire, r(7)}},
		"a bare string of the name":             {[]any{"physical"}, r(5), []any{"physical"}},
		"no value to raise":                     {[]any{noValue}, r(7), []any{noValue}},
		"no value but an exception stays":       {[]any{entry("physical", "resistance", nil, "except silver")}, r(7), []any{entry("physical", "resistance", nil, "except silver"), r(7)}},
		"no value on the item":                  {[]any{r(5, "except silver")}, noValue, []any{r(5, "except silver")}},
		"a weakness alike":                      {[]any{entry("silver", "weakness", 5.0, "except fire")}, entry("Silver", "weakness", 10.0), []any{entry("Silver", "weakness", 10.0)}},
		"a skill keeps its modifiers and raise": {[]any{entry("Stealth", "skill", 5.0, "except silver")}, entry("Stealth", "skill", 7.0), []any{entry("Stealth", "skill", 7.0, "except silver")}},
	} {
		t.Run(name, func(t *testing.T) {
			item := deepCopy(c.item)
			got := applyResistance(t, c.have, item.(map[string]any))
			if !reflect.DeepEqual(got, c.want) {
				t.Errorf("got  %v\nwant %v", got, c.want)
			}
			if !reflect.DeepEqual(item, c.item) {
				t.Errorf("the template's item changed: %v", item)
			}
		})
	}
}

func applyResistance(t *testing.T, have []any, item map[string]any) []any {
	t.Helper()
	creature := map[string]any{"stat_block": map[string]any{"defense": map[string]any{
		"hitpoints": []any{map[string]any{"resistances": deepCopy(have)}},
	}}}
	resp, err := Apply(creature, TemplateJSON{Name: "T", MonsterTemplate: MonsterTemplate{Name: "T", Changes: []Change{{
		ChangeCategory: "resistances",
		Effects:        []Effect{{Target: "$.defense.hitpoints[*].resistances", Operation: "add_item", Item: item}},
	}}}})
	if err != nil {
		t.Fatal(err)
	}
	hp := resp.Creature["stat_block"].(map[string]any)["defense"].(map[string]any)["hitpoints"].([]any)[0].(map[string]any)
	return hp["resistances"].([]any)
}

// An item can be named only by its effect, and what it covers still goes.
func TestANamelessResistanceDropsWhatItCovers(t *testing.T) {
	silver := func(value float64) any {
		return map[string]any{"name": "all", "subtype": "resistance", "value": value, "modifiers": []any{map[string]any{"name": "except silver"}}}
	}
	for name, item := range map[string]map[string]any{
		"unmarked": {"subtype": "resistance", "value": 9.0},
		"marked":   {"subtype": "resistance", "value": 9.0, "level_value": map[string]any{"times": 1.0}},
	} {
		t.Run(name, func(t *testing.T) {
			got := addProtection([]any{silver(3), silver(4)}, item, "all")
			if want := []any{any(item)}; !reflect.DeepEqual(got, want) {
				t.Errorf("got  %v\nwant %v", got, want)
			}
		})
	}
}
