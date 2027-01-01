package jsengine

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/dop251/goja"
	"github.com/wI2L/jsondiff"

	"github.com/521studios/pfsrd2-data-api/internal/template"
)

func TestCommitIsAGitCommit(t *testing.T) {
	if !regexp.MustCompile(`^[0-9a-f]{40}$`).MatchString(Commit) {
		t.Fatalf("Commit = %q: engine.js was not written by scripts/vendor-engine.sh", Commit)
	}
}

// Every golden pair gives the same creature and patch document from both engines.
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
			wantJSON, _ := json.Marshal(want)
			selections, _ := json.Marshal(c.Selections)
			got, _, err := Apply(t.Context(), creatureJSON, tmplJSON, selections, Finders{})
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

// An ability that isn't an object has no name or category: both engines put it
// where an uncategorised one goes, a sense's name included.
func TestBareStringAbility(t *testing.T) {
	const creature = `{"stat_block":{"defense":{},"senses":{}}}`
	for _, tmpl := range []string{
		`{"monster_template":{"abilities":["Darkvision"]}}`,
		`{"monster_template":{"changes":[{"change_category":"abilities","abilities":["Darkvision"],"effects":[
			{"operation":"add_items","target":"$.defense.automatic_abilities","source":"$.abilities"}]}]}}`,
	} {
		got, _, err := applyBoth(t, creature, tmpl)
		if err != nil {
			t.Fatal(err)
		}
		b, err := json.Marshal(got["stat_block"])
		if want := `{"defense":{"automatic_abilities":["Darkvision"]},"senses":{}}`; err != nil || string(b) != want {
			t.Errorf("stat_block = %s, %v, want %s", b, err, want)
		}
	}
}

func TestEngineErrorIsReturned(t *testing.T) {
	_, _, err := Apply(t.Context(), []byte(`{}`), []byte(`{}`), []byte(`null`), Finders{})
	if !errors.Is(err, ErrRefused) || !strings.HasSuffix(err.Error(), ": creature has no stat_block") {
		t.Errorf("err = %v, want ErrRefused with the engine's own message and no stack", err)
	}
}

func TestBadSelectionMessage(t *testing.T) {
	_, _, err := Apply(t.Context(), []byte(swapCreature), []byte(swapTemplate), []byte(`[{"id":"zz"}]`), Finders{})
	if want := `bad selection: selection "zz" does not exist on this template`; !errors.Is(err, template.ErrBadSelection) || err.Error() != want {
		t.Errorf("err = %v, want %s", err, want)
	}
}

// An engine that breaks has not refused anything.
func TestTypeErrorIsNotARefusal(t *testing.T) {
	_, _, err := Apply(t.Context(), []byte(`{"stat_block":{}}`), []byte(`{"monster_template":{"changes":[null]}}`), []byte(`null`), Finders{})
	if err == nil || errors.Is(err, ErrRefused) || !strings.Contains(err.Error(), "TypeError") {
		t.Errorf("err = %v, want a TypeError that isn't ErrRefused", err)
	}
}

// A Go stack overflow can't be recovered, so this passes by finishing at all.
func TestDeepNestingDoesNotKillTheProcess(t *testing.T) {
	deep := strings.Repeat("[", 9_900) + strings.Repeat("]", 9_900) // encoding/json refuses 10,000
	_, _, _ = Apply(t.Context(), []byte(`{"stat_block":{"x":`+deep+`}}`), []byte(`{}`), []byte(`null`), Finders{})
}

const (
	swapCreature = `{"stat_block":{"offense":{"offensive_actions":[{"spells":{"spell_list":[
		{"level":1,"spells":[{"name":"fear"}]}]}}]}}}`
	swapTemplate = `{"monster_template":{"changes":[{"change_category":"spells","text":"x","effects":[{"operation":"select",
		"target":"$.offense.offensive_actions[*].spells.spell_list[*].spells",
		"selection":{"type":"select","action":"replace","constraint":"air"}}]}]}}`
	swapSelection = `[{"id":"c0/e0","spell_swaps":[{"from":"fear","replacement_game_id":"gust"}]}]`
)

func gust() map[string]any {
	return map[string]any{"name": "Gust of Wind", "aonid": 152,
		"spell": map[string]any{"rank": 1, "traits": []any{map[string]any{"name": "Air"}}}}
}

func TestSpellResolver(t *testing.T) {
	apply := func(resolve SpellFinder) (string, error) {
		out, _, err := Apply(t.Context(), []byte(swapCreature), []byte(swapTemplate), []byte(swapSelection), Finders{Spell: resolve})
		return string(out), err
	}
	out, err := apply(func(_ context.Context, id string) (map[string]any, error) {
		if id != "gust" {
			t.Errorf("resolver asked for %q", id)
		}
		return gust(), nil
	})
	if err != nil || !strings.Contains(out, `"gust of wind"`) || strings.Contains(out, `"fear"`) {
		t.Errorf("swap: %s, %v", out, err)
	}
	if _, err := apply(func(context.Context, string) (map[string]any, error) { return nil, nil }); !errors.Is(err, template.ErrBadSelection) || strings.Contains(err.Error(), "engine.js") {
		t.Errorf("a missing spell: err = %v, want ErrBadSelection without a stack", err)
	}
	if _, err := apply(nil); err == nil {
		t.Error("a swap without a resolver was accepted")
	}
	boom := errors.New("s3 is down")
	if _, err := apply(func(context.Context, string) (map[string]any, error) { return nil, boom }); err == nil || errors.Is(err, template.ErrBadSelection) || errors.Is(err, ErrRefused) || !errors.Is(err, boom) {
		t.Errorf("err = %v, want the resolver's", err)
	}
}

// The timeout ends a spell lookup the engine is waiting on, and then the engine.
func TestTimeout(t *testing.T) {
	prev := timeout
	timeout = time.Second // loading engine.js counts too: about 2 ms, but over 50 under -race in CI
	t.Cleanup(func() { timeout = prev })
	for name, find := range map[string]SpellFinder{
		"in the lookup": func(ctx context.Context, _ string) (map[string]any, error) {
			select {
			case <-ctx.Done():
				return nil, ctx.Err()
			case <-time.After(10 * time.Second):
				t.Error("the timeout did not reach the lookup")
				return nil, nil
			}
		},
		"in the engine": func(ctx context.Context, _ string) (map[string]any, error) {
			<-ctx.Done()
			time.Sleep(200 * time.Millisecond) // the interrupt is set just after
			return gust(), nil
		},
	} {
		_, _, err := Apply(t.Context(), []byte(swapCreature), []byte(swapTemplate), []byte(swapSelection), Finders{Spell: find})
		if err == nil || errors.Is(err, ErrRefused) || !strings.Contains(err.Error(), context.DeadlineExceeded.Error()) {
			t.Errorf("%s: err = %v, want deadline exceeded", name, err)
		}
		if got := Reason(err); !strings.HasPrefix(got, "timeout: ") || !strings.Contains(got, " engine.js:") {
			t.Errorf("%s: reason = %q, want the timeout and its place", name, got)
		}
	}
}

func TestPanicIsAnError(t *testing.T) {
	var logs bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	t.Cleanup(func() { slog.SetDefault(prev) })
	_, _, err := Apply(t.Context(), []byte(swapCreature), []byte(swapTemplate), []byte(swapSelection),
		Finders{Spell: func(context.Context, string) (map[string]any, error) { panic("boom") }})
	if err == nil || errors.Is(err, ErrRefused) || !strings.Contains(err.Error(), "boom") {
		t.Errorf("err = %v, want the panic", err)
	}
	if !strings.Contains(logs.String(), "jsengine_test.go:") || strings.Contains(logs.String(), "boom") {
		t.Errorf("want the panic's place in the log and not its value: %s", &logs)
	}
}

// Every global is the language's own or engine.js's Engine, so any global added to newRuntime fails. It doesn't see a
// function put on an existing object (Object.readFile), or what Apply adds or passes: a review has to catch those.
func TestScriptHasNoHostAccess(t *testing.T) {
	prog, err := program()
	if err != nil {
		t.Fatal(err)
	}
	names := func(vm *goja.Runtime) map[string]bool {
		v, err := vm.RunString(`Object.getOwnPropertyNames(globalThis)`)
		if err != nil {
			t.Fatal(err)
		}
		set := map[string]bool{}
		for _, n := range v.Export().([]any) {
			set[n.(string)] = true
		}
		return set
	}
	plain, vm := names(goja.New()), newRuntime()
	if _, err := vm.RunProgram(prog); err != nil {
		t.Fatal(err)
	}
	for n := range names(vm) {
		if !plain[n] && n != "Engine" {
			t.Errorf("global %q isn't plain goja's: the script must get no host access", n)
		}
	}
	for _, n := range []string{"require", "process", "fetch", "XMLHttpRequest", "WebSocket", "setTimeout", "Deno", "Bun"} {
		if v, err := vm.RunString("typeof " + n); err != nil || v.String() != "undefined" {
			t.Errorf("typeof %s = %v, %v, want undefined", n, v, err)
		}
	}
}

// Bounded here as well as by maxCallStack, so a missing limit fails instead of eating memory.
func TestRunawayRecursionIsAnError(t *testing.T) {
	_, err := newRuntime().RunString(`let n = 0; (function f() { if (++n > 20000) return; f(); })()`)
	if err == nil {
		t.Error("20,000 nested calls were allowed")
	}
}
