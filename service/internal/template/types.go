// Package template applies monster template effects to creatures and produces
// RFC 6902 JSON Patch documents grouped by change category.
package template

import (
	"bytes"
	"encoding/json"
)

// TemplateJSON mirrors the top-level monster template JSON structure.
// We only decode the fields the engine needs.
type TemplateJSON struct {
	Name            string           `json:"name"`
	MonsterTemplate MonsterTemplate  `json:"monster_template"`
	MonsterFamily   *MonsterTemplate `json:"monster_family,omitempty"`
	// Sections is the display sections tree. Family changes may reference
	// ability pools that live in sections ($.sections[?(@.name=='X')].abilities).
	Sections []any `json:"sections,omitempty"`
	// Raw is the document this was decoded from. The JS engine reads that, so
	// it sees fields this struct doesn't have.
	Raw json.RawMessage `json:"-"`
}

// UnmarshalJSON decodes the fields above and keeps the document in Raw.
func (t *TemplateJSON) UnmarshalJSON(b []byte) error {
	type plain TemplateJSON
	if err := json.Unmarshal(b, (*plain)(t)); err != nil {
		return err
	}
	t.Raw = bytes.Clone(b)
	return nil
}

// Rules returns the applicable rules object: monster families carry their
// changes under "monster_family" instead of "monster_template" but share
// the same shape (changes, abilities, adjustments).
func (t *TemplateJSON) Rules() MonsterTemplate {
	if t.MonsterFamily != nil {
		return *t.MonsterFamily
	}
	return t.MonsterTemplate
}

// MonsterTemplate is the nested object containing the changes array.
// Some templates (NPC Core ancestries, War of Immortals mythic, Twinned)
// keep their ability definitions at this level rather than on a change.
type MonsterTemplate struct {
	Name        string   `json:"name"`
	Changes     []Change `json:"changes"`
	Abilities   []any    `json:"abilities,omitempty"`
	Adjustments []any    `json:"adjustments,omitempty"`
}

// Change groups related effects under a change_category with descriptive text.
type Change struct {
	Text           string   `json:"text"`
	ChangeCategory string   `json:"change_category"`
	Effects        []Effect `json:"effects"`
	Abilities      []any    `json:"abilities,omitempty"`
}

// Effect is a single conditional operation targeting a JSONPath within stat_block.
// The Item field can be either a map (object to add) or a string (text to add).
type Effect struct {
	Conditional  string         `json:"conditional,omitempty"`
	Target       string         `json:"target"`
	Operation    string         `json:"operation"`
	Value        any            `json:"value,omitempty"`
	Modifier     map[string]any `json:"modifier,omitempty"`
	Item         any            `json:"item,omitempty"`
	Name         string         `json:"name,omitempty"`
	Names        []string       `json:"names,omitempty"`
	Source       string         `json:"source,omitempty"`
	ValueFrom    string         `json:"value_from,omitempty"`
	Minimum      *float64       `json:"minimum,omitempty"`
	Maximum      *float64       `json:"maximum,omitempty"`
	Selection    map[string]any `json:"selection,omitempty"`
	MovementType string         `json:"movement_type,omitempty"`

	// Keep names keys the object a replace overwrites passes on to the new one. Only a spell swap sets it, never data.
	Keep []string `json:"-"`

	// Option is the index of the option this effect came from, nil if it's not a picked option's. Never data.
	Option *int `json:"-"`

	// reaches holds the increase_reach effects for every Strike applied so far, one list for the whole apply, so that a
	// Strike added later gets them too. nil when an effect is applied on its own.
	reaches *[]Effect
}

// ItemMap returns the Item as a map if it is one, or nil otherwise.
func (e Effect) ItemMap() map[string]any {
	if m, ok := e.Item.(map[string]any); ok {
		return m
	}
	return nil
}

// ItemString returns the Item as a string if it is one, or empty string otherwise.
func (e Effect) ItemString() string {
	if s, ok := e.Item.(string); ok {
		return s
	}
	return ""
}

// ---------------------------------------------------------------------------
// Response types
// ---------------------------------------------------------------------------

// ApplyResult is returned by the Apply function. The API layer writes the
// PatchDoc and Creature as separate parts in a multipart MIME response.
type ApplyResult struct {
	PatchDoc PatchDocument  `json:"patch_doc"` // the names 521-engine gives its result
	Creature map[string]any `json:"creature"`
}

// PatchDocument is the first MIME part: grouped RFC 6902 patches + selections.
type PatchDocument struct {
	AppliedPatches []PatchGroup `json:"applied_patches"`
	Selections     []any        `json:"selections"`
	// AppliedSelections lists the selection ids the request answered —
	// clients rebuild picker state (and deep links) from it.
	AppliedSelections []string `json:"applied_selections"`
	// MissingRemovals lists the picked options' removals that found nothing; nil
	// when there are none.
	MissingRemovals []MissingRemoval `json:"missing_removals"`
}

// PatchGroup contains the RFC 6902 operations for one change category.
type PatchGroup struct {
	ChangeCategory string `json:"change_category"`
	Description    string `json:"description"`
	// SelectionID is set when this group is the application of an answered
	// selection ("c3/e0") rather than an automatic change.
	SelectionID string      `json:"selection_id,omitempty"`
	Operations  []Operation `json:"operations"`
}

// Operation is an RFC 6902 JSON Patch operation.
type Operation struct {
	Op    string `json:"op"`
	Path  string `json:"path"`
	Value any    `json:"value,omitempty"`
}
