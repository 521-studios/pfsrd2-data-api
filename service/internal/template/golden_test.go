package template

// Golden template pairs (odq2): apply a template to a printed base creature and
// diff the result against the creature Paizo published with that template
// applied. This is outcome fidelity; the clausev2 harness
// (docs/template-repair-verification.md) checks clauses against template text.
//
// Each testdata/golden/<case>/ holds snapshots (so CI needs no pfsrd2-data
// checkout): base.json, template.json, published.json and case.json:
//
//	{"source": {...},            // pfsrd2-data paths the snapshots came from
//	 "selections": [...],        // GM choices, read off the published block
//	 "gate_numbers": true,       // Elite/Weak: every number must match
//	 "known": {"<diff>": "<bead or reason>"},
//	 "trimmed": {"<field>": ["name", ...]},          // standing rule, below
//	 "variant_authored": {"<field>": ["name", ...]}}  // standing rule, below
//
// The test fails on any diff not in "known", and on a "known" entry that no
// longer occurs (fixed: remove it). Numeric drift on other templates is
// logged, not gated.
//
// Standing allowed differences (Devon, kdmm): each case lists, per field, the
// names it applies to, so the rule stays scoped and evidenced per pair.
//   - trimmed: published cut it for space; the engine keeps it (our goal is
//     to be complete). The engine must have it and published must not.
//   - variant_authored: Paizo added it to this published creature; the
//     template doesn't print it. Published must have it and the engine not.
// A listed name that no longer fits its rule fails, like a stale "known".

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
)

type goldenCase struct {
	Selections  []SelectionChoice `json:"selections"`
	GateNumbers bool              `json:"gate_numbers"`
	Known       map[string]string `json:"known"`
	// Standing allowed differences, field → names (see the header).
	Trimmed         map[string][]string `json:"trimmed"`
	VariantAuthored map[string][]string `json:"variant_authored"`
}

// applyStandingRules removes each case's standing-rule names from the side
// that has them, returning a problem line for any name that doesn't fit its
// rule (stale or wrong).
func applyStandingRules(got, want goldenFacts, c goldenCase) (problems []string) {
	drop := func(f goldenFacts, field, name string) bool {
		items := strings.Split(f.sets[field], ", ")
		for i, it := range items {
			if it == name {
				f.sets[field] = strings.Join(append(items[:i:i], items[i+1:]...), ", ")
				return true
			}
		}
		return false
	}
	has := func(f goldenFacts, field, name string) bool {
		for _, it := range strings.Split(f.sets[field], ", ") {
			if it == name {
				return true
			}
		}
		return false
	}
	for rule, m := range map[string]struct {
		names       map[string][]string
		from, other goldenFacts
	}{
		"trimmed":          {c.Trimmed, got, want},
		"variant_authored": {c.VariantAuthored, want, got},
	} {
		for field, names := range m.names {
			for _, n := range names {
				if has(m.other, field, n) || !drop(m.from, field, n) {
					problems = append(problems, fmt.Sprintf("%s %s %q no longer fits its rule (remove it from case.json)", rule, field, n))
				}
			}
		}
	}
	sort.Strings(problems)
	return problems
}

// Allowed deltas: rarity and alignment/sanctification are GM or author
// choices, not template output.
var goldenIgnoredTraits = map[string]bool{
	"common": true, "uncommon": true, "rare": true, "unique": true,
	"good": true, "evil": true, "lawful": true, "chaotic": true, "neutral": true,
	"holy": true, "unholy": true,
}

// goldenFacts is the comparable view of a stat block: the gated fields as
// sorted strings, the numbers separately.
type goldenFacts struct {
	sets    map[string]string
	numbers map[string]float64
}

func loadGoldenJSON(t *testing.T, path string, v any) {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read %s: %v", path, err)
	}
	if err := json.Unmarshal(data, v); err != nil {
		t.Fatalf("parse %s: %v", path, err)
	}
}

func gmap(v any, keys ...string) any {
	for _, k := range keys {
		m, ok := v.(map[string]any)
		if !ok {
			return nil
		}
		v = m[k]
	}
	return v
}

func lowerNames(items []any, skip map[string]bool) []string {
	var out []string
	for _, it := range items {
		if n, ok := gmap(it, "name").(string); ok && !skip[strings.ToLower(n)] {
			out = append(out, strings.ToLower(strings.TrimSpace(n)))
		}
	}
	return out
}

func joinSorted(xs []string) string {
	seen := map[string]bool{}
	var u []string
	for _, x := range xs {
		if !seen[x] {
			seen[x] = true
			u = append(u, x)
		}
	}
	sort.Strings(u)
	return strings.Join(u, ", ")
}

// collectAbilityNames walks the stat block for ability sections (skipping the
// embedded universal-ability and link copies).
func collectAbilityNames(v any, out *[]string) {
	switch x := v.(type) {
	case map[string]any:
		if x["subtype"] == "ability" {
			if n, ok := x["name"].(string); ok {
				*out = append(*out, strings.ToLower(strings.TrimSpace(n)))
			}
		}
		for k, c := range x {
			if k == "universal_monster_ability" || k == "links" || k == "link" || k == "family" {
				continue
			}
			collectAbilityNames(c, out)
		}
	case []any:
		for _, c := range x {
			collectAbilityNames(c, out)
		}
	}
}

func extractGoldenFacts(creature map[string]any) goldenFacts {
	sb := creature["stat_block"]
	ct := gmap(sb, "creature_type")
	f := goldenFacts{sets: map[string]string{}, numbers: map[string]float64{}}

	if lv, ok := gmap(ct, "level").(float64); ok {
		f.sets["level"] = fmt.Sprint(lv)
	}
	f.sets["size"] = strings.ToLower(fmt.Sprint(gmap(ct, "size")))
	f.sets["traits"] = joinSorted(lowerNames(gslice(gmap(ct, "traits")), goldenIgnoredTraits))

	var imm, res, weak []string
	for _, hp := range gslice(gmap(sb, "defense", "hitpoints")) {
		imm = append(imm, lowerNames(gslice(gmap(hp, "immunities")), nil)...)
		res = append(res, lowerNames(gslice(gmap(hp, "resistances")), nil)...)
		weak = append(weak, lowerNames(gslice(gmap(hp, "weaknesses")), nil)...)
		if v, ok := gmap(hp, "hp").(float64); ok {
			f.numbers["hp"] = v
		}
	}
	f.sets["immunities"] = joinSorted(imm)
	f.sets["resistances"] = joinSorted(res)
	f.sets["weaknesses"] = joinSorted(weak)
	f.sets["senses"] = joinSorted(lowerNames(gslice(gmap(sb, "senses", "special_senses")), nil))

	var speeds []string
	for _, m := range gslice(gmap(sb, "offense", "speed", "movement")) {
		speeds = append(speeds, fmt.Sprint(gmap(m, "movement_type")))
	}
	f.sets["speed types"] = joinSorted(speeds)

	var abil []string
	collectAbilityNames(sb, &abil)
	f.sets["abilities"] = joinSorted(abil)

	for name, path := range map[string][]string{
		"ac":         {"defense", "ac", "value"},
		"fort":       {"defense", "saves", "fort", "value"},
		"ref":        {"defense", "saves", "ref", "value"},
		"will":       {"defense", "saves", "will", "value"},
		"perception": {"senses", "perception", "value"},
	} {
		if v, ok := gmap(sb, path...).(float64); ok {
			f.numbers[name] = v
		}
	}
	return f
}

// diffGoldenFacts returns one line per gated difference, sorted, and the
// ungated numeric drift separately.
func diffGoldenFacts(got, want goldenFacts, gateNumbers bool) (gated, drift []string) {
	for k, w := range want.sets {
		if g := got.sets[k]; g != w {
			gated = append(gated, fmt.Sprintf("%s: engine [%s] != published [%s]", k, g, w))
		}
	}
	for k, w := range want.numbers {
		g, ok := got.numbers[k]
		if ok && g == w {
			continue
		}
		line := fmt.Sprintf("%s: engine %v != published %v", k, g, w)
		if gateNumbers {
			gated = append(gated, line)
		} else {
			drift = append(drift, line)
		}
	}
	sort.Strings(gated)
	sort.Strings(drift)
	return gated, drift
}

func runGoldenCase(t *testing.T, dir string) (gated, drift []string, c goldenCase) {
	t.Helper()
	var base, published map[string]any
	var tmpl TemplateJSON
	loadGoldenJSON(t, filepath.Join(dir, "case.json"), &c)
	loadGoldenJSON(t, filepath.Join(dir, "base.json"), &base)
	loadGoldenJSON(t, filepath.Join(dir, "template.json"), &tmpl)
	loadGoldenJSON(t, filepath.Join(dir, "published.json"), &published)

	res, err := ApplyWithSelections(base, tmpl, c.Selections)
	if err != nil {
		t.Fatalf("apply: %v", err)
	}
	got, want := extractGoldenFacts(res.Creature), extractGoldenFacts(published)
	problems := applyStandingRules(got, want, c)
	gated, drift = diffGoldenFacts(got, want, c.GateNumbers)
	return append(gated, problems...), drift, c
}

func TestGoldenTemplatePairs(t *testing.T) {
	dirs, _ := filepath.Glob(filepath.Join("testdata", "golden", "*"))
	if len(dirs) == 0 {
		t.Fatal("no golden cases found")
	}
	for _, dir := range dirs {
		t.Run(filepath.Base(dir), func(t *testing.T) {
			gated, drift, c := runGoldenCase(t, dir)
			for _, d := range drift {
				t.Logf("numeric drift (not gated): %s", d)
			}
			seen := map[string]bool{}
			for _, d := range gated {
				seen[d] = true
				if _, ok := c.Known[d]; !ok {
					t.Errorf("unexpected diff: %s", d)
				}
			}
			for d, why := range c.Known {
				if !seen[d] {
					t.Errorf("known diff no longer occurs (remove it from case.json): %s [%s]", d, why)
				}
			}
		})
	}
}

// Known-bad self-test: the comparator must catch a deliberately wrong
// published block, or a green run means nothing.
func TestGoldenTemplatePairs_SelfTest(t *testing.T) {
	var c goldenCase
	var base map[string]any
	var tmpl TemplateJSON
	dir := filepath.Join("testdata", "golden", "starved_staff")
	loadGoldenJSON(t, filepath.Join(dir, "case.json"), &c)
	loadGoldenJSON(t, filepath.Join(dir, "base.json"), &base)
	loadGoldenJSON(t, filepath.Join(dir, "template.json"), &tmpl)
	res, err := ApplyWithSelections(base, tmpl, c.Selections)
	if err != nil {
		t.Fatalf("apply: %v", err)
	}
	engine := extractGoldenFacts(res.Creature)

	// The engine's own output compared with itself must be clean.
	if gated, drift := diffGoldenFacts(engine, engine, true); len(gated)+len(drift) != 0 {
		t.Fatalf("self-compare not clean: %v %v", gated, drift)
	}

	// Keyed by the diff field each mutation must be caught on.
	for field, mutate := range map[string]func(sb map[string]any){
		"level": func(sb map[string]any) { sb["creature_type"].(map[string]any)["level"] = float64(99) },
		"traits": func(sb map[string]any) {
			ct := sb["creature_type"].(map[string]any)
			ct["traits"] = append(gslice(ct["traits"]), map[string]any{"name": "Fiend"})
		},
		"immunities": func(sb map[string]any) {
			hp := gslice(gmap(sb, "defense", "hitpoints"))[0].(map[string]any)
			hp["immunities"] = []any{}
		},
		"abilities": func(sb map[string]any) {
			hp := gslice(gmap(sb, "defense", "hitpoints"))[0].(map[string]any)
			hp["automatic_abilities"] = append(gslice(hp["automatic_abilities"]), map[string]any{"subtype": "ability", "name": "Bogus Aura"})
		},
		"ac": func(sb map[string]any) { sb["defense"].(map[string]any)["ac"].(map[string]any)["value"] = float64(1) },
	} {
		bad := deepCopy(res.Creature).(map[string]any)
		mutate(bad["stat_block"].(map[string]any))
		gated, _ := diffGoldenFacts(engine, extractGoldenFacts(bad), true)
		if len(gated) != 1 || !strings.HasPrefix(gated[0], field+":") {
			t.Errorf("known-bad %q: want exactly one %q diff, got %v", field, field, gated)
		}
	}
}
