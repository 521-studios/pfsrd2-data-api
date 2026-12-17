package api

import (
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"gopkg.in/yaml.v3"
)

var pathParam = regexp.MustCompile(`\{[^}]+\}`)

// specRoutes reads "METHOD /path" pairs from the spec's paths: block. Path
// keys sit at two spaces of indent and methods at four.
func specRoutes(t *testing.T) map[string]bool {
	t.Helper()
	routes := map[string]bool{}
	pathKey := regexp.MustCompile(`^  (/\S*):$`)
	method := regexp.MustCompile(`^    (get|put|post|delete|patch|head|options):$`)
	inPaths, cur := false, ""
	for _, line := range strings.Split(string(spec), "\n") {
		switch {
		case line == "paths:":
			inPaths = true
		case inPaths && line != "" && !strings.HasPrefix(line, " "):
			inPaths = false
		case !inPaths:
		case pathKey.MatchString(line):
			cur = pathKey.FindStringSubmatch(line)[1]
		case method.MatchString(line):
			m := strings.ToUpper(method.FindStringSubmatch(line)[1])
			routes[m+" "+pathParam.ReplaceAllString(cur, "{}")] = true
		}
	}
	if len(routes) == 0 {
		t.Fatal("no routes parsed from openapi.yaml")
	}
	return routes
}

// TestEveryRouteIsInTheSpec fails when a router route has no spec entry, or
// the spec documents a route the router doesn't serve. Path parameter names
// may differ; their positions must match.
func TestEveryRouteIsInTheSpec(t *testing.T) {
	inSpec := specRoutes(t)
	served := map[string]bool{}
	err := chi.Walk(NewRouter(Config{LocalRoutes: true}), func(method, route string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		route = strings.TrimSuffix(strings.TrimPrefix(route, "/api/pfsrd2"), "/")
		served[method+" "+pathParam.ReplaceAllString(route, "{}")] = true
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	for r := range served {
		if !inSpec[r] {
			t.Errorf("router serves %s but openapi.yaml has no entry for it", r)
		}
	}
	for r := range inSpec {
		if !served[r] {
			t.Errorf("openapi.yaml documents %s but the router doesn't serve it", r)
		}
	}
}

func TestSpecIsServed(t *testing.T) {
	w := httptest.NewRecorder()
	NewRouter(Config{}).ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/pfsrd2/openapi.yaml", nil))
	if w.Code != http.StatusOK || w.Body.String() != string(spec) {
		t.Fatalf("GET /openapi.yaml = %d, %d bytes; want 200 and the spec", w.Code, w.Body.Len())
	}
	if ct := w.Header().Get("Content-Type"); ct != "application/yaml" {
		t.Fatalf("Content-Type = %q", ct)
	}
}

// TestSpecRefsResolve parses the spec as YAML and checks that every $ref
// points at something that exists.
func TestSpecRefsResolve(t *testing.T) {
	var doc map[string]any
	if err := yaml.Unmarshal(spec, &doc); err != nil {
		t.Fatalf("openapi.yaml is not valid YAML: %v", err)
	}
	n := 0
	var walk func(v any)
	walk = func(v any) {
		switch v := v.(type) {
		case map[string]any:
			if ref, ok := v["$ref"].(string); ok {
				n++
				if !resolves(doc, ref) {
					t.Errorf("$ref %q does not resolve", ref)
				}
			}
			for _, c := range v {
				walk(c)
			}
		case []any:
			for _, c := range v {
				walk(c)
			}
		}
	}
	walk(doc)
	if n == 0 {
		t.Fatal("found no $refs; the walk is broken")
	}
}

func resolves(doc map[string]any, ref string) bool {
	path, ok := strings.CutPrefix(ref, "#/")
	if !ok {
		return false
	}
	var node any = doc
	for _, key := range strings.Split(path, "/") {
		m, ok := node.(map[string]any)
		if !ok {
			return false
		}
		if node, ok = m[key]; !ok {
			return false
		}
	}
	return true
}
