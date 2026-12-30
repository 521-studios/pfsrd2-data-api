package jsengine

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
)

// Mana Wastes Mutant's Strikes and reach (e9zx7). 521-engine's test/templates.test.js has the same cases.

const (
	reachItem = `{"name":"Reach","type":"trait"}`
	onActions = `"target":"$.offense.offensive_actions"`
	maw       = `{"operation":"add_strike",` + onActions + `,"item":{"weapon":"maw","damage_type":"piercing","traits":["Unarmed"],"copy":"highest"}}`
	tentacle  = `{"operation":"add_strike",` + onActions + `,"item":{"weapon":"tentacle","damage_type":"bludgeoning","traits":["Agile","Unarmed"],"copy":"agile","extra_damage":[{"effect":"Grab"}]}}`
	longer    = `{"operation":"increase_reach","target":"$.offense.offensive_actions[*].attack","value":5,"item":` + reachItem + `}`
	agile     = `{"name":"Agile"}`
)

// strike is one attack with a second damage entry, and the penalties its traits give.
func strike(kind, weapon, formula, traits string, bonus int) string {
	step := 5
	if strings.Contains(traits, "Agile") {
		step = 4
	}
	shown := fmt.Sprintf("%+d/%+d", bonus-step, bonus-2*step)
	return fmt.Sprintf(`{"attack":{"attack_type":%q,"weapon":%q,"traits":[%s],"bonus":{"bonuses":[%d,%d,%d],"link":{"name":%q,"alt":%q}},"damage":[{"formula":%q,"damage_type":"slashing"},{"formula":"1d6","damage_type":"fire"}]}}`,
		kind, weapon, traits, bonus, bonus-step, bonus-2*step, shown, shown, formula)
}

func creatureWith(actions ...string) string {
	return `{"stat_block":{"offense":{"offensive_actions":[` + strings.Join(actions, ",") + `]}}}`
}

func oneChange(effects ...string) string {
	return `{"monster_template":{"changes":[{"effects":[` + strings.Join(effects, ",") + `]}]}}`
}

// describe is each Strike as "weapon formula+extras bonuses link reach".
func describe(t *testing.T, creature map[string]any) []string {
	t.Helper()
	b, err := json.Marshal(creature)
	if err != nil {
		t.Fatal(err)
	}
	var c struct {
		StatBlock struct {
			Offense struct {
				Actions []struct {
					Attack struct {
						Weapon string
						Damage []struct{ Formula, Effect string }
						Bonus  struct {
							Bonuses []int
							Link    struct{ Name, Alt string }
						}
						Traits []struct {
							Name  string
							Value any
						}
					}
				} `json:"offensive_actions"`
			}
		} `json:"stat_block"`
	}
	if err := json.Unmarshal(b, &c); err != nil {
		t.Fatal(err)
	}
	var out []string
	for _, w := range c.StatBlock.Offense.Actions {
		a := w.Attack
		s := a.Weapon
		for _, d := range a.Damage {
			s += " " + d.Formula + d.Effect
		}
		s += fmt.Sprintf(" %v %s %s", a.Bonus.Bonuses, a.Bonus.Link.Name, a.Bonus.Link.Alt)
		for _, tr := range a.Traits {
			if tr.Name == "Reach" {
				s += fmt.Sprintf(" reach %v", tr.Value)
			}
		}
		out = append(out, s)
	}
	return out
}

func TestAddStrikeCopyParity(t *testing.T) {
	many := []string{
		strike("melee", "claw", "2d6+6", agile, 21), strike("melee", "axe", "2d12+6", "", 20), strike("melee", "pick", "2d12+6", "", 17),
		strike("melee", "tail", "2d8+6", agile, 19), strike("ranged", "bow", "9d12", "", 20),
	}
	for _, tc := range []struct {
		name    string
		actions []string
		effect  string
		want    string // the last Strike
	}{
		{"highest: the first of equals, never a ranged one", many, maw, "maw 2d12+6 [20 15 10] +15/+10 +15/+10"},
		{"agile: the most damaging agile one in full, then Grab", many, tentacle, "tentacle 2d8+6 Grab [19 15 11] +15/+11 +15/+11"},
		{"from agile to not", []string{strike("melee", "claw", "1d6", agile, 12)}, maw, "maw 1d6 [12 7 2] +7/+2 +7/+2"},
		{"from not to agile, below 0", []string{strike("melee", "axe", "2d8+9", "", 5)}, tentacle, "tentacle 2d8+4 Grab [5 1 -3] +1/-3 +1/-3"},
		{"penalties that never fit the traits", []string{strings.ReplaceAll(strike("melee", "jaws", "1d6", "", 9), `"traits":[]`, `"traits":[`+agile+`]`)}, tentacle, "tentacle 1d6 Grab [9 5 1] +5/+1 +5/+1"},
		{"no melee Strike", []string{strike("ranged", "bow", "1d8", "", 9)}, maw, "bow 1d8 1d6 [9 4 -1] +4/-1 +4/-1"},
		{"there already", []string{strike("melee", "maw", "1d8", "", 9)}, maw, "maw 1d8 1d6 [9 4 -1] +4/-1 +4/-1"},
		{"no copy: the least damaging, with its own penalties", many, `{"operation":"add_strike",` + onActions + `,"item":{"weapon":"fist"}}`, "fist 2d6+6 [21 17 13] +17/+13 +17/+13"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, _, err := applyBoth(t, creatureWith(tc.actions...), oneChange(tc.effect))
			if err != nil {
				t.Fatal(err)
			}
			strikes := describe(t, got)
			if last := strikes[len(strikes)-1]; last != tc.want {
				t.Errorf("last Strike %q, want %q", last, tc.want)
			}
		})
	}
}

func TestStrikeCutToThreeQuartersParity(t *testing.T) {
	for formula, want := range map[string]string{
		"2d8+9": "2d8+4", "2d12": "2d8", "3d4": "2d4", "1d4": "1d4", "1d12": "1d8", "1d6+1": "1d4", "2d12+12": "2d12+5", "3d10+15": "3d10+7",
		"1d20": "1d12+1", "4d4": "3d4", "2d4": "1d4+1", "2d6": "2d4", "1d6-1": "1d4", "10": "7", "1": "1",
		"1d4-1": "1d4-1", "1d6-3": "1d6-3", "1d6-2": "1d6-2", "0": "0", // a cut would average more
	} {
		got, _, err := applyBoth(t, creatureWith(strike("melee", "axe", formula, "", 9)), oneChange(tentacle))
		if err != nil {
			t.Fatal(err)
		}
		if last := describe(t, got)[1]; !strings.HasPrefix(last, "tentacle "+want+" Grab") {
			t.Errorf("%s: %s, want %s", formula, last, want)
		}
	}
}

func TestIncreaseReachParity(t *testing.T) {
	for value, want := range map[string]string{
		`"10 feet"`: "15 feet", `"0 feet"`: "5 feet", `null`: "15 feet", `"10"`: "15 feet", `10`: "15 feet",
		`"10 feet [with wild morph]"`: "15 feet [with wild morph]", `"long"`: "long",
	} {
		got, _, err := applyBoth(t, creatureWith(strike("melee", "arm", "1d8", `{"name":"Reach","value":`+value+`}`, 9)), oneChange(longer))
		if err != nil {
			t.Fatal(err)
		}
		if s := describe(t, got)[0]; !strings.HasSuffix(s, " reach "+want) {
			t.Errorf("%s: %s, want %s", value, s, want)
		}
	}
	got, _, err := applyBoth(t, creatureWith(strike("melee", "whip", "1d4", reachItem, 9), strike("melee", "fist", "1d4", agile, 9),
		`{"attack":{"attack_type":"melee","weapon":"horn"}}`, strike("ranged", "bow", "1d8", "", 9), `{"ability":{"name":"Grab","text":"a foe within its reach"}}`), oneChange(longer))
	if err != nil {
		t.Fatal(err)
	}
	for i, want := range []string{" reach 15 feet", " reach 10 feet", " reach 10 feet", "+4/-1", ""} {
		if s := describe(t, got)[i]; !strings.HasSuffix(s, want) || want == "+4/-1" && strings.Contains(s, "reach") {
			t.Errorf("%d: %q, want %q", i, s, want)
		}
	}
}

func TestReachReachesStrikesPickedLaterParity(t *testing.T) {
	base := creatureWith(strike("melee", "axe", "2d12+12", `{"name":"Reach","value":"5 feet"}`, 20))
	pick := func(effects ...string) string {
		for i, e := range effects {
			effects[i] = fmt.Sprintf(`{"name":"o%d","effects":[%s]}`, i, e)
		}
		return `{"operation":"select",` + onActions + `,"selection":{"options":[` + strings.Join(effects, ",") + `]}}`
	}
	one, two := oneChange(pick(maw, tentacle, longer)), oneChange(pick(maw, longer), pick(tentacle))
	want := map[string]bool{
		"axe 2d12+12 1d6 [20 15 10] +15/+10 +15/+10 reach 10 feet": true, "maw 2d12+12 [20 15 10] +15/+10 +15/+10 reach 10 feet": true,
		"tentacle 2d12+5 Grab [20 16 12] +16/+12 +16/+12 reach 10 feet": true,
	}
	for _, tc := range []struct{ tmpl, picks string }{
		{one, `[{"id":"c0/e0","option_indices":[0,1,2]}]`}, {one, `[{"id":"c0/e0","option_indices":[0,2,1]}]`}, {one, `[{"id":"c0/e0","option_indices":[1,0,2]}]`},
		{one, `[{"id":"c0/e0","option_indices":[1,2,0]}]`}, {one, `[{"id":"c0/e0","option_indices":[2,0,1]}]`}, {one, `[{"id":"c0/e0","option_indices":[2,1,0]}]`},
		{two, `[{"id":"c0/e0","option_indices":[1,0]},{"id":"c0/e1","option_indices":[0]}]`}, {two, `[{"id":"c0/e1","option_indices":[0]},{"id":"c0/e0","option_indices":[1,0]}]`},
		{oneChange(longer, pick(maw, tentacle)), `[{"id":"c0/e1","option_indices":[0,1]}]`}, // the reach isn't a pick
	} {
		res, err := applyBothWith(t, base, tc.tmpl, tc.picks)
		if err != nil {
			t.Fatal(err)
		}
		got := describe(t, res.Creature)
		for _, s := range got {
			if !want[s] {
				t.Errorf("%s: %q", tc.picks, s)
			}
		}
		if len(got) != 3 {
			t.Errorf("%s: %d Strikes", tc.picks, len(got))
		}
	}

	// A longer reach on one Strike is that Strike's.
	axe := strings.Replace(longer, "[*]", "[?(@.attack.weapon=='axe')]", 1)
	got, _, err := applyBoth(t, base, oneChange(axe, maw))
	if err != nil {
		t.Fatal(err)
	}
	if s := describe(t, got)[1]; strings.Contains(s, "reach") {
		t.Errorf("the maw got the axe's reach: %s", s)
	}
}

func TestStrikeCopyAndReachRejectABadEffect(t *testing.T) {
	with := func(old, new string) string { return strings.Replace(longer, old, new, 1) }
	for name, effect := range map[string]string{
		"copy":                      `{"operation":"add_strike",` + onActions + `,"item":{"weapon":"fist","copy":"lowest"}}`,
		"copy, there already":       `{"operation":"add_strike",` + onActions + `,"item":{"weapon":"axe","copy":"lowest"}}`,
		"copy null":                 `{"operation":"add_strike",` + onActions + `,"item":{"weapon":"fist","copy":null}}`,
		"extra_damage of strings":   `{"operation":"add_strike",` + onActions + `,"item":{"weapon":"fist","extra_damage":["Grab"]}}`,
		"extra_damage not a list":   `{"operation":"add_strike",` + onActions + `,"item":{"weapon":"fist","extra_damage":{"effect":"Grab"}}}`,
		"reach not a number":        with(`"value":5`, `"value":"far"`),
		"reach of 0":                with(`"value":5`, `"value":0`),
		"reach of a fraction":       with(`"value":5`, `"value":2.5`),
		"reach without the trait":   with(`,"item":`+reachItem, ``),
		"reach from another number": with(`"value":5`, `"value_from":"$.offense.offensive_actions[0].attack.bonus.bonuses[0]"`),
	} {
		if _, _, err := applyBoth(t, creatureWith(strike("melee", "axe", "1d8", "", 9)), oneChange(effect)); err == nil {
			t.Errorf("%s: no error", name)
		}
	}
}
