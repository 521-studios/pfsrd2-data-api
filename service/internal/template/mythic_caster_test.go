package template

import (
	"encoding/json"
	"testing"
)

// The op shapes sent to the parser session for the mythic caster (odq2):
// Devastating Magic is replace + spell-table value_from in a level chain,
// Mythic Knowledge is set_tradition_skill.
const devastatingMagic = `{"change_category":"spells","effects":[
 {"operation":"replace","target":"$.offense.offensive_actions[*].spells.saving_throw.dc","value_from":"$.creature_type.level | extreme_spell_dc_for_level","conditional":"$.creature_type.level >= 11"},
 {"operation":"replace","target":"$.offense.offensive_actions[*].spells.saving_throw.dc","value_from":"$.creature_type.level | high_spell_dc_for_level","conditional":"default"},
 {"operation":"replace","target":"$.offense.offensive_actions[*].spells.spell_attack","value_from":"$.creature_type.level | extreme_spell_attack_for_level","conditional":"$.creature_type.level >= 11"},
 {"operation":"replace","target":"$.offense.offensive_actions[*].spells.spell_attack","value_from":"$.creature_type.level | high_spell_attack_for_level","conditional":"default"}]}`

const mythicKnowledge = `{"change_category":"skills","effects":[{"operation":"set_tradition_skill","target":"$.statistics.skills","value_from":"$.creature_type.level | extreme_for_level"}]}`

func casterBlock(level float64, traditions ...string) map[string]any {
	var oas []any
	for _, t := range traditions {
		oas = append(oas, map[string]any{"spells": map[string]any{
			"spell_tradition": t, "spell_attack": float64(1),
			"saving_throw": map[string]any{"dc": float64(10), "text": "DC 10"},
		}})
	}
	return map[string]any{
		"creature_type": map[string]any{"level": level},
		"offense":       map[string]any{"offensive_actions": oas},
		"statistics": map[string]any{"skills": []any{
			map[string]any{"name": "Arcana", "value": float64(3)},
			map[string]any{"name": "Stealth", "value": float64(4)},
		}},
	}
}

func applyChangeJSON(t *testing.T, sb map[string]any, js string) {
	t.Helper()
	var c Change
	if err := json.Unmarshal([]byte(js), &c); err != nil {
		t.Fatal(err)
	}
	if err := applyChange(sb, c, nil, nil); err != nil {
		t.Fatalf("applyChange: %v", err)
	}
}

func TestDevastatingMagic(t *testing.T) {
	// GM Core spell table: L5 high DC 22/+14; L12 extreme DC 36/+28.
	for _, tc := range []struct{ level, dc, atk float64 }{{5, 22, 14}, {10, 29, 21}, {11, 34, 26}, {12, 36, 28}} {
		sb := casterBlock(tc.level, "Arcane", "Divine")
		applyChangeJSON(t, sb, devastatingMagic)
		for _, oa := range sb["offense"].(map[string]any)["offensive_actions"].([]any) {
			sp := oa.(map[string]any)["spells"].(map[string]any)
			st := sp["saving_throw"].(map[string]any)
			if st["dc"] != tc.dc || sp["spell_attack"] != tc.atk {
				t.Errorf("level %v: got DC %v attack %v, want %v/%v", tc.level, st["dc"], sp["spell_attack"], tc.dc, tc.atk)
			}
			if want := "DC " + jsonNum(tc.dc); st["text"] != want {
				t.Errorf("level %v: text %q not synced, want %q", tc.level, st["text"], want)
			}
		}
	}
}

func jsonNum(f float64) string { b, _ := json.Marshal(f); return string(b) }

func TestMythicKnowledge(t *testing.T) {
	skill := func(sb map[string]any, name string) any {
		for _, s := range sb["statistics"].(map[string]any)["skills"].([]any) {
			if m := s.(map[string]any); m["name"] == name {
				return m["value"]
			}
		}
		return nil
	}
	// L12 extreme skill 28: Arcana set in place, Religion added, Stealth untouched.
	sb := casterBlock(12, "Arcane", "divine")
	applyChangeJSON(t, sb, mythicKnowledge)
	if skill(sb, "Arcana") != float64(28) || skill(sb, "Religion") != float64(28) || skill(sb, "Stealth") != float64(4) {
		t.Errorf("skills after Mythic Knowledge: %v", sb["statistics"])
	}
	// No spellcasting: nothing changes.
	sb = casterBlock(12)
	applyChangeJSON(t, sb, mythicKnowledge)
	if skill(sb, "Arcana") != float64(3) || len(sb["statistics"].(map[string]any)["skills"].([]any)) != 2 {
		t.Errorf("non-caster changed: %v", sb["statistics"])
	}
	// Skill-less non-caster: no empty skills array left behind.
	sb = casterBlock(12)
	delete(sb["statistics"].(map[string]any), "skills")
	applyChangeJSON(t, sb, mythicKnowledge)
	if _, ok := sb["statistics"].(map[string]any)["skills"]; ok {
		t.Errorf("empty skills array created: %v", sb["statistics"])
	}
}

func TestSpellTableValueFrom(t *testing.T) {
	for _, tc := range []struct {
		op          string
		level, want float64
	}{
		{"high_spell_dc_for_level", -3, 16}, {"high_spell_dc_for_level", 24, 48}, {"high_spell_dc_for_level", 30, 48},
		{"extreme_spell_dc_for_level", 0, 19}, {"extreme_spell_attack_for_level", 24, 44}, {"high_spell_attack_for_level", 7, 17},
	} {
		sb := map[string]any{"creature_type": map[string]any{"level": tc.level}}
		got, err := evaluateValueFrom(sb, "$.creature_type.level | "+tc.op, nil)
		if err != nil || got != tc.want {
			t.Errorf("%s L%v: got %v (%v), want %v", tc.op, tc.level, got, err, tc.want)
		}
	}
}
