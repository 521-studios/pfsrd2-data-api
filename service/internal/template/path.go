package template

import (
	"fmt"
	"strconv"
	"strings"
)

// ResolvedValue points to a single value within a JSON tree so the engine can
// read and mutate it in place.
type ResolvedValue struct {
	// Parent is the map or slice containing the value.
	Parent any
	// Key is the map key (string) or slice index (int) within Parent.
	Key any
	// ArrayIndex tracks the outer [*] element index (-1 if not from a wildcard).
	ArrayIndex int
}

// Get returns the current value.
func (rv ResolvedValue) Get() any {
	switch p := rv.Parent.(type) {
	case map[string]any:
		return p[rv.Key.(string)]
	case []any:
		return p[rv.Key.(int)]
	}
	return nil
}

// Set writes a new value.
func (rv ResolvedValue) Set(v any) {
	switch p := rv.Parent.(type) {
	case map[string]any:
		p[rv.Key.(string)] = v
	case []any:
		p[rv.Key.(int)] = v
	}
}

// resolvePath resolves a limited JSONPath expression against stat_block.
//
// Supported syntax:
//
//	$.foo.bar.baz      → direct nested map traversal
//	$.foo[*].bar.baz   → iterate array elements, then descend
//	$.foo[*]           → each element of the array (used for bonuses arrays)
//	$.foo[0]           → that element, or nothing when the array is shorter
//
// The path is relative to stat_block ($ = stat_block root).
func resolvePath(statBlock map[string]any, path string) ([]ResolvedValue, error) {
	path = strings.TrimPrefix(path, "$.")
	if path == "$" || path == "" {
		return nil, fmt.Errorf("empty path")
	}

	segments := splitPath(path)
	return resolveSegments(statBlock, segments, -1)
}

// splitPath breaks a dotted path into segments, respecting bracket expressions.
//
//	"foo.bar[*].baz"                       → ["foo", "bar", "[*]", "baz"]
//	"foo[?(@.key=='val')].baz"             → ["foo", "[?(@.key=='val')]", "baz"]
//	"foo[?(@.movement_type=='walk')].value" → ["foo", "[?(@.movement_type=='walk')]", "value"]
func splitPath(path string) []string {
	var segments []string
	i := 0
	for i < len(path) {
		if path[i] == '[' {
			// Find matching closing bracket
			end := strings.Index(path[i:], "]")
			if end < 0 {
				segments = append(segments, path[i:])
				break
			}
			bracket := path[i : i+end+1]
			segments = append(segments, bracket)
			i += end + 1
			if i < len(path) && path[i] == '.' {
				i++ // skip dot after bracket
			}
		} else {
			// Find next dot or bracket
			end := i
			for end < len(path) && path[end] != '.' && path[end] != '[' {
				end++
			}
			if end > i {
				segments = append(segments, path[i:end])
			}
			i = end
			if i < len(path) && path[i] == '.' {
				i++ // skip dot
			}
		}
	}
	return segments
}

// resolveFor is how an operation finds its target: fill can write a key that isn't there yet.
func resolveFor(operation string) func(map[string]any, string) ([]ResolvedValue, error) {
	if operation == "fill" {
		return resolveFill
	}
	return resolvePath
}

// resolveFill finds where fill may write: target's last key, there or not, on every object its parent path
// matches. It creates no object on the way.
func resolveFill(statBlock map[string]any, target string) ([]ResolvedValue, error) {
	segments := splitPath(strings.TrimPrefix(target, "$."))
	last := len(segments) - 1
	if last < 0 || segments[last] == "$" || strings.HasPrefix(segments[last], "[") {
		return nil, fmt.Errorf("fill needs a target that ends in a key, got %q", target)
	}
	if last == 0 {
		return []ResolvedValue{{Parent: statBlock, Key: segments[0], ArrayIndex: -1}}, nil
	}
	parents, err := resolveSegments(statBlock, segments[:last], -1)
	if err != nil {
		return nil, err
	}
	var results []ResolvedValue
	for _, p := range parents {
		if m, ok := p.Get().(map[string]any); ok {
			results = append(results, ResolvedValue{Parent: m, Key: segments[last], ArrayIndex: p.ArrayIndex})
		}
	}
	return results, nil
}

// resolveSegments recursively walks the path segments, expanding [*] wildcards and filters.
func resolveSegments(current any, segments []string, arrayIdx int) ([]ResolvedValue, error) {
	if len(segments) == 0 {
		return nil, fmt.Errorf("no segments to resolve")
	}

	seg := segments[0]
	rest := segments[1:]

	if strings.HasPrefix(seg, "[") {
		arr, ok := current.([]any)
		if !ok {
			return nil, nil
		}
		var results []ResolvedValue
		for i, elem := range arr {
			if !bracketPicks(seg, i, elem) {
				continue
			}
			idx := i
			if seg != "[*]" && !strings.HasPrefix(seg, "[?(") {
				idx = arrayIdx // [N] is one element, not a loop
			}
			if len(rest) == 0 {
				results = append(results, ResolvedValue{Parent: arr, Key: i, ArrayIndex: idx})
				continue
			}
			sub, err := resolveSegments(elem, rest, idx)
			if err != nil {
				return nil, err
			}
			results = append(results, sub...)
		}
		return results, nil
	}

	m, ok := current.(map[string]any)
	if !ok {
		return nil, nil
	}

	val, exists := m[seg]
	if !exists {
		return nil, nil
	}

	if len(rest) == 0 {
		return []ResolvedValue{{Parent: m, Key: seg, ArrayIndex: arrayIdx}}, nil
	}

	return resolveSegments(val, rest, arrayIdx)
}

// bracketPicks is whether a bracket segment, [*], [N] or a filter such as [?(@.field=='value')], picks element i.
func bracketPicks(seg string, i int, elem any) bool {
	if strings.HasPrefix(seg, "[?(") && strings.HasSuffix(seg, ")]") {
		return matchesFilter(elem, seg)
	}
	return seg == "[*]" || seg == "["+strconv.Itoa(i)+"]"
}

// resolveOrCreate resolves a path, creating missing leaf fields as empty arrays.
// Used by add_item/add_items when the target doesn't exist yet (e.g., adding
// immunities to a creature that has none).
func resolveOrCreate(statBlock map[string]any, path string) []ResolvedValue {
	path = strings.TrimPrefix(path, "$.")
	segments := splitPath(path)
	if len(segments) == 0 {
		return nil
	}

	// Walk to the parent, expanding wildcards
	return createAtLeaf(statBlock, segments, -1)
}

// resolveOrCreateConditional resolves a wildcard path but only creates the leaf
// on elements where at least one effect's conditional passes. This prevents
// creating empty arrays that would cause null-check conditionals to pass
// incorrectly (e.g., creating damage:[] on abilities without damage).
func resolveOrCreateConditional(statBlock map[string]any, path string, effects []Effect) []ResolvedValue {
	cleanPath := strings.TrimPrefix(path, "$.")
	segments := splitPath(cleanPath)
	if len(segments) == 0 {
		return nil
	}

	// Find the wildcard position to get the parent array
	wildcardIdx := -1
	for i, seg := range segments {
		if seg == "[*]" {
			wildcardIdx = i
			break
		}
	}
	if wildcardIdx < 0 {
		// No wildcard — fall back to normal create
		return createAtLeaf(statBlock, segments, -1)
	}

	// Resolve up to the array containing [*]
	parentSegments := segments[:wildcardIdx]
	var parent any = statBlock
	for _, seg := range parentSegments {
		if m, ok := parent.(map[string]any); ok {
			parent = m[seg]
		} else {
			return nil
		}
	}

	arr, ok := parent.([]any)
	if !ok {
		return nil
	}

	// For each element, check if any conditional passes, then create the leaf
	var results []ResolvedValue
	restSegments := segments[wildcardIdx+1:]
	for i, elem := range arr {
		anyMatch := false
		for _, eff := range effects {
			if evaluateConditional(statBlock, eff.Conditional, i) {
				anyMatch = true
				break
			}
		}
		if anyMatch {
			if len(restSegments) == 0 {
				results = append(results, ResolvedValue{Parent: arr, Key: i, ArrayIndex: i})
			} else {
				results = append(results, createAtLeaf(elem, restSegments, i)...)
			}
		}
	}
	return results
}

// createAtLeaf walks segments, creating the final segment as an empty array
// if it doesn't exist. Handles [*] by iterating array elements.
func createAtLeaf(current any, segments []string, arrayIdx int) []ResolvedValue {
	if len(segments) == 1 {
		seg := segments[0]
		m, ok := current.(map[string]any)
		if !ok {
			return nil
		}
		if _, exists := m[seg]; !exists {
			m[seg] = []any{}
		}
		return []ResolvedValue{{Parent: m, Key: seg, ArrayIndex: arrayIdx}}
	}

	seg := segments[0]
	rest := segments[1:]

	// Handle filter expressions
	if strings.HasPrefix(seg, "[?(") && strings.HasSuffix(seg, ")]") {
		arr, ok := current.([]any)
		if !ok {
			return nil
		}
		var results []ResolvedValue
		for i, elem := range arr {
			if matchesFilter(elem, seg) {
				results = append(results, createAtLeaf(elem, rest, i)...)
			}
		}
		return results
	}

	if seg == "[*]" {
		arr, ok := current.([]any)
		if !ok {
			return nil
		}
		var results []ResolvedValue
		for i := range arr {
			results = append(results, createAtLeaf(arr[i], rest, i)...)
		}
		return results
	}

	m, ok := current.(map[string]any)
	if !ok {
		return nil
	}
	val, exists := m[seg]
	if !exists {
		return nil
	}
	return createAtLeaf(val, rest, arrayIdx)
}

// matchesFilter evaluates a JSONPath filter expression against an array element.
// Supports: [?(@.field=='value')], [?(@ == 'value')]
func matchesFilter(elem any, filter string) bool {
	if len(filter) < 6 { // minimum: [?(@)]
		return false
	}
	// Strip [?( and )]
	inner := filter[3 : len(filter)-2]
	inner = strings.TrimSpace(inner)

	// Parse: @ == 'value' (string element match)
	if strings.HasPrefix(inner, "@ ==") || strings.HasPrefix(inner, "@==") {
		idx := strings.Index(inner, "==")
		val := extractFilterValue(inner[idx+2:])
		s, ok := elem.(string)
		return ok && s == val
	}

	// Parse: @.field == 'value'
	if strings.HasPrefix(inner, "@.") {
		// Find operator
		for _, op := range []string{"==", "!=", ">=", "<=", ">", "<"} {
			idx := strings.Index(inner, op)
			if idx < 0 {
				continue
			}
			fieldPath := strings.TrimSpace(inner[2:idx]) // after "@."
			val := extractFilterValue(inner[idx+len(op):])

			// Resolve the field from the element
			elemVal := resolveFilterField(elem, fieldPath)

			switch op {
			case "==":
				return filterEquals(elemVal, val)
			case "!=":
				return !filterEquals(elemVal, val)
			case ">":
				return filterCompare(elemVal, val) > 0
			case "<":
				return filterCompare(elemVal, val) < 0
			case ">=":
				return filterCompare(elemVal, val) >= 0
			case "<=":
				return filterCompare(elemVal, val) <= 0
			}
		}
	}

	return false
}

// extractFilterValue extracts the value from a filter expression like " 'walk'" or " 20".
func extractFilterValue(s string) string {
	s = strings.TrimSpace(s)
	// String literal: 'value' or "value" — backslash escapes inside the
	// literal ("heroes\' feast") unescape to the raw name for comparison.
	if (strings.HasPrefix(s, "'") && strings.HasSuffix(s, "'")) ||
		(strings.HasPrefix(s, "\"") && strings.HasSuffix(s, "\"")) {
		return unescapeFilterString(s[1 : len(s)-1])
	}
	return s
}

// unescapeFilterString removes backslash escapes from a filter string
// literal: \' → ', \\ → \.
func unescapeFilterString(v string) string {
	if !strings.Contains(v, "\\") {
		return v
	}
	var b strings.Builder
	for i := 0; i < len(v); i++ {
		if v[i] == '\\' && i+1 < len(v) {
			b.WriteByte(v[i+1])
			i++
			continue
		}
		b.WriteByte(v[i])
	}
	return b.String()
}

// resolveFilterField resolves a dotted field path from an element.
// e.g., "movement_type" or "attack.weapon"
func resolveFilterField(elem any, fieldPath string) any {
	current := elem
	for _, part := range strings.Split(fieldPath, ".") {
		m, ok := current.(map[string]any)
		if !ok {
			return nil
		}
		current = m[part]
	}
	return current
}

// filterEquals compares a resolved value with a filter value string.
func filterEquals(actual any, expected string) bool {
	switch v := actual.(type) {
	case string:
		return v == expected
	case float64:
		if f, err := strconv.ParseFloat(expected, 64); err == nil {
			return v == f
		}
	}
	return false
}

// filterCompare compares numeric values. Returns -1, 0, or 1.
func filterCompare(actual any, expected string) int {
	a, aOk := toFloat64(actual)
	b, bOk := toFloat64(parseRHS(expected))
	if !aOk || !bOk {
		return 0
	}
	if a < b {
		return -1
	}
	if a > b {
		return 1
	}
	return 0
}

// resolveScalar resolves a path and returns the first scalar value found.
// Used by the conditional evaluator to read a single value for comparison.
func resolveScalar(statBlock map[string]any, path string) (any, bool) {
	results, err := resolvePath(statBlock, path)
	if err != nil || len(results) == 0 {
		return nil, false
	}
	return results[0].Get(), true
}

// toJSONPointer converts a dotted path (from template effects) into a JSON
// Pointer (RFC 6901) for use in patch operations.
// Example: "defense.ac.value" → "/stat_block/defense/ac/value"
func toJSONPointer(dotPath string) string {
	dotPath = strings.TrimPrefix(dotPath, "$.")
	parts := strings.Split(dotPath, ".")
	// Filter out [*] markers — they become array indices in the actual diff
	var clean []string
	for _, p := range parts {
		p = strings.ReplaceAll(p, "[*]", "")
		if p != "" {
			clean = append(clean, p)
		}
	}
	return "/stat_block/" + strings.Join(clean, "/")
}
