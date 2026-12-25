package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/521studios/pfsrd2-data-api/internal/db"
	"github.com/521studios/pfsrd2-data-api/internal/template"
)

func resolvedRouter(t *testing.T) http.Handler {
	t.Helper()
	setupTestDB(t)
	creature := minimalCreature()
	creature["stat_block"].(map[string]any)["creature_type"].(map[string]any)["size"] = "Large"
	creatureJSON, _ := json.Marshal(creature)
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
		resp.Level != float64(5) || resp.MaxHealth != float64(50) || len(resp.Templates) != 0 || resp.Version != "1.3" || resp.Size != "Large" || resp.Edition != "remastered" {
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

// Escaped ids (lets-roll sends Monsters%3A232) decode before lookup, and a
// 404 names what was missing.
func TestResolvedCreatureEscapedAndNotFound(t *testing.T) {
	r := resolvedRouter(t)
	if code, resp := getResolved(t, r, "/api/pfsrd2/creatures/Monsters%3A100/resolved?template=MonsterTemplates%3A22"); code != http.StatusOK || resp.GameID != "Monsters:100" || len(resp.Templates) != 1 {
		t.Errorf("escaped: %d %+v", code, resp)
	}
	for url, want := range map[string]string{
		"/api/pfsrd2/creatures/Monsters%3A999/resolved":                             "Monsters:999",
		"/api/pfsrd2/creatures/Monsters:100/resolved?template=MonsterTemplates:999": "MonsterTemplates:999",
	} {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest("GET", url, nil))
		if w.Code != http.StatusNotFound || !strings.Contains(w.Body.String(), want) {
			t.Errorf("%s: want 404 naming %s, got %d %s", url, want, w.Code, w.Body.String())
		}
	}
}

// Book of the Dead's undead templates become Monster Core families on a
// remastered creature (fjnw).
func TestResolvedCreatureFamilyEquivalent(t *testing.T) {
	setupTestDB(t)
	creature, _ := json.Marshal(minimalCreature())
	objects := map[string][]byte{"json/monsters/1.3/bestiary/adult_red_dragon.json": creature}
	r := newTestRouterWithS3(&mockS3{objects: objects})
	names := []string{"Ghoul", "Ghost", "Vampire"}
	for i, name := range names {
		legacy, remastered := "botd-"+name, "mc-"+name
		key := "json/monster_families/1.0/monster_core/" + name + ".json"
		insertEntry(t, legacy, "monster_templates", name, "unused", "legacy", `{}`)
		insertEntry(t, remastered, "monster_families", name, key, "remastered", `{}`)
		mustExec(t, db.Global(), `INSERT INTO equivalents VALUES(?, ?, 'remastered')`, legacy, remastered)
		objects[key] = fmt.Appendf(nil, `{"name":%q,"monster_family":{"changes":[{"change_category":"level","text":"x",
			"effects":[{"target":"$.creature_type.level","operation":"adjustment","value":%d}]}]}}`, name, i+1)
	}
	for i, name := range names {
		code, resp := getResolved(t, r, "/api/pfsrd2/creatures/Monsters:100/resolved?template=botd-"+name)
		if code != http.StatusOK || resp.Level != float64(6+i) || resp.DisplayName != name+" Test Creature" ||
			len(resp.Templates) != 1 || resp.Templates[0].GameID != "mc-"+name {
			t.Errorf("%s: %d %+v", name, code, resp)
		}
	}
}
