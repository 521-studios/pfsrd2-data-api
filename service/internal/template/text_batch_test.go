package template

import "testing"

func adjustDCs(ability map[string]any, by float64) {
	sb := map[string]any{"offense": map[string]any{"offensive_actions": []any{map[string]any{"ability": ability}}}}
	eff := Effect{Operation: "adjustment", Target: "$.offense.offensive_actions[*].ability.saving_throw[*].dc", Value: by}
	if err := applyEffectGroup(sb, []Effect{eff}); err != nil {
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
	a := map[string]any{"range": map[string]any{"value": 27.0, "text": "27 feet"}, "effect": "A DC 27 save."}
	sb := map[string]any{"ability": a}
	if err := applyEffectGroup(sb, []Effect{{Operation: "adjustment", Target: "$.ability.range.value", Value: 3.0}}); err != nil {
		t.Fatal(err)
	}
	if text := a["range"].(map[string]any)["text"]; text != "30 feet" || a["effect"] != "A DC 27 save." {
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
		if err := applyEffectGroup(map[string]any{"abilities": []any{a, b}}, []Effect{c.eff}); err != nil {
			t.Fatal(err)
		}
		if a["effect"] != c.first || b["effect"] != c.second {
			t.Errorf("%s: %q, %q; want %q, %q", c.eff.Operation, a["effect"], b["effect"], c.first, c.second)
		}
	}
}

func TestFilteredTargetsShareOneTextBatch(t *testing.T) {
	a := map[string]any{"text": "DC 27, or DC 29 at night", "saving_throw": saves(27, 29)}
	eff := Effect{Operation: "adjustment", Target: "$.ability.saving_throw[?(@.save_type=='Will')].dc", Value: 2.0}
	if err := applySingleEffect(map[string]any{"ability": a}, eff, -1); err != nil {
		t.Fatal(err)
	}
	if a["text"] != "DC 29, or DC 31 at night" {
		t.Errorf("text %q", a["text"])
	}
}

func TestFirstNewValueForANumberWins(t *testing.T) {
	m := map[string]any{"text": "DC 22"}
	var b textBatch
	b.queue(m, "text", "22", "24")
	b.queue(m, "text", "22", "30")
	b.flush()
	if m["text"] != "DC 24" {
		t.Errorf("text %q", m["text"])
	}
}

func TestReplaceNumbers(t *testing.T) {
	news := map[string]string{"27": "29", "29": "31", "-1": "1"}
	for in, want := range map[string]string{
		"27/29": "29/31", "27 27": "29 29", "127 270 27": "127 270 29", "5-1": "5-1", "-1, x": "1, x", "": "",
	} {
		if got := replaceNumbers(in, `[^\d]`, news); got != want {
			t.Errorf("replaceNumbers(%q) = %q, want %q", in, got, want)
		}
	}
	for in, want := range map[string]string{
		"DC 27, 27 feet": "DC 29, 27 feet", "27 feet, DC 27": "27 feet, DC 29", "DC 27/DC 29": "DC 29/DC 31",
	} {
		if got := replaceNumbers(in, "DC ", news); got != want {
			t.Errorf("replaceNumbers(%q) after DC = %q, want %q", in, got, want)
		}
	}
}
