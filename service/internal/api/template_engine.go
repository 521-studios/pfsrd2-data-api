package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"regexp"
	"slices"
	"time"

	"github.com/wI2L/jsondiff"

	"github.com/521studios/pfsrd2-data-api/internal/jsengine"
	"github.com/521studios/pfsrd2-data-api/internal/template"
)

// ParseTemplateEngine reads TEMPLATE_ENGINE: "js" is true, "go" or unset is false.
func ParseTemplateEngine(v string) (js bool, err error) {
	switch v {
	case "", "go":
		return false, nil
	case "js":
		return true, nil
	}
	return false, fmt.Errorf("TEMPLATE_ENGINE must be go or js, got %q", v)
}

// errOurs marks a failed apply that isn't the caller's doing, even when the template is the caller's: a spell that
// can't be read, or a JS engine that breaks instead of refusing.
var errOurs = errors.New("server-side failure")

// applyTemplate applies a monster template with the configured engine: JSTemplates picks which one answers. With
// CompareTemplates the other one runs too and any difference is logged; it never changes the answer.
// A selection that names a record runs only in JS, whatever the config.
func (h *handler) applyTemplate(ctx context.Context, creature map[string]any, tmpl template.TemplateJSON, selections []template.SelectionChoice, find jsengine.Finders) (*template.ApplyResult, error) {
	// The Go engine doesn't know choose_deity, so it would leave the deity out without a word.
	named := slices.ContainsFunc(selections, func(c template.SelectionChoice) bool { return c.Record != nil })
	if !h.cfg.CompareTemplates && !h.cfg.JSTemplates && !named {
		return runGoEngine(ctx, creature, tmpl, selections, find)
	}
	if !h.cfg.CompareTemplates || named {
		raw, run, err := runJSEngine(ctx, creature, tmpl, selections, find)
		if run.warned || err != nil {
			slog.WarnContext(ctx, "template engine failed or warned", append(run.log, "js_err", jsengine.Reason(err))...)
		}
		return jsResult(raw, err)
	}

	start := time.Now()
	goRes, goErr := runGoEngine(ctx, creature, tmpl, selections, find)
	goTime := time.Since(start)
	raw, run, jsErr := runJSEngine(ctx, creature, tmpl, selections, find)
	logComparison(ctx, goRes, goErr, raw, jsErr, append(run.log, "go_ms", goTime.Milliseconds()))
	if h.cfg.JSTemplates {
		return jsResult(raw, jsErr)
	}
	return goRes, goErr
}

func runGoEngine(ctx context.Context, creature map[string]any, tmpl template.TemplateJSON, selections []template.SelectionChoice, find jsengine.Finders) (*template.ApplyResult, error) {
	var resolver template.SpellResolver
	if find.Spell != nil {
		resolver = func(gameID string) (map[string]any, error) { return find.Spell(ctx, gameID) }
	}
	return template.ApplyWithSelectionsResolver(creature, tmpl, selections, resolver)
}

// jsResult is the JS engine's answer as Go's type. Only a bad selection or a refusal can be the caller's fault.
func jsResult(raw []byte, err error) (*template.ApplyResult, error) {
	if errors.Is(err, template.ErrBadSelection) || errors.Is(err, jsengine.ErrRefused) {
		return nil, err
	}
	if err != nil {
		return nil, fmt.Errorf("%w: %w", errOurs, err)
	}
	var res template.ApplyResult
	if err := json.Unmarshal(raw, &res); err != nil {
		return nil, fmt.Errorf("%w: js engine result: %w", errOurs, err)
	}
	return &res, nil
}

// diffResult compares the creature and the patch document.
func diffResult(goRes *template.ApplyResult, jsRes []byte) (jsondiff.Patch, error) {
	goJSON, err := json.Marshal(goRes)
	if err != nil {
		return nil, err
	}
	return jsondiff.CompareJSON(goJSON, jsRes)
}

func logComparison(ctx context.Context, goRes *template.ApplyResult, goErr error, jsRaw []byte, jsErr error, attrs []any) {
	var diff jsondiff.Patch
	if goErr == nil && jsErr == nil {
		// A JS result that can't be compared is a failed one.
		diff, jsErr = diffResult(goRes, jsRaw)
	}
	sameErr := (goErr == nil) == (jsErr == nil) &&
		errors.Is(goErr, template.ErrBadSelection) == errors.Is(jsErr, template.ErrBadSelection)
	if sameErr && len(diff) == 0 {
		slog.InfoContext(ctx, "template engines match", attrs...)
		return
	}
	slog.WarnContext(ctx, "template engines differ", append(attrs,
		"go_err", jsengine.Reason(goErr), "js_err", jsengine.Reason(jsErr),
		"diff_count", len(diff), "diff", describeDiff(diff))...)
}

// jsRun is what a JS run leaves for the log. A caller's creature, template or answers can hold text a person typed, and
// no log may quote it (wyng6): only published ids, numbers and places in the code go in.
type jsRun struct {
	log    []any
	warned bool
}

func runJSEngine(ctx context.Context, creature map[string]any, tmpl template.TemplateJSON, selections []template.SelectionChoice, find jsengine.Finders) ([]byte, jsRun, error) {
	start := time.Now()
	raw, warnings, err := callJSEngine(ctx, creature, tmpl, selections, find)
	return raw, jsRun{warned: len(warnings) > 0, log: []any{
		"engine_commit", jsengine.Commit,
		"creature_id", publishedID(creature["game-id"]), "template_id", publishedID(templateID(tmpl)),
		"js_ms", time.Since(start).Milliseconds(),
		"js_warnings", firstOf(warnings), "selections", firstOf(describeSelections(selections)),
	}}, err
}

func callJSEngine(ctx context.Context, creature map[string]any, tmpl template.TemplateJSON, selections []template.SelectionChoice, find jsengine.Finders) ([]byte, []string, error) {
	creatureJSON, err := json.Marshal(creature)
	if err != nil {
		return nil, nil, err
	}
	selectionsJSON, err := json.Marshal(selections)
	if err != nil {
		return nil, nil, err
	}
	return jsengine.Apply(ctx, creatureJSON, tmpl.Raw, selectionsJSON, find)
}

var idShape = regexp.MustCompile(`^([0-9a-f]{32}|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})$`)

// publishedID is v if it has the shape of a game_id or an entry_id, else "": a caller can put any text in the field.
func publishedID(v any) string {
	if id, _ := v.(string); idShape.MatchString(id) {
		return id
	}
	return ""
}

var selectionID = regexp.MustCompile(`^c\d+(/e\d+)*$`)

// answer is a selection without what a person can type: the skill, and the spells' and the deity's names.
type answer struct {
	ID         string `json:"id"` // "" when it isn't one of ours
	Options    []int  `json:"options,omitempty"`
	SpellSwaps int    `json:"spell_swaps,omitempty"`
	Skill      bool   `json:"skill,omitempty"`
	Record     bool   `json:"record,omitempty"`
}

func describeSelections(selections []template.SelectionChoice) []answer {
	out := make([]answer, len(selections))
	for i, c := range selections {
		out[i] = answer{selectionID.FindString(c.ID), firstOf(c.OptionIndices), len(c.SpellSwaps), c.Skill != "", c.Record != nil}
	}
	return out
}

// engineDiff is one logged difference, without the values: they are the creature's.
type engineDiff struct {
	Op   string `json:"op"` // what takes Go's creature to the JS one
	Path string `json:"path"`
}

// describeDiff keeps the log line well under CloudWatch's 256 KB event limit;
// diff_count has the full number.
func describeDiff(diff jsondiff.Patch) []engineDiff {
	out := []engineDiff{}
	for _, op := range firstOf(diff) {
		out = append(out, engineDiff{op.Type, cut(op.Path)})
	}
	return out
}

// firstOf keeps a logged list short.
func firstOf[S ~[]E, E any](s S) S { return s[:min(len(s), 25)] }

func cut(s string) string {
	if r := []rune(s); len(r) > 500 {
		return string(r[:500]) + "…"
	}
	return s
}

func templateID(tmpl template.TemplateJSON) string {
	var doc struct {
		GameID string `json:"game-id"`
	}
	_ = json.Unmarshal(tmpl.Raw, &doc) // it decoded once already; no id is fine
	return doc.GameID
}
