package api

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/521studios/pfsrd2-data-api/internal/template"
)

func captureLogs(t *testing.T) *bytes.Buffer {
	t.Helper()
	var buf bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(&buf, nil)))
	t.Cleanup(func() { slog.SetDefault(prev) })
	return &buf
}

func decodeTemplate(t *testing.T, v any) template.TemplateJSON {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	var tmpl template.TemplateJSON
	if err := json.Unmarshal(b, &tmpl); err != nil {
		t.Fatal(err)
	}
	return tmpl
}

func levelOf(creature map[string]any) any {
	return creature["stat_block"].(map[string]any)["creature_type"].(map[string]any)["level"]
}

func TestParseTemplateEngine(t *testing.T) {
	for v, want := range map[string]bool{"": false, "go": false, "js": true} {
		if js, err := ParseTemplateEngine(v); err != nil || js != want {
			t.Errorf("%q = %v, %v", v, js, err)
		}
	}
	if _, err := ParseTemplateEngine("JS "); err == nil {
		t.Error("a bad value was accepted")
	}
}

// Which engines run, through the HTTP route, for each configuration.
func TestTemplateEngineConfig(t *testing.T) {
	setupTestDB(t)
	body, _ := json.Marshal(map[string]any{"creature": minimalCreature(), "template": minimalEliteTemplate()})
	for name, tc := range map[string]struct {
		cfg     Config
		wantLog bool
	}{
		"go only":    {Config{}, false},
		"go, shadow": {Config{CompareTemplates: true}, true},
		"js":         {Config{JSTemplates: true}, true},
	} {
		t.Run(name, func(t *testing.T) {
			logs := captureLogs(t)
			w := httptest.NewRecorder()
			NewRouter(tc.cfg).ServeHTTP(w, httptest.NewRequest("POST", "/api/pfsrd2/templates/apply", bytes.NewReader(body)))
			patches, creature := parseMultipartResponse(t, w)
			if levelOf(creature) != float64(6) || len(patches.AppliedPatches) == 0 {
				t.Errorf("level %v, %d patch groups", levelOf(creature), len(patches.AppliedPatches))
			}
			if got := strings.Contains(logs.String(), "template engines match"); got != tc.wantLog {
				t.Errorf("compared = %v, want %v: %s", got, tc.wantLog, logs)
			}
		})
	}
}

// The engines are made to disagree by giving the JS one a different document.
func TestTemplateEnginesDiffer(t *testing.T) {
	logs := captureLogs(t)
	tmpl := decodeTemplate(t, minimalEliteTemplate())
	tmpl.Raw = json.RawMessage(`{"game-id":"tid","monster_template":{"changes":[]}}`)

	h := &handler{cfg: Config{CompareTemplates: true}}
	res, err := h.applyTemplate(t.Context(), minimalCreature(), tmpl, nil, nil)
	if err != nil || levelOf(res.Creature) != float64(6) {
		t.Fatalf("Go's result must be served: %v, %v", res, err)
	}
	for _, want := range []string{"template engines differ", `"template_id":"tid"`,
		`{"op":"replace","path":"/stat_block/creature_type/level","go":"6","js":"5"}`} {
		if !strings.Contains(logs.String(), want) {
			t.Errorf("log lacks %s: %s", want, logs)
		}
	}
	goGroups := len(res.PatchDoc.AppliedPatches)

	h.cfg.JSTemplates = true
	res, err = h.applyTemplate(t.Context(), minimalCreature(), tmpl, nil, nil)
	if err != nil || levelOf(res.Creature) != float64(5) {
		t.Fatalf("the JS result must be served: %v, %v", res, err)
	}
	groups := res.PatchDoc.AppliedPatches
	if len(groups) != goGroups+1 || groups[goGroups].ChangeCategory != "engine_difference" {
		t.Errorf("the patches must explain the difference: %+v", groups)
	}
}

func TestJSEngineFailure(t *testing.T) {
	logs := captureLogs(t)
	tmpl := decodeTemplate(t, minimalEliteTemplate())
	tmpl.Raw = json.RawMessage(`not json`)

	h := &handler{cfg: Config{CompareTemplates: true}}
	if res, err := h.applyTemplate(t.Context(), minimalCreature(), tmpl, nil, nil); err != nil || levelOf(res.Creature) != float64(6) {
		t.Errorf("a failing shadow must not change the answer: %v, %v", res, err)
	}
	if !strings.Contains(logs.String(), "template engines differ") || !strings.Contains(logs.String(), `"js_err":"js engine: `) {
		t.Errorf("the failure was not logged: %s", logs)
	}
	h.cfg.JSTemplates = true
	if _, err := h.applyTemplate(t.Context(), minimalCreature(), tmpl, nil, nil); err == nil {
		t.Error("a JS failure must be an error when JS serves")
	}
}

func TestClip(t *testing.T) {
	if got := clip(strings.Repeat("é", 600)); len([]rune(got)) != 501 {
		t.Errorf("clip kept %d runes", len([]rune(got)))
	}
}
