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

func TestReplaceNumbers(t *testing.T) {
	news := map[string]string{"27": "29", "29": "31", "-1": "1"}
	for in, want := range map[string]string{
		"27/29": "29/31", "27 27": "29 29", "127 270 27": "127 270 29", "5-1": "5-1", "-1, x": "1, x", "": "",
	} {
		if got := replaceNumbers(in, `[^\d]`, news); got != want {
			t.Errorf("replaceNumbers(%q) = %q, want %q", in, got, want)
		}
	}
}
