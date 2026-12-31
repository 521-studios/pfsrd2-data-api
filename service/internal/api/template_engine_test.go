package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/wI2L/jsondiff"

	"github.com/521studios/pfsrd2-data-api/internal/jsengine"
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
		"js only":    {Config{JSTemplates: true}, false},
		"js, shadow": {Config{JSTemplates: true, CompareTemplates: true}, true},
	} {
		t.Run(name, func(t *testing.T) {
			logs := captureLogs(t)
			w := httptest.NewRecorder()
			NewRouter(tc.cfg).ServeHTTP(w, httptest.NewRequest("POST", "/api/pfsrd2/templates/apply", bytes.NewReader(body)))
			patches, creature := parseMultipartResponse(t, w)
			if levelOf(creature) != float64(6) || len(patches.AppliedPatches) == 0 {
				t.Errorf("level %v, %d patch groups", levelOf(creature), len(patches.AppliedPatches))
			}
			if got := strings.Contains(logs.String(), "template engine"); got != tc.wantLog {
				t.Errorf("compared = %v, want %v: %s", got, tc.wantLog, logs)
			}
		})
	}
}

// Each engine looks the swapped spell up once, so the count shows which ones ran.
func TestEnginesRun(t *testing.T) {
	var body struct {
		Creature   map[string]any             `json:"creature"`
		Template   template.TemplateJSON      `json:"template"`
		Selections []template.SelectionChoice `json:"selections"`
	}
	if err := json.NewDecoder(swapRequest(t, "gust").Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	for name, tc := range map[string]struct {
		cfg  Config
		want int
	}{
		"go only":       {Config{}, 1},
		"js only":       {Config{JSTemplates: true}, 1},
		"js, comparing": {Config{JSTemplates: true, CompareTemplates: true}, 2},
	} {
		lookups := 0
		gust := func(context.Context, string) (map[string]any, error) {
			lookups++
			return map[string]any{"name": "Gust of Wind", "spell": map[string]any{"rank": 1, "traits": []any{map[string]any{"name": "Air"}}}}, nil
		}
		h := &handler{cfg: tc.cfg}
		if _, err := h.applyTemplate(t.Context(), body.Creature, body.Template, body.Selections, jsengine.Finders{Spell: gust}); err != nil || lookups != tc.want {
			t.Errorf("%s: %d lookups, want %d (%v)", name, lookups, tc.want, err)
		}
	}
}

// With nothing to compare, a warning or a failure is logged with the creature and template it came from.
func TestJSTroubleIsLogged(t *testing.T) {
	logs := captureLogs(t)
	tmpl := decodeTemplate(t, map[string]any{"name": "W", "monster_template": map[string]any{"changes": []any{
		map[string]any{"text": "x", "effects": []any{map[string]any{"operation": "adjustment", "target": "nowhere[[", "value": 1}}}}}})
	h := &handler{cfg: Config{JSTemplates: true}}
	if _, err := h.applyTemplate(t.Context(), minimalCreature(), tmpl, nil, jsengine.Finders{}); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(logs.String(), "template engine failed or warned") {
		t.Errorf("the warning was not logged: %s", logs)
	}
	logs.Reset()
	tmpl.Raw = json.RawMessage(`{"game-id":"0123456789abcdef0123456789abcdef","monster_template":{"changes":[null]}}`)
	if _, err := h.applyTemplate(t.Context(), minimalCreature(), tmpl, nil, jsengine.Finders{}); !errors.Is(err, errOurs) {
		t.Errorf("err = %v, want errOurs", err)
	}
	if !strings.Contains(logs.String(), `"template_id":"0123456789abcdef0123456789abcdef"`) || !strings.Contains(logs.String(), `"js_err":"failed: TypeError at `) {
		t.Errorf("the failure was not logged with its template: %s", logs)
	}
}

// A caller's template with a hole in it is a 400 from both engines, never a 500.
func TestMalformedCallerTemplate(t *testing.T) {
	setupTestDB(t)
	for _, key := range []string{"monster_template", "monster_family"} {
		for changes, want := range map[string]string{
			`[null]`:               "change 0 is null",
			`[{"effects":[null]}]`: "effect 0 is null",
			`[{"effects":[{"operation":"add_item","item":{"name":"x"}}]}]`:                       "effect 0 has no target",
			`[{"effects":[{"operation":"replace","target":"$.defense.ac.value"}]}]`:              "effect 0 has no value",
			`[{"effects":[{"operation":"zap","target":"$.defense.ac.value"}]}]`:                  "zap",
			`[{"effects":[{"operation":"replace","target":"$.defense.ac.value","value":null}]}]`: "",
			`[{"effects":[{"operation":"select","selection":{"options":[]}}]}]`:                  "",
		} {
			for _, js := range []bool{false, true} {
				body, _ := json.Marshal(map[string]any{"creature": minimalCreature(), "template": map[string]any{key: map[string]any{"changes": json.RawMessage(changes)}}})
				w := httptest.NewRecorder()
				NewRouter(Config{JSTemplates: js}).ServeHTTP(w, httptest.NewRequest("POST", "/api/pfsrd2/templates/apply", bytes.NewReader(body)))
				code := http.StatusBadRequest
				if want == "" {
					code = http.StatusOK
				}
				if w.Code != code || !strings.Contains(w.Body.String(), want) {
					t.Errorf("%s %s, js %v: %d %s, want %d with %q", key, changes, js, w.Code, w.Body, code, want)
				}
			}
		}
	}
}

// Only a refusal can be the caller's fault: an engine that breaks is ours.
func TestJSResult(t *testing.T) {
	for name, tc := range map[string]struct {
		raw  string
		err  error
		ours bool
	}{
		"refused":       {err: fmt.Errorf("%w: x", jsengine.ErrRefused)},
		"bad selection": {err: fmt.Errorf("%w: x", template.ErrBadSelection)},
		"timeout":       {err: fmt.Errorf("js engine: %w", context.DeadlineExceeded), ours: true},
		"not JSON":      {raw: "undefined", ours: true},
	} {
		if _, err := jsResult([]byte(tc.raw), tc.err); err == nil || errors.Is(err, errOurs) != tc.ours {
			t.Errorf("%s: err = %v, ours should be %v", name, err, tc.ours)
		}
	}
}

// The engines are made to disagree by giving the JS one a different document.
func TestTemplateEnginesDiffer(t *testing.T) {
	logs := captureLogs(t)
	tmpl := decodeTemplate(t, minimalEliteTemplate())
	tmpl.Raw = json.RawMessage(`{"game-id":"0123456789abcdef0123456789abcdef","monster_template":{"changes":[]}}`)

	h := &handler{cfg: Config{CompareTemplates: true}}
	res, err := h.applyTemplate(t.Context(), minimalCreature(), tmpl, nil, jsengine.Finders{})
	if err != nil || levelOf(res.Creature) != float64(6) {
		t.Fatalf("Go's result must be served: %v, %v", res, err)
	}
	for _, want := range []string{"template engines differ", `"template_id":"0123456789abcdef0123456789abcdef"`,
		`{"op":"replace","path":"/creature/stat_block/creature_type/level"}`} {
		if !strings.Contains(logs.String(), want) {
			t.Errorf("log lacks %s: %s", want, logs)
		}
	}

	h.cfg.JSTemplates = true
	res, err = h.applyTemplate(t.Context(), minimalCreature(), tmpl, nil, jsengine.Finders{})
	if err != nil || levelOf(res.Creature) != float64(5) || len(res.PatchDoc.AppliedPatches) != 0 {
		t.Fatalf("the JS creature and its own patches must be served: %+v, %v", res, err)
	}
}

// A difference only in the patch document is logged too.
func TestPatchDocumentIsCompared(t *testing.T) {
	logs := captureLogs(t)
	raw, _ := json.Marshal(minimalEliteTemplate())
	tmpl := decodeTemplate(t, minimalEliteTemplate())
	tmpl.Raw = bytes.Replace(raw, []byte(`"change_category":"`), []byte(`"change_category":"js_`), 1)
	if bytes.Equal(raw, tmpl.Raw) {
		t.Fatal("the template has no change_category to alter")
	}
	h := &handler{cfg: Config{CompareTemplates: true}}
	if _, err := h.applyTemplate(t.Context(), minimalCreature(), tmpl, nil, jsengine.Finders{}); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(logs.String(), `"path":"/patch_doc/applied_patches/0/change_category"`) || strings.Contains(logs.String(), `"path":"/creature`) {
		t.Errorf("want only a patch document difference: %s", logs)
	}
}

func TestJSEngineFailure(t *testing.T) {
	logs := captureLogs(t)
	tmpl := decodeTemplate(t, minimalEliteTemplate())
	tmpl.Raw = json.RawMessage(`not json`)

	h := &handler{cfg: Config{CompareTemplates: true}}
	if res, err := h.applyTemplate(t.Context(), minimalCreature(), tmpl, nil, jsengine.Finders{}); err != nil || levelOf(res.Creature) != float64(6) {
		t.Errorf("a failing shadow must not change the answer: %v, %v", res, err)
	}
	if !strings.Contains(logs.String(), "template engines differ") || !strings.Contains(logs.String(), `"js_err":"failed: SyntaxError at `) {
		t.Errorf("the failure was not logged: %s", logs)
	}
	h.cfg.JSTemplates = true
	if _, err := h.applyTemplate(t.Context(), minimalCreature(), tmpl, nil, jsengine.Finders{}); !errors.Is(err, errOurs) {
		t.Errorf("err = %v, want errOurs: only the serving JS engine failed", err)
	}
}

// A template that can't be applied is the caller's mistake only when the caller sent it.
func TestBadTemplateStatus(t *testing.T) {
	setupTestDB(t)
	insertEntry(t, "gust", "spells", "Gust of Wind", "json/spells/1.3/b/gust.json", "remastered", `{}`)
	insertEntry(t, "corrupt", "spells", "Corrupt", "json/spells/1.3/b/corrupt.json", "remastered", `{}`)
	const bad = `{"name":"Bad","monster_template":{"changes":[{"text":"x","effects":[{"operation":"add_strike","target":"$.offense.offensive_actions","item":{"weapon":"maw","copy":"best"}}]}]}}`
	const creature = `{"creature":{"name":"x","stat_block":{"offense":{"offensive_actions":[]}}},`
	// Gust's file isn't there.
	stored := &mockS3{objects: map[string][]byte{
		"json/monster_templates/1.0/monster_core/elite.json": []byte(bad),
		"json/spells/1.3/b/corrupt.json":                     []byte(`not json`),
	}}
	swap := func(spell string) string {
		b, err := io.ReadAll(swapRequest(t, spell).Body)
		if err != nil {
			t.Fatal(err)
		}
		return string(b)
	}
	for _, js := range []bool{false, true} {
		r := NewRouter(Config{JSTemplates: js, S3Client: stored})
		for _, tc := range []struct {
			name, body, text string
			code             int
		}{
			{"the caller's template", creature + `"template":` + bad + `}`, "item.copy is not highest or agile", http.StatusBadRequest},
			{"our template", creature + `"template_game_id":"MonsterTemplates:22"}`, `"internal error"`, http.StatusInternalServerError},
			{"the caller's template, but we can't read the spell", swap("gust"), `"internal error"`, http.StatusInternalServerError},
			{"the caller's template, but the spell's file is corrupt", swap("corrupt"), `"internal error"`, http.StatusInternalServerError},
		} {
			logs := captureLogs(t)
			w := httptest.NewRecorder()
			r.ServeHTTP(w, httptest.NewRequest("POST", "/api/pfsrd2/templates/apply", strings.NewReader(tc.body)))
			if w.Code != tc.code || !strings.Contains(w.Body.String(), tc.text) {
				t.Errorf("%s, js %v: %d %s, want %d with %s", tc.name, js, w.Code, w.Body, tc.code, tc.text)
			}
			if got := strings.Contains(logs.String(), "template apply refused"); got != (tc.code == http.StatusBadRequest) {
				t.Errorf("%s, js %v: logged as refused: %v", tc.name, js, got)
			}
		}
	}
}

func TestCut(t *testing.T) {
	if got := cut(strings.Repeat("é", 600)); len([]rune(got)) != 501 {
		t.Errorf("cut kept %d runes", len([]rune(got)))
	}
}

// No log quotes what a person typed (wyng6), whatever goes wrong and whichever engines run. "zyx" stands for typed text.
func TestLogsNeverQuoteTheCreature(t *testing.T) {
	setupTestDB(t)
	const creature = `{"name":"zyx","game-id":"zyx","stat_block":{"zyx":1,"creature_type":{"level":"zyx"},"offense":{"offensive_actions":[
		{"name":"zyx","attack":{"name":"zyx","weapon":"zyx","traits":[{"name":"Reach","value":"zyx"}]}},
		{"spells":{"spell_list":[{"level":1,"spells":[{"name":"zyx fear"}]}]}}]}}}`
	effect := func(e string) string {
		return `{"name":"zyx","game-id":"zyx","monster_template":{"changes":[{"change_category":"zyx","text":"zyx","effects":[` + e + `]}],
			"abilities":[{"name":"zyx","ability_category":"zyx"}]}}`
	}
	const swap = `{"operation":"select","target":"$.offense.offensive_actions[*].spells.spell_list[*].spells","selection":{"type":"select","action":"replace","constraint":"air"}}`
	const strikes = `"target":"$.offense.offensive_actions[*].attack"`
	for name, tc := range map[string]struct {
		effect, selections string
		code               int
		reason             string // in the log
		quoted             bool   // the caller still reads what was wrong
	}{
		"a refused change":       {`{"operation":"zyx","target":"$.offense"}`, `[]`, 400, "template apply refused", true},
		"a bad value":            {`{"operation":"adjustment","target":"$.offense","value":"zyx"}`, `[]`, 400, "template apply refused", true},
		"an unknown selection":   {swap, `[{"id":"zyx"}]`, 400, `"reason":"bad selection`, true},
		"a spell nobody has":     {swap, `[{"id":"c0/e0","spell_swaps":[{"from":"zyx","replacement_game_id":"zyx"}]}]`, 400, `"reason":"bad selection`, true},
		"a warning":              {`{"operation":"adjustment","target":"$.zyx.zyx","value":1}`, `[]`, 200, "", false},
		"a reach with no feet":   {`{"operation":"increase_reach",` + strikes + `,"value":5,"item":{"name":"Reach","value":"zyx"}}`, `[]`, 200, "", false},
		"a strike already there": {`{"operation":"add_strike","target":"$.offense.offensive_actions","item":{"weapon":"zyx claw"}}`, `[]`, 200, "", false},
	} {
		for _, cfg := range []Config{{}, {JSTemplates: true}, {CompareTemplates: true}, {JSTemplates: true, CompareTemplates: true}} {
			logs := captureLogs(t)
			w := httptest.NewRecorder()
			NewRouter(cfg).ServeHTTP(w, httptest.NewRequest("POST", "/api/pfsrd2/templates/apply",
				strings.NewReader(`{"creature":`+creature+`,"template":`+effect(tc.effect)+`,"selections":`+tc.selections+`}`)))
			at := fmt.Sprintf("%s, js %v, compare %v", name, cfg.JSTemplates, cfg.CompareTemplates)
			if w.Code != tc.code || tc.quoted && !strings.Contains(w.Body.String(), "zyx") {
				t.Errorf("%s: answered %d %s", at, w.Code, w.Body)
			}
			if strings.Contains(logs.String(), "zyx") || !strings.Contains(logs.String(), tc.reason) {
				t.Errorf("%s: log quotes the creature or lacks %q: %s", at, tc.reason, logs)
			}
			if testing.Verbose() {
				t.Logf("%s: %s", at, logs)
			}
		}
	}
}

// Nor does the request log quote the query: what a person searched for, or the choices made for a rune.
func TestRequestLogHasNoQuery(t *testing.T) {
	setupTestDB(t)
	logs := captureLogs(t)
	do(newTestRouter(), "GET", "/api/pfsrd2/search?q=zyx&choices=zyx", "")
	if s := logs.String(); strings.Contains(s, "zyx") || !strings.Contains(s, `"path":"/api/pfsrd2/search"`) {
		t.Errorf("want the path without its query: %s", s)
	}
}

// The same for a failure that is ours, and for engines that fail in different ways.
func TestFailureLogsNeverQuoteTheError(t *testing.T) {
	logs := captureLogs(t)
	w := httptest.NewRecorder()
	applyError(w, httptest.NewRequest("POST", "/", nil), fmt.Errorf("%w: zyx", errOurs), true)
	logComparison(t.Context(), nil, fmt.Errorf("%w: zyx", template.ErrBadSelection), nil, errors.New("zyx"), nil)
	if w.Code != http.StatusInternalServerError || strings.Contains(w.Body.String()+logs.String(), "zyx") {
		t.Errorf("answered %d %s, logged %s", w.Code, w.Body, logs)
	}
	for _, want := range []string{`"template apply failed","reason":"failed"`, `"go_err":"bad selection","js_err":"failed"`} {
		if !strings.Contains(logs.String(), want) {
			t.Errorf("log lacks %s: %s", want, logs)
		}
	}
}

// Ids and places in the code stay, so a line still leads to its cause.
func TestDescribeSelections(t *testing.T) {
	got, _ := json.Marshal(describeSelections([]template.SelectionChoice{
		{ID: "c1/e0", OptionIndices: []int{2}, Skill: "zyx"}, {ID: "zyx", Record: &template.RecordRef{Name: "zyx"}}}))
	if want := `[{"id":"c1/e0","options":[2],"skill":true},{"id":"","record":true}]`; string(got) != want {
		t.Errorf("got %s, want %s", got, want)
	}
	for id, want := range map[any]string{"0123456789abcdef0123456789abcdef": "0123456789abcdef0123456789abcdef",
		"01234567-89ab-cdef-0123-456789abcdef": "01234567-89ab-cdef-0123-456789abcdef", "zyx": "", nil: ""} {
		if got := publishedID(id); got != want {
			t.Errorf("publishedID(%v) = %q, want %q", id, got, want)
		}
	}
}

// The two GET routes compare too, and /resolved does it once per template.
func TestGetRoutesCompare(t *testing.T) {
	setupTestDB(t)
	creature, _ := json.Marshal(minimalCreature())
	tmpl, _ := json.Marshal(minimalEliteTemplate())
	r := NewRouter(Config{CompareTemplates: true, S3Client: &mockS3{objects: map[string][]byte{
		"json/monsters/1.3/bestiary/adult_red_dragon.json":   creature,
		"json/monster_templates/1.0/monster_core/elite.json": tmpl,
	}}})
	for url, want := range map[string]int{
		"/api/pfsrd2/templates/Monsters:100/apply/MonsterTemplates:22":                                          1,
		"/api/pfsrd2/creatures/Monsters:100/resolved?template=MonsterTemplates:22&template=MonsterTemplates:22": 2,
	} {
		logs := captureLogs(t)
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest("GET", url, nil))
		if got := strings.Count(logs.String(), "template engines match"); w.Code != http.StatusOK || got != want {
			t.Errorf("%s: code %d, %d comparisons, want %d", url, w.Code, got, want)
		}
	}
}

func swapRequest(t *testing.T, replacement string) *http.Request {
	t.Helper()
	body := fmt.Sprintf(`{
		"creature": {"name":"Sylph","stat_block":{"offense":{"offensive_actions":[{"spells":{"spell_list":[
			{"level":1,"spells":[{"name":"fear"}]}]}}]}}},
		"template": {"name":"Air","monster_template":{"changes":[{"change_category":"spells","text":"x","effects":[
			{"operation":"select","target":"$.offense.offensive_actions[*].spells.spell_list[*].spells",
			 "selection":{"type":"select","action":"replace","constraint":"air"}}]}]}},
		"selections": [{"id":"c0/e0","spell_swaps":[{"from":"fear","replacement_game_id":%q}]}]}`, replacement)
	return httptest.NewRequest("POST", "/api/pfsrd2/templates/apply", strings.NewReader(body))
}

// Selections and the spell lookup reach the JS engine, and a bad selection is a 400 from it.
func TestJSServesSelections(t *testing.T) {
	setupTestDB(t)
	insertEntry(t, "gust", "spells", "Gust of Wind", "json/spells/1.3/b/gust.json", "remastered", `{}`)
	r := NewRouter(Config{JSTemplates: true, CompareTemplates: true, S3Client: &mockS3{objects: map[string][]byte{
		"json/spells/1.3/b/gust.json": []byte(`{"name":"Gust of Wind","aonid":152,"spell":{"rank":1,"traits":[{"name":"Air"}]}}`),
	}}})
	logs := captureLogs(t)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, swapRequest(t, "gust"))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"name":"gust of wind"`) ||
		!strings.Contains(logs.String(), "template engines match") {
		t.Errorf("code %d: %s\n%s", w.Code, w.Body, logs)
	}

	w = httptest.NewRecorder()
	r.ServeHTTP(w, swapRequest(t, "no-such-spell"))
	if w.Code != http.StatusBadRequest || strings.Contains(logs.String(), "template engines differ") {
		t.Errorf("a bad selection: code %d, want 400 from both engines: %s\n%s", w.Code, w.Body, logs)
	}
}

// The engines differ when only one of them blames the caller, and the one that serves decides.
func TestBadSelectionFromOneEngine(t *testing.T) {
	bad := []template.SelectionChoice{{ID: "c9/e9"}}
	logs := captureLogs(t)
	tmpl := decodeTemplate(t, minimalEliteTemplate())
	tmpl.Raw = json.RawMessage(`not json`)
	h := &handler{cfg: Config{JSTemplates: true, CompareTemplates: true}}
	if _, err := h.applyTemplate(t.Context(), minimalCreature(), tmpl, bad, jsengine.Finders{}); !errors.Is(err, errOurs) || errors.Is(err, template.ErrBadSelection) {
		t.Errorf("err = %v, want the JS engine's failure", err)
	}
	if !strings.Contains(logs.String(), "template engines differ") {
		t.Errorf("a bad selection matched an engine failure: %s", logs)
	}

	var body struct {
		Creature   map[string]any             `json:"creature"`
		Template   template.TemplateJSON      `json:"template"`
		Selections []template.SelectionChoice `json:"selections"`
	}
	if err := json.NewDecoder(swapRequest(t, "gust").Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	body.Template.Raw = json.RawMessage(`{"monster_template":{"changes":[]}}`)
	gust := func(context.Context, string) (map[string]any, error) {
		return map[string]any{"name": "Gust of Wind", "spell": map[string]any{"rank": 1, "traits": []any{map[string]any{"name": "Air"}}}}, nil
	}
	if _, err := h.applyTemplate(t.Context(), body.Creature, body.Template, body.Selections, jsengine.Finders{Spell: gust}); !errors.Is(err, template.ErrBadSelection) {
		t.Errorf("err = %v, want the JS engine's ErrBadSelection", err)
	}
}

func TestDescribeDiffIsCapped(t *testing.T) {
	if got := len(describeDiff(make(jsondiff.Patch, 30))); got != 25 {
		t.Errorf("logged %d differences, want 25", got)
	}
}
