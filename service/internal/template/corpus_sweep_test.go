package template

import (
	"bytes"
	"encoding/json"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// TestCorpusSweep applies every monster template and family in pfsrd2-data to
// a few sample creatures and reports what the engine could not do cleanly.
// Opt-in (slow, needs the data checkout): run after a pfsrd2-data change with
//
//	SWEEP=1 go test ./internal/template -run TestCorpusSweep -v
//
// SWEEP_ROOT points at another pfsrd2-data checkout (default: the sibling repo).
// Apply errors and panics fail the test; the rest is logged as WARN lines:
// slog warnings, files with effects that produce no patches, and traits changes whose text
// says add/gain while every effect is remove_item.
func TestCorpusSweep(t *testing.T) {
	if os.Getenv("SWEEP") == "" {
		t.Skip("opt-in: set SWEEP=1")
	}
	root := os.Getenv("SWEEP_ROOT")
	if root == "" {
		root = fixtureDir()
	}
	if _, err := os.Stat(filepath.Join(root, "monster_templates")); err != nil {
		t.Skipf("pfsrd2-data not available: %v", err)
	}

	var creatures []map[string]any
	for _, name := range []string{"goblin_warrior", "adult_red_dragon", "skeleton_guard", "lich", "grizzly_bear"} {
		creatures = append(creatures, readJSONMap(t, filepath.Join(root, "monsters", "bestiary", name+".json")))
	}

	var files []string
	for _, dir := range []string{"monster_templates", "monster_families"} {
		m, _ := filepath.Glob(filepath.Join(root, dir, "*", "*.json"))
		files = append(files, m...)
	}
	if len(files) == 0 {
		t.Fatalf("no template/family files under %s", root)
	}

	var logBuf bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logBuf, &slog.HandlerOptions{
		Level: slog.LevelWarn,
		ReplaceAttr: func(groups []string, a slog.Attr) slog.Attr {
			if a.Key == slog.TimeKey || a.Key == slog.LevelKey {
				return slog.Attr{}
			}
			return a
		},
	})))
	defer slog.SetDefault(prev)

	warns := 0
	warn := func(format string, args ...any) { warns++; t.Logf("WARN "+format, args...) }
	for _, path := range files {
		rel, _ := filepath.Rel(root, path)
		var tmpl TemplateJSON
		data, err := os.ReadFile(path)
		if err == nil {
			err = json.Unmarshal(data, &tmpl)
		}
		if err != nil {
			t.Errorf("PARSE %s: %v", rel, err)
			continue
		}
		for _, c := range invertedTraitChanges(tmpl) {
			warn("%s: traits change says add/gain but only removes: %q", rel, c)
		}
		patched := false
		seen := map[string]bool{} // report each engine warning once per file
		for _, cr := range creatures {
			name, _ := cr["name"].(string)
			logBuf.Reset()
			res, err := applySafely(cr, tmpl)
			if err != nil {
				t.Errorf("ERROR %s on %s: %v", rel, name, err)
				continue
			}
			for _, g := range res.PatchDoc.AppliedPatches {
				patched = patched || len(g.Operations) > 0
			}
			for _, line := range strings.Split(strings.TrimSpace(logBuf.String()), "\n") {
				if line != "" && !seen[line] {
					seen[line] = true
					warn("%s (first on %s): %s", rel, name, line)
				}
			}
		}
		if !patched && hasEffects(tmpl) {
			warn("%s: has effects but no patches on any sample creature", rel)
		}
	}
	t.Logf("swept %d files x %d creatures: %d WARN", len(files), len(creatures), warns)
}

// applySafely applies tmpl to a deep copy of creature, turning a panic into an error.
func applySafely(creature map[string]any, tmpl TemplateJSON) (res *ApplyResult, err error) {
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("PANIC: %v", r)
		}
	}()
	return Apply(deepCopy(creature).(map[string]any), tmpl)
}

func hasEffects(tmpl TemplateJSON) bool {
	for _, c := range tmpl.Rules().Changes {
		if len(c.Effects) > 0 {
			return true
		}
	}
	return false
}

var addGain = regexp.MustCompile(`(?i)\b(add|adds|gain|gains)\b`)

// invertedTraitChanges returns the text of traits changes that say add/gain
// while every effect is remove_item (found sporeborn and the cryptids, 2026-11-11).
func invertedTraitChanges(tmpl TemplateJSON) []string {
	var out []string
	for _, c := range tmpl.Rules().Changes {
		if c.ChangeCategory != "traits" || len(c.Effects) == 0 || !addGain.MatchString(c.Text) {
			continue
		}
		allRemove := true
		for _, e := range c.Effects {
			allRemove = allRemove && e.Operation == "remove_item"
		}
		if allRemove {
			out = append(out, c.Text)
		}
	}
	return out
}

func readJSONMap(t *testing.T, path string) map[string]any {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Skipf("fixture not available: %v", err)
	}
	var m map[string]any
	if err := json.Unmarshal(data, &m); err != nil {
		t.Fatalf("parse %s: %v", path, err)
	}
	return m
}
