package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/521studios/pfsrd2-data-api/internal/template"
)

func resolvedRouter(t *testing.T) http.Handler {
	t.Helper()
	setupTestDB(t)
	creatureJSON, _ := json.Marshal(minimalCreature())
	tmpl := minimalEliteTemplate()
	tmpl.MonsterTemplate.Changes = append(tmpl.MonsterTemplate.Changes, template.Change{
		ChangeCategory: "hit_points", Text: "Increase HP by 10",
		Effects: []template.Effect{{Target: "$.defense.hitpoints[*].hp", Operation: "adjustment", Value: float64(10)}},
	})
	tmplJSON, _ := json.Marshal(tmpl)
	return newTestRouterWithS3(&mockS3{objects: map[string][]byte{
		"json/monsters/1.3/bestiary/adult_red_dragon.json":   creatureJSON,
		"json/monster_templates/1.0/monster_core/elite.json": tmplJSON,
	}})
}

func getResolved(t *testing.T, r http.Handler, url string) (int, resolvedCreatureResponse) {
	t.Helper()
	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest("GET", url, nil))
	var resp resolvedCreatureResponse
	if w.Code == http.StatusOK {
		if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
			t.Fatalf("decode: %v: %s", err, w.Body.String())
		}
	}
	return w.Code, resp
}

func TestResolvedCreature(t *testing.T) {
	r := resolvedRouter(t)

	// Pristine ref: no templates.
	code, resp := getResolved(t, r, "/api/pfsrd2/creatures/Monsters:100/resolved?version=1.3")
	if code != http.StatusOK || resp.Name != "Test Creature" || resp.DisplayName != "Test Creature" ||
		resp.Level != float64(5) || resp.MaxHealth != float64(50) || len(resp.Templates) != 0 || resp.Version != "1.3" {
		t.Errorf("pristine: %d %+v", code, resp)
	}

	// Templates apply in query order and chain.
	code, resp = getResolved(t, r, "/api/pfsrd2/creatures/Monsters:100/resolved?template=MonsterTemplates:22&template=MonsterTemplates:22")
	if code != http.StatusOK || resp.DisplayName != "Elite Elite Test Creature" || resp.Name != "Test Creature" ||
		resp.Level != float64(7) || resp.MaxHealth != float64(70) || len(resp.Templates) != 2 ||
		resp.Templates[0].GameID != "MonsterTemplates:22" || resp.Templates[0].Name != "Elite" {
		t.Errorf("templated: %d %+v", code, resp)
	}

	// version reports the schema actually served, asked for or not.
	if _, resp = getResolved(t, r, "/api/pfsrd2/creatures/Monsters:100/resolved?version=9.9"); resp.Version != "1.3" {
		t.Errorf("fallback version: want 1.3 reported, got %q", resp.Version)
	}

	many := "/api/pfsrd2/creatures/Monsters:100/resolved?"
	for range maxResolvedTemplates + 1 {
		many += "template=MonsterTemplates:22&"
	}
	for url, want := range map[string]int{
		"/api/pfsrd2/creatures/Monsters:999/resolved":                               http.StatusNotFound,
		"/api/pfsrd2/creatures/Monsters:100/resolved?template=MonsterTemplates:999": http.StatusNotFound,
		"/api/pfsrd2/creatures/Monsters:100/resolved?template=Monsters:100":         http.StatusUnprocessableEntity,
		many: http.StatusBadRequest,
	} {
		if code, _ := getResolved(t, r, url); code != want {
			t.Errorf("%s: want %d, got %d", url, want, code)
		}
	}
}
