package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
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
func (h *handler) applyTemplate(ctx context.Context, creature map[string]any, tmpl template.TemplateJSON, selections []template.SelectionChoice, findSpell jsengine.SpellFinder) (*template.ApplyResult, error) {
	var goRes *template.ApplyResult
	var goErr error
	var goTime time.Duration
	if !h.cfg.JSTemplates || h.cfg.CompareTemplates {
		var resolver template.SpellResolver
		if findSpell != nil {
			resolver = func(gameID string) (map[string]any, error) { return findSpell(ctx, gameID) }
		}
		start := time.Now()
		goRes, goErr = template.ApplyWithSelectionsResolver(creature, tmpl, selections, resolver)
		goTime = time.Since(start)
		if !h.cfg.CompareTemplates {
			return goRes, goErr
		}
	}

	start := time.Now()
	jsRaw, warnings, jsErr := runJSEngine(ctx, creature, tmpl, selections, findSpell)
	jsTime := time.Since(start)
	attrs := []any{
		"engine_commit", jsengine.Commit,
		"creature", creature["name"], "creature_id", creature["game-id"],
		"template", tmpl.Name, "template_id", templateID(tmpl),
		"js_ms", jsTime.Milliseconds(),
		"js_warnings", clip(warnings), "selections", clip(selections),
	}

	if h.cfg.CompareTemplates {
		var diff jsondiff.Patch
		cmpErr := jsErr
		if goErr == nil && jsErr == nil {
			// A JS result that can't be compared is a failed one.
			diff, cmpErr = diffResult(goRes, jsRaw)
		}
		logComparison(ctx, goErr, cmpErr, diff, append(attrs, "go_ms", goTime.Milliseconds()))
	} else if len(warnings) > 0 || jsErr != nil {
		slog.WarnContext(ctx, "template engine failed or warned", append(attrs, "js_err", errText(jsErr))...)
	}

	if !h.cfg.JSTemplates {
		return goRes, goErr
	}
	return jsResult(jsRaw, jsErr)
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

func logComparison(ctx context.Context, goErr, jsErr error, diff jsondiff.Patch, attrs []any) {
	sameErr := (goErr == nil) == (jsErr == nil) &&
		errors.Is(goErr, template.ErrBadSelection) == errors.Is(jsErr, template.ErrBadSelection)
	if sameErr && len(diff) == 0 {
		slog.InfoContext(ctx, "template engines match", attrs...)
		return
	}
	slog.WarnContext(ctx, "template engines differ", append(attrs,
		"go_err", errText(goErr), "js_err", errText(jsErr),
		"diff_count", len(diff), "diff", describeDiff(diff))...)
}

func runJSEngine(ctx context.Context, creature map[string]any, tmpl template.TemplateJSON, selections []template.SelectionChoice, findSpell jsengine.SpellFinder) ([]byte, []string, error) {
	creatureJSON, err := json.Marshal(creature)
	if err != nil {
		return nil, nil, err
	}
	selectionsJSON, err := json.Marshal(selections)
	if err != nil {
		return nil, nil, err
	}
	return jsengine.Apply(ctx, creatureJSON, tmpl.Raw, selectionsJSON, findSpell)
}

// engineDiff is one logged difference: the values at Path from each engine.
type engineDiff struct {
	Op   string `json:"op"` // what takes Go's creature to the JS one
	Path string `json:"path"`
	Go   string `json:"go"`
	JS   string `json:"js"`
}

// describeDiff keeps the log line well under CloudWatch's 256 KB event limit;
// diff_count has the full number.
func describeDiff(diff jsondiff.Patch) []engineDiff {
	out := []engineDiff{}
	for _, op := range diff[:min(len(diff), 25)] {
		out = append(out, engineDiff{op.Type, cut(op.Path), clip(op.OldValue), clip(op.Value)})
	}
	return out
}

// clip is v as JSON, cut to 500 characters.
func clip(v any) string {
	b, err := json.Marshal(v)
	if err != nil {
		return err.Error()
	}
	return cut(string(b))
}

func cut(s string) string {
	if r := []rune(s); len(r) > 500 {
		return string(r[:500]) + "…"
	}
	return s
}

func errText(err error) string {
	if err == nil {
		return ""
	}
	return err.Error()
}

func templateID(tmpl template.TemplateJSON) string {
	var doc struct {
		GameID string `json:"game-id"`
	}
	_ = json.Unmarshal(tmpl.Raw, &doc) // it decoded once already; no id is fine
	return doc.GameID
}
