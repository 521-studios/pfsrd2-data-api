package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/521studios/pfsrd2-data-api/internal/db"
	"github.com/521studios/pfsrd2-data-api/internal/template"
)

// Retired ids (pre-md5 fallbacks, AoN id changes) live on in lets-roll and
// EB stored refs, so every id route must answer them directly: 200 through
// the alias, never a redirect or 404, and the canonical id in the response.
func aliasRouter(t *testing.T) http.Handler {
	t.Helper()
	setupTestDB(t)
	if _, err := db.Global().Exec(`CREATE TABLE game_id_aliases (alias TEXT PRIMARY KEY, game_id TEXT NOT NULL);
		INSERT INTO game_id_aliases VALUES
			('Monsters:OLD', 'Monsters:100'),
			('MonsterTemplates:OLD', 'MonsterTemplates:22'),
			('MonsterTemplates:OLDLEG', 'MonsterTemplates:1'),
			('oldrap', 'rap'), ('oldpot', 'pot')`); err != nil {
		t.Fatalf("aliases: %v", err)
	}
	insertEntry(t, "rap", "weapons", "Rapier", "json/weapons/1.3/b/rapier.json", "remastered",
		`{"weapon_types":["Melee"],"damage_types":["piercing"],"weapon_category":"Martial"}`)
	insertEntry(t, "pot", "equipment", "Weapon Potency", "json/equipment/1.3/b/potency.json", "remastered",
		`{"rune_form":"fundamental","rune_slot":"weapon_potency","rune_host":"weapon"}`)

	creatureJSON, _ := json.Marshal(minimalCreature())
	tmpl := minimalEliteTemplate()
	tmpl.MonsterTemplate.Changes = append(tmpl.MonsterTemplate.Changes, template.Change{
		ChangeCategory: "hit_points", Text: "Increase HP by 10",
		Effects: []template.Effect{{Target: "$.defense.hitpoints[*].hp", Operation: "adjustment", Value: float64(10)}},
	})
	tmplJSON, _ := json.Marshal(tmpl)
	objs := applyMock().objects
	objs["json/monsters/1.3/bestiary/adult_red_dragon.json"] = creatureJSON
	v12 := minimalCreature()
	v12["name"] = "Dragon v1.2"
	v12JSON, _ := json.Marshal(v12)
	objs["json/monsters/1.2/bestiary/adult_red_dragon.json"] = v12JSON
	objs["json/monster_templates/1.0/monster_core/elite.json"] = tmplJSON
	return newTestRouterWithS3(&mockS3{objects: objs})
}

func TestAliasedIDsResolveOnEveryRoute(t *testing.T) {
	r := aliasRouter(t)
	for _, tc := range []struct{ url, want string }{
		{"/api/pfsrd2/entries/Monsters:OLD", `"game_id":"Monsters:100"`},
		// Every follow-up lookup (versions, alternates) keys on the canonical
		// id; each case below fails if it regresses to the request id.
		{"/api/pfsrd2/entries/Monsters:OLD", `"schema_version":"1.2"`},
		{"/api/pfsrd2/entries/Monsters:OLD/full?version=1.2", `"name":"Dragon v1.2"`},
		{"/api/pfsrd2/entries/Monsters%3AOLD/full", `"name":"Test Creature"`},
		{"/api/pfsrd2/creatures/Monsters:OLD/resolved?version=1.2&template=MonsterTemplates:OLD",
			`"game_id":"Monsters:100","version":"1.2","name":"Dragon v1.2"`},
		{"/api/pfsrd2/creatures/Monsters:OLD/resolved?template=MonsterTemplates:OLD", `"templates":[{"game_id":"MonsterTemplates:22"`},
		// Legacy template alias on a remastered creature: the edition
		// alternate is found under the canonical template id.
		{"/api/pfsrd2/creatures/Monsters:OLD/resolved?template=MonsterTemplates:OLDLEG", `"templates":[{"game_id":"MonsterTemplates:22"`},
		{"/api/pfsrd2/templates/Monsters:OLD/apply/MonsterTemplates:OLD?monster_version=1.2", `Dragon v1.2`},
		{"/api/pfsrd2/entries/oldrap/apply/oldpot?grade=2", `"applied":"Weapon Potency (+1)"`},
		{"/api/pfsrd2/entries/oldrap/eligible", `"game_id":"rap"`},
	} {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest("GET", tc.url, nil))
		if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), tc.want) {
			t.Errorf("%s: want 200 containing %s, got %d %.300s", tc.url, tc.want, w.Code, w.Body.String())
		}
	}
	// An unknown id is still a 404.
	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest("GET", "/api/pfsrd2/entries/Monsters:NOPE", nil))
	if w.Code != http.StatusNotFound {
		t.Errorf("unknown id: want 404, got %d", w.Code)
	}
}

// A DB built before the aliases table existed must keep working.
func TestNoAliasTable(t *testing.T) {
	setupTestDB(t)
	r := newTestRouterWithS3(&mockS3{objects: map[string][]byte{}})
	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest("GET", "/api/pfsrd2/entries/Monsters:OLD", nil))
	if w.Code != http.StatusNotFound {
		t.Errorf("want 404 without aliases table, got %d %s", w.Code, w.Body.String())
	}
}
