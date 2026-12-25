package template

import "testing"

func TestTemplatesLeaveFlatCheckDCsAlone(t *testing.T) {
	const target = "$.ability.saving_throw[*].dc"
	for _, eff := range []Effect{
		{Operation: "adjustment", Target: target, Value: 2.0},
		{Operation: "replace", Target: target, Value: 24.0},
		{Operation: "raise_to", Target: target, Value: 24.0},
	} {
		flat := map[string]any{"dc": 15.0, "save_type": "Flat Check", "text": "DC 15 flat check"}
		will := map[string]any{"dc": 22.0, "save_type": "Will", "text": "DC 22 Will"}
		a := map[string]any{"text": "It attempts a DC 15 flat check, then a DC 22 Will save.", "saving_throw": []any{flat, will}}
		if err := applyEffectGroup(map[string]any{"ability": a}, []Effect{eff}); err != nil {
			t.Fatal(err)
		}
		if flat["dc"] != 15.0 || flat["text"] != "DC 15 flat check" || will["dc"] != 24.0 {
			t.Errorf("%s: flat %v, will %v", eff.Operation, flat, will)
		}
		if want := "It attempts a DC 15 flat check, then a DC 24 Will save."; a["text"] != want {
			t.Errorf("%s: text %q, want %q", eff.Operation, a["text"], want)
		}
	}
}
