package template

import "testing"

// applyGroupAlone applies one group as a change of its own.
func applyGroupAlone(statBlock map[string]any, effects []Effect) error {
	var texts textBatch
	err := applyEffectGroup(statBlock, effects, &texts)
	texts.flush()
	return err
}

func adjustDCs(ability map[string]any, by float64) {
	sb := map[string]any{"offense": map[string]any{"offensive_actions": []any{map[string]any{"ability": ability}}}}
	eff := Effect{Operation: "adjustment", Target: "$.offense.offensive_actions[*].ability.saving_throw[*].dc", Value: by}
	if err := applyGroupAlone(sb, []Effect{eff}); err != nil {
		panic(err)
	}
}

func saves(dcs ...float64) []any {
	var out []any
	for _, dc := range dcs {
		out = append(out, map[string]any{"dc": dc, "save_type": "Will"})
	}
	return out
}

func TestDCInAbilitySentencesFollowsTheSave(t *testing.T) {
	for _, key := range []string{"effect", "success", "failure", "critical_success", "critical_failure"} {
		// Owlbear's Gnaw. A 22 that isn't a DC stays.
		a := map[string]any{key: "The target must attempt a DC 22 Will save within 22 feet.", "saving_throw": saves(22)}
		adjustDCs(a, 2)
		if want := "The target must attempt a DC 24 Will save within 22 feet."; a[key] != want {
			t.Errorf("%s = %q, want %q", key, a[key], want)
		}
	}
}

func TestSavesTwoApartAreEachRaisedOnce(t *testing.T) {
	const nue = "must attempt a DC 27 Will save (DC 29 at night)"
	for by, want := range map[float64]string{
		2:  "must attempt a DC 29 Will save (DC 31 at night)",
		-2: "must attempt a DC 25 Will save (DC 27 at night)",
	} {
		a := map[string]any{"text": nue, "effect": nue, "saving_throw": saves(27, 29)}
		adjustDCs(a, by)
		if a["text"] != want || a["effect"] != want {
			t.Errorf("%+v: text %q, effect %q, want %q", by, a["text"], a["effect"], want)
		}
	}
}

func TestOnlyAChangedDCReachesTheOutcomeFields(t *testing.T) {
	a := map[string]any{"range": map[string]any{"value": 27.0, "text": "27 feet"}, "effect": "A DC 27 save, 27 feet."}
	sb := map[string]any{"ability": a}
	if err := applyGroupAlone(sb, []Effect{{Operation: "adjustment", Target: "$.ability.range.value", Value: 3.0}}); err != nil {
		t.Fatal(err)
	}
	if text := a["range"].(map[string]any)["text"]; text != "30 feet" || a["effect"] != "A DC 27 save, 27 feet." {
		t.Errorf("text %q, effect %q", text, a["effect"])
	}
}

func TestEachAbilityFollowsItsOwnSave(t *testing.T) {
	for _, c := range []struct {
		eff    Effect
		first  string
		second string
	}{
		{Effect{Operation: "adjustment", Value: 2.0}, "A DC 24 save.", "A DC 26 save, not DC 22."},
		{Effect{Operation: "raise_to", Value: 23.0}, "A DC 23 save.", "A DC 24 save, not DC 22."},
		{Effect{Operation: "replace", Value: 30.0}, "A DC 30 save.", "A DC 30 save, not DC 22."},
	} {
		// The second ability's DC 22 isn't its save's, so the first one's change must not reach it.
		a := map[string]any{"effect": "A DC 22 save.", "saving_throw": saves(22)}
		b := map[string]any{"effect": "A DC 24 save, not DC 22.", "saving_throw": saves(24)}
		c.eff.Target = "$.abilities[*].saving_throw[*].dc"
		if err := applyGroupAlone(map[string]any{"abilities": []any{a, b}}, []Effect{c.eff}); err != nil {
			t.Fatal(err)
		}
		if a["effect"] != c.first || b["effect"] != c.second {
			t.Errorf("%s: %q, %q; want %q, %q", c.eff.Operation, a["effect"], b["effect"], c.first, c.second)
		}
	}
}

func TestFilteredTargetsShareOneTextBatch(t *testing.T) {
	a := map[string]any{"text": "DC 27, or DC 29 at night; range 27 feet", "saving_throw": saves(27, 29)}
	eff := Effect{Operation: "adjustment", Target: "$.ability.saving_throw[?(@.save_type=='Will')].dc", Value: 2.0}
	if err := applyGroupAlone(map[string]any{"ability": a}, []Effect{eff}); err != nil {
		t.Fatal(err)
	}
	if a["text"] != "DC 29, or DC 31 at night; range 27 feet" {
		t.Errorf("text %q", a["text"])
	}
}

func TestFirstNewValueForANumberWins(t *testing.T) {
	m := map[string]any{"text": "DC 22"}
	var b textBatch
	b.queue(m, "text", true, "22", "24")
	b.queue(m, "text", true, "22", "30")
	b.flush()
	if m["text"] != "DC 24" {
		t.Errorf("text %q", m["text"])
	}
}

func TestReplaceNumbers(t *testing.T) {
	news := map[string]string{"27": "29", "29": "31", "-1": "1"}
	for in, want := range map[string]string{
		"27/29": "29/31", "27 27": "29 29", "127 270 27": "127 270 29", "5-1": "5-1", "27-1": "29-1", "-1, x": "1, x", "": "",
		"DC 27, 27 feet": "DC 27, 29 feet",
	} {
		if got := replaceNumbers(in, nil, news); got != want {
			t.Errorf("replaceNumbers(%q) = %q, want %q", in, got, want)
		}
	}
	for in, want := range map[string]string{
		"DC 27, 27 feet": "DC 29, 27 feet", "27 feet, DC 27": "27 feet, DC 29", "DC 27/DC 29": "DC 29/DC 31", "DC 27/29": "DC 29/31",
	} {
		if got := replaceNumbers(in, news, nil); got != want {
			t.Errorf("replaceNumbers(%q) for a dc = %q, want %q", in, got, want)
		}
	}
	if got := replaceNumbers("DC 27, 27 feet", map[string]string{"27": "29"}, map[string]string{"27": "37"}); got != "DC 29, 37 feet" {
		t.Errorf("both kinds: %q", got)
	}
}

// 521-engine's test/templates.test.js has the same cases.
func TestADCChangeRewritesOnlyDCs(t *testing.T) {
	for _, c := range []struct {
		dc         float64
		text, want string
	}{
		{30, "Fire in a 30-foot cone (DC 30 basic Reflex save), then a 30 foot line.", "Fire in a 30-foot cone (DC 32 basic Reflex save), then a 30 foot line."},
		{24, "It can't use it again for 24 hours. DC 24 Will.", "It can't use it again for 24 hours. DC 26 Will."},
		{40, "It can Escape, but the DC to do so is 40, rather than its Athletics DC.", "It can Escape, but the DC to do so is 42, rather than its Athletics DC."},
		{18, "the DC for its Stench ability increases to 18 and its Stealth bonus drops.", "the DC for its Stench ability increases to 20 and its Stealth bonus drops."},
		{29, "DC of 29, DC is 29, DC 29", "DC of 31, DC is 31, DC 31"},
		{40, "DC 40, 6d6 acid, Escape DC 40, Rupture 40", "DC 42, 6d6 acid, Escape DC 42, Rupture 40"},
		{40, "The cyst has AC 40, 50 HP.", "The cyst has AC 40, 50 HP."},
		{30, "It uses its own DC, pulling the target up to 30 feet closer.", "It uses its own DC, pulling the target up to 30 feet closer."},
		{20, "The flat check to stop the bleeding starts at DC 20.", "The flat check to stop the bleeding starts at DC 20."},
		{20, "The DC of the flat check to stop the bleeding starts at 20.", "The DC of the flat check to stop the bleeding starts at 20."},
		{16, "if the caster succeeds at a DC 16 secret flat check.", "if the caster succeeds at a DC 16 secret flat check."},
		{15, "It can attempt an additional flat DC 15 check.", "It can attempt an additional flat DC 15 check."},
		{5, "a flat check with a DC equal to 5 + its level", "a flat check with a DC equal to 5 + its level"},
		{19, "(DC 19 basic Reflex save), after which it must attempt a DC 15 flat check", "(DC 21 basic Reflex save), after which it must attempt a DC 15 flat check"},
		{15, "A DC 15 Will save; on a failure, a DC 15 flat check.", "A DC 17 Will save; on a failure, a DC 15 flat check."},
		{22, "a DC 15 flat check and then a DC 22 Will save", "a DC 15 flat check and then a DC 24 Will save"},
		{1, "a DC 11 flat check (the DC of this flat check increases by 1 each round)", "a DC 11 flat check (the DC of this flat check increases by 1 each round)"},
		{22, "a DC 15 flat check, and the DC to Escape is 22", "a DC 15 flat check, and the DC to Escape is 24"},
		{10, "a DC 15 flat check, but with help the flat check is DC 10", "a DC 15 flat check, but with help the flat check is DC 10"},
		{21, "must succeed at a DC 21 Will save or become flat-footed. Flat-footed creatures: DC 21.", "must succeed at a DC 23 Will save or become flat-footed. Flat-footed creatures: DC 23."},
	} {
		a := map[string]any{"text": c.text, "effect": c.text, "saving_throw": saves(c.dc)}
		adjustDCs(a, 2)
		if a["text"] != c.want || a["effect"] != c.want {
			t.Errorf("text %q, effect %q, want %q", a["text"], a["effect"], c.want)
		}
	}
}

func TestIsDCAt(t *testing.T) {
	for _, c := range []struct {
		before, after string
		want          bool
	}{
		{"Escape DC ", "", true},
		{"ADC ", "", false},
		{"DCs ", "", false},
		// A stop ends what "DC" or "flat check" reaches.
		{"Escape DC. It pulls the target ", " feet", false},
		{"Escape DC, up to ", " feet", false},
		{"Escape DC; it pulls the target ", " feet", false},
		{"Escape DC | ", " feet", false},
		{"Escape DC\n", " feet", false},
		{"A flat check. Then DC ", " Will", true},
		{"a flat check; DC ", " Will", true},
		{"a flat check | DC ", " Will", true},
		{"a flat check\nDC ", " Will", true},
		{"Flat check DC ", "", false},
		{"Flat DC ", " check", false},
		{"DC ", " Flat Check", false},
		{"DC ", " secret flat check", false},
		{"a DC 15 secret flat check or DC ", " Will", true},
		{"a DC 15 Flat Check or DC ", " Will", true},
	} {
		if got := isDCAt(c.before, c.after); got != c.want {
			t.Errorf("isDCAt(%q, %q) = %v", c.before, c.after, got)
		}
	}
}

// 1n2za: an ability's saves and its checks are lists of their own, so separate effects. Its text has the DCs of both:
// what the first effect writes isn't rewritten by the second, in either order. 521-engine's tests have the same cases.
func TestEffectsOfOneChangeShareTheirDCRewrites(t *testing.T) {
	adjust := func(list string, by float64) Effect {
		return Effect{Operation: "adjustment", Target: "$.interaction_abilities[*]." + list + ".dc", Value: by}
	}
	const saving, checks, degree = "saving_throw[*]", "checks[*]", "degree_effects[*].checks[*]"
	for _, c := range []struct {
		name, text  string
		save, check float64
		effects     []Effect
		want        string
	}{
		{"Elite, Living Grove", "DC 22, 2d8 bludgeoning, Escape DC 20", 22, 20,
			[]Effect{adjust(saving, 2), adjust(checks, 2), adjust(degree, 2)}, "DC 24, 2d8 bludgeoning, Escape DC 22"},
		{"Weak, Living Grove", "DC 22, 2d8 bludgeoning, Escape DC 20", 22, 20,
			[]Effect{adjust(saving, -2), adjust(checks, -2), adjust(degree, -2)}, "DC 20, 2d8 bludgeoning, Escape DC 18"},
		{"Elite, Swordkeeper", "DC 32 Thievery checks; damage (DC 30 basic Reflex save)", 30, 32,
			[]Effect{adjust(saving, 2), adjust(checks, 2), adjust(degree, 2)}, "DC 34 Thievery checks; damage (DC 32 basic Reflex save)"},
		{"Elite, checks first", "DC 32 Thievery checks; damage (DC 34 basic Reflex save)", 34, 32,
			[]Effect{adjust(checks, 2), adjust(degree, 2), adjust(saving, 2)}, "DC 34 Thievery checks; damage (DC 36 basic Reflex save)"},
		{"one DC moved twice", "DC 22 Will save, Escape DC 26", 22, 26,
			[]Effect{adjust(saving, 2), {Operation: "raise_to", Target: "$.interaction_abilities[*]." + saving + ".dc", Value: 26.0}, adjust(checks, 2)},
			"DC 26 Will save, Escape DC 28"},
	} {
		check := func() []any { return []any{map[string]any{"dc": c.check, "subtype": "action_check"}} }
		a := map[string]any{"text": c.text, "failure": c.text, "saving_throw": saves(c.save), "checks": check(),
			"degree_effects": []any{map[string]any{"degree": "failure", "checks": check()}}}
		if err := applyChange(map[string]any{"interaction_abilities": []any{a}}, Change{Effects: c.effects}, nil, nil); err != nil {
			t.Fatal(err)
		}
		if a["text"] != c.want || a["failure"] != c.want {
			t.Errorf("%s: text %q, failure %q, want %q", c.name, a["text"], a["failure"], c.want)
		}
	}
}

func TestANumberMovedAgainInOneChange(t *testing.T) {
	to := func(target string, value float64) Effect {
		return Effect{Operation: "raise_to", Target: target, Value: value}
	}
	more := func(target string, by float64) Effect {
		return Effect{Operation: "adjustment", Target: target, Value: by}
	}
	first := map[string]any{"name": "A", "text": "DC 30, range 20 feet", "saving_throw": saves(30), "range": map[string]any{"value": 20.0}}
	other := map[string]any{"name": "B", "text": "DC 30", "saving_throw": saves(30)}
	sb := map[string]any{"abilities": []any{first, other}}
	const dcs, onlyA, feet = "$.abilities[*].saving_throw[*].dc", "$.abilities[?(@.name=='A')].saving_throw[*].dc", "$.abilities[?(@.name=='A')].range.value"
	err := applyChange(sb, Change{Effects: []Effect{to(dcs, 32), to(feet, 25), to(onlyA, 34), more(feet, 5), more(onlyA, 2)}}, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	if first["text"] != "DC 36, range 30 feet" || other["text"] != "DC 32" {
		t.Errorf("text %q and %q, want DC 36, range 30 feet and DC 32", first["text"], other["text"])
	}
}
