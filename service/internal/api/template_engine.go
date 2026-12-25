package api

import (
	"context"
	"encoding/json"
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

// applyTemplate applies a monster template with the configured engine. With
// JSTemplates or CompareTemplates both engines run and any difference is logged.
//
// When JS serves, Go still makes the patch document (the JS engine returns only
// the creature) and still decides which requests are bad ones. If the engines
// differ, one more patch group takes Go's creature to the JS one, so the patches
// always add up to the creature sent.
// ponytail: this needs Go in every JS request; removing Go needs the JS engine
// to return patch groups and the selections list itself.
func (h *handler) applyTemplate(ctx context.Context, creature map[string]any, tmpl template.TemplateJSON, selections []template.SelectionChoice, findSpell jsengine.SpellFinder) (*template.ApplyResult, error) {
	var resolver template.SpellResolver
	if findSpell != nil {
		resolver = func(gameID string) (map[string]any, error) { return findSpell(ctx, gameID) }
	}
	start := time.Now()
	goRes, goErr := template.ApplyWithSelectionsResolver(creature, tmpl, selections, resolver)
	if !h.cfg.JSTemplates && !h.cfg.CompareTemplates {
		return goRes, goErr
	}
	goTime := time.Since(start)

	start = time.Now()
	jsRes, warnings, jsErr := runJSEngine(ctx, creature, tmpl, selections, findSpell)
	jsTime := time.Since(start)

	var diff jsondiff.Patch
	if goErr == nil && jsErr == nil {
		// A JS result that can't be compared is a failed one.
		diff, jsErr = diffCreature(goRes.Creature, jsRes)
	}
	attrs := []any{
		"engine_commit", jsengine.Commit,
		"creature", creature["name"], "creature_id", creature["game-id"],
		"template", tmpl.Name, "template_id", templateID(tmpl),
		"go_ms", goTime.Milliseconds(), "js_ms", jsTime.Milliseconds(),
		"js_warnings", clip(warnings), "selections", clip(selections),
	}
	logComparison(ctx, goErr, jsErr, diff, attrs)

	if goErr != nil || !h.cfg.JSTemplates {
		return goRes, goErr
	}
	if jsErr != nil {
		return nil, jsErr
	}
	return withJSCreature(goRes, jsRes, diff)
}

func diffCreature(goCreature map[string]any, jsCreature []byte) (jsondiff.Patch, error) {
	goJSON, err := json.Marshal(goCreature)
	if err != nil {
		return nil, err
	}
	return jsondiff.CompareJSON(goJSON, jsCreature)
}

func logComparison(ctx context.Context, goErr, jsErr error, diff jsondiff.Patch, attrs []any) {
	if (goErr == nil) == (jsErr == nil) && len(diff) == 0 {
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

// withJSCreature is goRes with the JS engine's creature, plus the patch group
// that explains any difference.
func withJSCreature(goRes *template.ApplyResult, creatureJSON []byte, diff jsondiff.Patch) (*template.ApplyResult, error) {
	res := *goRes
	res.Creature = nil
	if err := json.Unmarshal(creatureJSON, &res.Creature); err != nil {
		return nil, fmt.Errorf("js engine creature: %w", err)
	}
	if len(diff) > 0 {
		g := template.PatchGroup{ChangeCategory: "engine_difference", Description: "Differs between the Go and JS template engines"}
		for _, op := range diff {
			g.Operations = append(g.Operations, template.Operation{Op: op.Type, Path: op.Path, Value: op.Value})
		}
		res.PatchDoc.AppliedPatches = append(res.PatchDoc.AppliedPatches, g)
	}
	return &res, nil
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
