package jsengine

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/wI2L/jsondiff"

	"github.com/521studios/pfsrd2-data-api/internal/template"
)

func TestCommitIsAGitCommit(t *testing.T) {
	if !regexp.MustCompile(`^[0-9a-f]{40}$`).MatchString(Commit) {
		t.Fatalf("Commit = %q: engine.js was not written by scripts/vendor-engine.sh", Commit)
	}
}

// Every golden pair gives the same creature from both engines.
func TestMatchesGoOnGoldenPairs(t *testing.T) {
	dirs, _ := filepath.Glob("../template/testdata/golden/*")
	if len(dirs) == 0 {
		t.Fatal("no golden pairs")
	}
	for _, dir := range dirs {
		t.Run(filepath.Base(dir), func(t *testing.T) {
			var creature map[string]any
			var tmpl template.TemplateJSON
			var c struct {
				Selections []template.SelectionChoice `json:"selections"`
			}
			creatureJSON := readJSON(t, filepath.Join(dir, "base.json"), &creature)
			tmplJSON := readJSON(t, filepath.Join(dir, "template.json"), &tmpl)
			readJSON(t, filepath.Join(dir, "case.json"), &c)

			want, err := template.ApplyWithSelections(creature, tmpl, c.Selections)
			if err != nil {
				t.Fatal(err)
			}
			wantJSON, _ := json.Marshal(want.Creature)
			selections, _ := json.Marshal(c.Selections)
			got, _, err := Apply(t.Context(), creatureJSON, tmplJSON, selections, nil)
			if err != nil {
				t.Fatal(err)
			}
			patch, err := jsondiff.CompareJSON(wantJSON, got)
			if err != nil {
				t.Fatal(err)
			}
			if len(patch) > 0 {
				t.Errorf("go to js: %s", patch)
			}
		})
	}
}

func readJSON(t *testing.T, path string, v any) []byte {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(b, v); err != nil {
		t.Fatal(err)
	}
	return b
}

func TestEngineErrorIsReturned(t *testing.T) {
	_, _, err := Apply(t.Context(), []byte(`{}`), []byte(`{}`), []byte(`null`), nil)
	if err == nil || !strings.Contains(err.Error(), "creature has no stat_block") {
		t.Errorf("err = %v, want the engine's own message", err)
	}
}

// A Go stack overflow can't be recovered, so this passes by finishing at all.
func TestDeepNestingDoesNotKillTheProcess(t *testing.T) {
	deep := strings.Repeat("[", 9_900) + strings.Repeat("]", 9_900) // encoding/json refuses 10,000
	_, _, _ = Apply(t.Context(), []byte(`{"stat_block":{"x":`+deep+`}}`), []byte(`{}`), []byte(`null`), nil)
}

const (
	swapCreature = `{"stat_block":{"offense":{"offensive_actions":[{"spells":{"spell_list":[
		{"level":1,"spells":[{"name":"fear"}]}]}}]}}}`
	swapTemplate = `{"monster_template":{"changes":[{"change_category":"spells","text":"x","effects":[{"operation":"select",
		"target":"$.offense.offensive_actions[*].spells.spell_list[*].spells",
		"selection":{"type":"select","action":"replace","constraint":"air"}}]}]}}`
	swapSelection = `[{"id":"c0/e0","spell_swaps":[{"from":"fear","replacement_game_id":"gust"}]}]`
)

func TestSpellResolver(t *testing.T) {
	apply := func(resolve func(string) (map[string]any, error)) (string, error) {
		out, _, err := Apply(t.Context(), []byte(swapCreature), []byte(swapTemplate), []byte(swapSelection), resolve)
		return string(out), err
	}
	out, err := apply(func(id string) (map[string]any, error) {
		if id != "gust" {
			t.Errorf("resolver asked for %q", id)
		}
		return map[string]any{"name": "Gust of Wind", "aonid": 152,
			"spell": map[string]any{"rank": 1, "traits": []any{map[string]any{"name": "Air"}}}}, nil
	})
	if err != nil || !strings.Contains(out, `"gust of wind"`) || strings.Contains(out, `"fear"`) {
		t.Errorf("swap: %s, %v", out, err)
	}
	if _, err := apply(func(string) (map[string]any, error) { return nil, nil }); err == nil {
		t.Error("a missing spell was accepted")
	}
	if _, err := apply(nil); err == nil {
		t.Error("a swap without a resolver was accepted")
	}
	boom := errors.New("s3 is down")
	if _, err := apply(func(string) (map[string]any, error) { return nil, boom }); err == nil || !strings.Contains(err.Error(), boom.Error()) {
		t.Errorf("err = %v, want the resolver's", err)
	}
}

// A cancelled request (or the 5 s timeout, which cancels the same way) stops the engine.
func TestCancelStopsTheEngine(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	_, _, err := Apply(ctx, []byte(swapCreature), []byte(swapTemplate), []byte(swapSelection), func(string) (map[string]any, error) {
		cancel()
		time.Sleep(100 * time.Millisecond) // let the interrupt land before the engine runs on
		return map[string]any{"name": "Gust of Wind", "aonid": 152,
			"spell": map[string]any{"rank": 1, "traits": []any{map[string]any{"name": "Air"}}}}, nil
	})
	if err == nil || !strings.Contains(err.Error(), context.Canceled.Error()) {
		t.Errorf("err = %v, want context canceled", err)
	}
}
