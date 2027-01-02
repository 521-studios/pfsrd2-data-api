package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"

	"github.com/521studios/pfsrd2-data-api/internal/itemapply"
	"github.com/521studios/pfsrd2-data-api/internal/jsengine"
	"github.com/521studios/pfsrd2-data-api/internal/template"
)

// A record that has another's rules or words copied into it has to credit that
// record's licence (521-architect content-ref.md, "Licences on a changed record").
// So templates, families and runes are credited. Spells, materials and deities aren't:
// only their names, numbers and links are copied.

var errOtherLicences = fmt.Errorf("%w: its other_licenses must be a list", itemapply.ErrBadItem)

// applyAndCredit is applyTemplate, with tmpl credited in the creature it returns.
func (h *handler) applyAndCredit(ctx context.Context, creature map[string]any, tmpl template.TemplateJSON, selections []template.SelectionChoice, find jsengine.Finders, callers bool) (*template.ApplyResult, error) {
	resp, err := h.applyTemplate(ctx, creature, tmpl, selections, find)
	if err != nil {
		return nil, err
	}
	if err := creditTemplate(resp.Creature, tmpl, callers); err != nil {
		slog.WarnContext(ctx, "template not credited", "template_id", publishedID(templateID(tmpl)), "err", err) // the text quotes nobody
		return nil, err
	}
	return resp, nil
}

// creditTemplate credits tmpl in the creature it was applied to.
func creditTemplate(creature map[string]any, tmpl template.TemplateJSON, callers bool) error {
	var from map[string]any
	if err := json.Unmarshal(tmpl.Raw, &from); err != nil {
		return err
	}
	return credit(creature, from, callers)
}

// credit adds what from's licences credit to doc's, matched by name at each level. A
// licence doc doesn't have goes whole into its other_licenses. Nothing in doc is
// removed or reworded, and crediting twice changes nothing. A from the caller sent may
// have no licence; one of ours must.
func credit(doc, from map[string]any, callers bool) error {
	licences, ok := list(from["other_licenses"])
	if !ok {
		return errors.New("the applied record's other_licenses is not a list")
	}
	if !callers || from["license"] != nil {
		licences = append([]any{from["license"]}, licences...)
	}
	if len(licences) == 0 {
		return nil
	}
	others, ok := list(doc["other_licenses"])
	if !ok {
		return errOtherLicences
	}
	for _, v := range licences {
		if !readable(v) {
			return errors.New("the applied record has a licence that can't be read")
		}
		add := v.(map[string]any)
		if has := findLicence(append([]any{doc["license"]}, others...), add["name"]); has != nil {
			mergeSections(has, add)
			continue
		}
		others = append(others, add)
		doc["other_licenses"] = others
	}
	return nil
}

// list is v as a list; a missing or null one is empty.
func list(v any) ([]any, bool) {
	l, ok := v.([]any)
	return l, ok || v == nil
}

// readable reports whether v is a licence or a part of one: a name, and parts that
// are readable too.
func readable(v any) bool {
	l, _ := v.(map[string]any)
	if name, _ := l["name"].(string); name == "" {
		return false
	}
	parts, ok := list(l["sections"])
	for _, p := range parts {
		ok = ok && readable(p)
	}
	return ok
}

// findLicence returns the licence called name among these or nested whole in one of
// them, or nil. A nested one has a license field, which other sections don't.
func findLicence(licences []any, name any) map[string]any {
	for _, v := range licences {
		if !readable(v) {
			continue
		}
		l := v.(map[string]any)
		if l["name"] == name {
			return l
		}
		if found := findLicence(nestedLicences(l), name); found != nil {
			return found
		}
	}
	return nil
}

func nestedLicences(l map[string]any) (nested []any) {
	for _, p := range sections(l) {
		if p.(map[string]any)["license"] != nil {
			nested = append(nested, p)
		}
	}
	return nested
}

// mergeSections adds the parts of from that to has no part of the same name for. Both
// must be readable.
func mergeSections(to, from map[string]any) {
	for _, v := range sections(from) {
		part := v.(map[string]any)
		if has := named(sections(to), part["name"]); has != nil {
			mergeSections(has, part)
			continue
		}
		to["sections"] = append(sections(to), part)
	}
}

func sections(l map[string]any) []any {
	s, _ := l["sections"].([]any)
	return s
}

func named(parts []any, name any) map[string]any {
	for _, v := range parts {
		if p := v.(map[string]any); p["name"] == name {
			return p
		}
	}
	return nil
}
