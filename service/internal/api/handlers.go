// Package api implements the HTTP handlers for the pfsrd2 data API.
package api

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"net/url"
	"runtime/debug"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"

	"github.com/521studios/pfsrd2-data-api/internal/db"
	"github.com/521studios/pfsrd2-data-api/internal/defects"
	"github.com/521studios/pfsrd2-data-api/internal/eligibility"
	"github.com/521studios/pfsrd2-data-api/internal/itemapply"
	"github.com/521studios/pfsrd2-data-api/internal/jsengine"
	"github.com/521studios/pfsrd2-data-api/internal/s3"
	"github.com/521studios/pfsrd2-data-api/internal/startup"
	"github.com/521studios/pfsrd2-data-api/internal/template"
)

// Config holds handler dependencies injected at startup.
type Config struct {
	S3Client    s3.ObjectFetcher
	ImageDomain string // app domain for image redirects, e.g. "lets-roll.org"
	// LocalRoutes registers POST /db/refresh and POST /defects. Only cmd/local
	// sets it: the deployed Lambda is reachable anonymously, and neither route
	// has auth yet (v28e). The ETag watcher covers refresh there.
	LocalRoutes bool
	// JSTemplates serves templates from the 521-engine JS engine instead of the
	// Go one (TEMPLATE_ENGINE=js).
	JSTemplates bool
	// CompareTemplates runs the engine that isn't serving too, and logs any
	// difference. Staging and local dev set it.
	CompareTemplates bool
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

func requestLogger(countVisitor func(*http.Request) int) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			start := time.Now()
			total := countVisitor(r)
			sw := &statusWriter{ResponseWriter: w, status: 200}
			next.ServeHTTP(sw, r)
			attrs := []any{
				"method", r.Method,
				"path", r.URL.Path,
				"status", sw.status,
				"bytes", sw.bytes,
				"duration", time.Since(start).Round(time.Millisecond),
			}
			if total > 0 {
				attrs = append(attrs, "visitor_total", total)
			}
			slog.Info("request", attrs...)
		})
	}
}

const (
	maxQueryLength = 200
	maxTraits      = 50
	maxPageSize    = 1000
	maxBodyBytes   = 1 << 20 // the largest creature with six templates on it is about 264 KB
)

// limitQuery refuses a q longer than any name in the index, more traits than
// SQLite can take in one condition, and a page too large to send.
func limitQuery(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if utf8.RuneCountInString(r.URL.Query().Get("q")) > maxQueryLength {
			jsonError(w, fmt.Sprintf("q must be at most %d characters", maxQueryLength), http.StatusBadRequest)
			return
		}
		if strings.Count(r.URL.Query().Get("traits"), ",") >= maxTraits || len(r.URL.Query()["trait"]) > maxTraits {
			jsonError(w, fmt.Sprintf("at most %d traits", maxTraits), http.StatusBadRequest)
			return
		}
		if queryInt(r, "limit", 0) > maxPageSize {
			jsonError(w, fmt.Sprintf("limit must be at most %d", maxPageSize), http.StatusBadRequest)
			return
		}
		next.ServeHTTP(w, r)
	})
}

type statusWriter struct {
	http.ResponseWriter
	status      int
	bytes       int
	wroteHeader bool
}

func (w *statusWriter) WriteHeader(code int) {
	if w.wroteHeader {
		return
	}
	w.status = code
	w.wroteHeader = true
	w.ResponseWriter.WriteHeader(code)
}

func (w *statusWriter) Write(b []byte) (int, error) {
	if !w.wroteHeader {
		w.WriteHeader(http.StatusOK)
	}
	n, err := w.ResponseWriter.Write(b)
	w.bytes += n
	return n, err
}

func NewRouter(cfg Config) *chi.Mux {
	r := chi.NewRouter()
	r.Use(requestLogger(visitorCounter()))
	r.Use(startup.NudgeWatcher, versionHeader) // in this order: a nudge can change the index
	h := &handler{cfg: cfg}

	r.Route("/api/pfsrd2", func(r chi.Router) {
		r.With(limitQuery).Get("/search", h.search)
		r.With(limitQuery).Get("/search/suggest", h.suggest)
		r.With(limitQuery).Get("/search/suggest/unified", h.suggestUnified)
		r.Get("/search/facets", h.facets)
		r.With(limitQuery).Get("/search/traits", h.suggestTraits)
		r.Get("/types", h.types)
		r.Get("/sources", h.sources)
		r.Get("/skills", h.skills)
		r.Get("/entries/by-aonid/{gameObj}/{aonid}", h.getEntriesByAonID)
		r.Get("/entries/{gameID}", h.getEntry)
		r.Get("/entries/{gameID}/full", h.getEntryFull)
		r.Get("/entries/{gameID}/eligible", h.getEntryEligible)
		r.Get("/entries/{itemGameID}/apply/{effectGameID}", h.applyToItem)
		// POST chains onto the in-progress item in the body (stacking several
		// modifications); GET always starts from the base S3 item.
		r.Post("/entries/{itemGameID}/apply/{effectGameID}", h.applyToItemPost)
		r.Get("/db/status", h.dbStatus)
		if cfg.LocalRoutes {
			r.Post("/db/refresh", h.dbRefresh)
			r.Post("/defects", h.reportDefect)
		}

		// Template application
		r.Get("/templates/{monsterGameID}/apply/{templateGameID}", h.applyTemplateByID)
		r.Post("/templates/apply", h.applyTemplateInline)
		r.Get("/creatures/{gameID}/resolved", h.resolvedCreature)
		r.Get("/openapi.yaml", serveSpec)
		r.Post("/resolve", h.resolveRefs)

		// /{type} — paginated list
		// /{type}/{schema_version}/{book}/{filename} — full JSON from S3
		r.With(limitQuery).Get("/{type}", h.listType)
		r.Get("/{type}/{schemaVersion}/{book}/{filename}", h.getFullJSON)
	})

	return r
}

type handler struct {
	cfg Config
}

// ---------------------------------------------------------------------------
// GET /search
// ---------------------------------------------------------------------------

func (h *handler) search(w http.ResponseWriter, r *http.Request) {
	affliction, err := queryFlag(r, "affliction")
	if err != nil {
		jsonError(w, err.Error(), http.StatusBadRequest)
		return
	}
	appliesAsTemplate, err := queryFlag(r, "applies_as_template")
	if err != nil {
		jsonError(w, err.Error(), http.StatusBadRequest)
		return
	}
	priceMin, err := queryCopper(r, "price_min")
	if err != nil {
		jsonError(w, err.Error(), http.StatusBadRequest)
		return
	}
	priceMax, err := queryCopper(r, "price_max")
	if err != nil {
		jsonError(w, err.Error(), http.StatusBadRequest)
		return
	}
	var sortByPrice string
	switch r.URL.Query().Get("sort") {
	case "":
	case "price":
		sortByPrice = "asc"
	case "-price":
		sortByPrice = "desc"
	default:
		jsonError(w, `sort must be "price" or "-price"`, http.StatusBadRequest)
		return
	}
	tradition, ok := queryTradition(w, r)
	if !ok {
		return
	}
	levelMin, minErr := queryLevel(r, "level_min")
	levelMax, maxErr := queryLevel(r, "level_max")
	pairs, pairsErr := queryPairs(r)
	if err := cmp.Or(minErr, maxErr, pairsErr); err != nil {
		jsonError(w, err.Error(), http.StatusBadRequest)
		return
	}
	p := db.SearchParams{
		Q:            r.URL.Query().Get("q"),
		Types:        r.URL.Query()["type"],
		Level:        r.URL.Query().Get("level"),
		LevelMin:     levelMin,
		LevelMax:     levelMax,
		Source:       r.URL.Query().Get("source"),
		Edition:      r.URL.Query().Get("edition"),
		Traits:       r.URL.Query().Get("traits"),
		Category:     r.URL.Query().Get("category"),
		Subcategory:  r.URL.Query().Get("subcategory"),
		Complexity:   r.URL.Query().Get("complexity"),
		Tradition:    tradition,
		Affliction:   affliction,
		PriceMinCp:   priceMin,
		PriceMaxCp:   priceMax,
		SortByPrice:  sortByPrice,
		Limit:        queryInt(r, "limit", 20),
		Offset:       queryInt(r, "offset", 0),
		ApplicableTo: r.URL.Query().Get("applicable_to"),

		AppliesAsTemplate: appliesAsTemplate,
	}
	if pairs {
		h.searchPairs(w, r, p)
		return
	}
	result, err := db.Search(r.Context(), db.Global(), p)
	if err != nil {
		internalError(w, r, "handler", err)
		return
	}
	jsonOK(w, result)
}

func (h *handler) searchPairs(w http.ResponseWriter, r *http.Request, p db.SearchParams) {
	result, err := db.SearchPairs(r.Context(), db.Global(), p, r.URL.Query()["counts"])
	if errors.Is(err, db.ErrNoPairs) {
		jsonError(w, err.Error(), http.StatusServiceUnavailable)
		return
	}
	if err != nil {
		internalError(w, r, "search pairs", err)
		return
	}
	jsonOK(w, result)
}

const maxPairsLimit = 100

func queryPairs(r *http.Request) (bool, error) {
	pairs, err := queryFlag(r, "pairs")
	if err != nil {
		return false, err
	}
	q := r.URL.Query()
	if !pairs {
		if q.Has("counts") {
			return false, errors.New("counts needs pairs=true")
		}
		return false, nil
	}
	for _, key := range []string{"edition", "applicable_to"} {
		if q.Get(key) != "" {
			return false, fmt.Errorf("%s doesn't go with pairs: a pair is both editions", key)
		}
	}
	if queryInt(r, "limit", 0) > maxPairsLimit {
		return false, fmt.Errorf("limit must be at most %d with pairs", maxPairsLimit)
	}
	return true, checkCounts(q["counts"])
}

func checkCounts(groups []string) error {
	if groups == nil {
		return nil
	}
	types := strings.Split(strings.Join(groups, ","), ",")
	slices.Sort(types)
	if n := len(types); types[0] == "" || len(slices.Compact(types)) < n {
		return errors.New("each counts must be a comma-separated list of types, and no type may be in it twice or in two of them")
	}
	return nil
}

// ---------------------------------------------------------------------------
// GET /search/suggest
// ---------------------------------------------------------------------------

func (h *handler) suggest(w http.ResponseWriter, r *http.Request) {
	tradition, ok := queryTradition(w, r)
	if !ok {
		return
	}
	q := r.URL.Query().Get("q")
	if len(q) == 0 {
		jsonOK(w, []db.Suggestion{})
		return
	}
	p := db.SuggestParams{
		Q:           q,
		Types:       r.URL.Query()["type"],
		Version:     r.URL.Query().Get("version"),
		Traits:      r.URL.Query().Get("traits"),
		Category:    r.URL.Query().Get("category"),
		Subcategory: r.URL.Query().Get("subcategory"),
		Complexity:  r.URL.Query().Get("complexity"),
		Tradition:   tradition,
		LevelMin:    r.URL.Query().Get("level_min"),
		LevelMax:    r.URL.Query().Get("level_max"),
		Limit:       queryInt(r, "limit", 15),
	}
	results, err := db.Suggest(r.Context(), db.Global(), p)
	if err != nil {
		internalError(w, r, "handler", err)
		return
	}
	jsonOK(w, results)
}

// ---------------------------------------------------------------------------
// GET /search/suggest/unified
// ---------------------------------------------------------------------------

func (h *handler) suggestUnified(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query().Get("q")
	traits := r.URL.Query().Get("traits")
	category := r.URL.Query().Get("category")
	subcategory := r.URL.Query().Get("subcategory")
	complexity := r.URL.Query().Get("complexity")
	levelMin := r.URL.Query().Get("level_min")
	levelMax := r.URL.Query().Get("level_max")
	affliction, err := queryFlag(r, "affliction")
	if err != nil {
		jsonError(w, err.Error(), http.StatusBadRequest)
		return
	}
	tradition, ok := queryTradition(w, r)
	if !ok {
		return
	}
	// Empty query with no filter → nothing. Any filter (trait/category/subcategory/
	// complexity, tradition or level) makes it a filter-only browse (the picker lists matches
	// without typing).
	if len(q) == 0 && traits == "" && category == "" && subcategory == "" && complexity == "" && levelMin == "" && levelMax == "" && tradition == "" && !affliction {
		jsonOK(w, []db.UnifiedSuggestion{})
		return
	}
	p := db.UnifiedSuggestParams{
		Q:           q,
		Types:       r.URL.Query()["type"],
		Version:     r.URL.Query().Get("version"),
		Traits:      traits,
		Category:    category,
		Subcategory: subcategory,
		Complexity:  complexity,
		Tradition:   tradition,
		Affliction:  affliction,
		LevelMin:    levelMin,
		LevelMax:    levelMax,
		Limit:       queryInt(r, "limit", 15),
	}
	results, err := db.SuggestUnified(r.Context(), db.Global(), p)
	if err != nil {
		internalError(w, r, "handler", err)
		return
	}
	jsonOK(w, results)
}

// ---------------------------------------------------------------------------
// GET /search/facets — distinct item categories -> subcategories (for the
// cascading category/subcategory filter dropdowns). Optional ?type= (repeatable).
// ---------------------------------------------------------------------------

func (h *handler) facets(w http.ResponseWriter, r *http.Request) {
	categories, err := db.Facets(r.Context(), db.Global(), r.URL.Query()["type"])
	if err != nil {
		internalError(w, r, "handler", err)
		return
	}
	jsonOK(w, map[string]any{"categories": categories})
}

// ---------------------------------------------------------------------------
// GET /search/traits — co-occurring trait typeahead for the filter chips.
// ?q= prefix, ?type= (repeatable) content types, ?trait= (repeatable) already-
// selected chips (results are narrowed to traits that co-occur with all of them).
// ---------------------------------------------------------------------------

func (h *handler) suggestTraits(w http.ResponseWriter, r *http.Request) {
	traits, err := db.SuggestTraits(r.Context(), db.Global(), db.TraitSuggestParams{
		Q:           r.URL.Query().Get("q"),
		Types:       r.URL.Query()["type"],
		Selected:    r.URL.Query()["trait"],
		Category:    r.URL.Query().Get("category"),
		Subcategory: r.URL.Query().Get("subcategory"),
		Limit:       queryInt(r, "limit", 50),
	})
	if err != nil {
		internalError(w, r, "handler", err)
		return
	}
	jsonOK(w, traits)
}

// ---------------------------------------------------------------------------
// GET /types
// ---------------------------------------------------------------------------

func (h *handler) types(w http.ResponseWriter, r *http.Request) {
	types, err := db.Types(r.Context(), db.Global())
	if err != nil {
		internalError(w, r, "handler", err)
		return
	}
	jsonOK(w, types)
}

// GET /skills — the standard character skills (name + key ability) for the encounter
// builder's skill-check picker. Excludes Kingmaker kingdom skills.
func (h *handler) skills(w http.ResponseWriter, r *http.Request) {
	skills, err := db.Skills(r.Context(), db.Global())
	if err != nil {
		internalError(w, r, "handler", err)
		return
	}
	jsonOK(w, skills)
}

// ---------------------------------------------------------------------------
// GET /sources
// ---------------------------------------------------------------------------

func (h *handler) sources(w http.ResponseWriter, r *http.Request) {
	sources, err := db.Sources(r.Context(), db.Global())
	if err != nil {
		internalError(w, r, "handler", err)
		return
	}
	jsonOK(w, sources)
}

// ---------------------------------------------------------------------------
// GET /{type}
// ---------------------------------------------------------------------------

func (h *handler) listType(w http.ResponseWriter, r *http.Request) {
	p := db.ListParams{
		Type:         urlParam(r, "type"),
		Source:       r.URL.Query().Get("source"),
		Edition:      r.URL.Query().Get("edition"),
		Level:        r.URL.Query().Get("level"),
		Limit:        queryInt(r, "limit", 20),
		Offset:       queryInt(r, "offset", 0),
		ApplicableTo: r.URL.Query().Get("applicable_to"),
	}
	result, err := db.List(r.Context(), db.Global(), p)
	if err != nil {
		internalError(w, r, "handler", err)
		return
	}
	jsonOK(w, result)
}

// ---------------------------------------------------------------------------
// GET /{type}/{schema_version}/{book}/{filename}
// ---------------------------------------------------------------------------

// unservedTypes are kept in S3 but not served (blog_images: until each image is
// linked to its entry, epic ntq8). The indexer leaves them out of the DB; this
// covers the one route that reads S3 by path — 22 blog keys fit its 4 segments.
var unservedTypes = map[string]bool{"blog_images": true}

func (h *handler) getFullJSON(w http.ResponseWriter, r *http.Request) {
	typeName := urlParam(r, "type")
	if unservedTypes[typeName] {
		jsonError(w, "not found", http.StatusNotFound)
		return
	}
	schemaVersion := urlParam(r, "schemaVersion")
	book := urlParam(r, "book")
	filename := urlParam(r, "filename")
	key := strings.Join([]string{"json", typeName, schemaVersion, book, filename}, "/")

	body, err := h.cfg.S3Client.GetObjectBytes(r.Context(), key)
	if err != nil {
		if isNotFound(err) {
			jsonError(w, "not found", http.StatusNotFound)
			return
		}
		internalError(w, r, "handler", err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	if _, err := w.Write(body); err != nil {
		slog.ErrorContext(r.Context(), "failed to write response", "key", key, "err", err)
	}
}

// ---------------------------------------------------------------------------
// GET /entries/{gameID}
// ---------------------------------------------------------------------------

func (h *handler) getEntry(w http.ResponseWriter, r *http.Request) {
	entry := pathEntry(w, r, "gameID", "not found")
	if entry == nil {
		return
	}
	// Include available versions (log but don't fail if lookup errors)
	versions, err := db.GetVersions(r.Context(), db.Global(), entry)
	if err != nil {
		slog.WarnContext(r.Context(), "failed to fetch entry versions", "game_id", entry.GameID, "err", err)
	}
	jsonOK(w, map[string]any{
		"entry":    entry,
		"versions": versions,
	})
}

// ---------------------------------------------------------------------------
// GET /entries/by-aonid/{gameObj}/{aonid} — resolve a stat-block link
// ---------------------------------------------------------------------------

func (h *handler) getEntriesByAonID(w http.ResponseWriter, r *http.Request) {
	aonid, err := strconv.ParseInt(urlParam(r, "aonid"), 10, 64)
	if err != nil {
		jsonError(w, "aonid must be an integer", http.StatusBadRequest)
		return
	}
	entries, err := db.GetByAonID(r.Context(), db.Global(), urlParam(r, "gameObj"), aonid)
	if err != nil {
		internalError(w, r, "handler", err)
		return
	}
	if len(entries) == 0 {
		jsonError(w, "not found", http.StatusNotFound)
		return
	}
	matches := make([]map[string]any, len(entries))
	for i := range entries {
		versions, err := db.GetVersions(r.Context(), db.Global(), &entries[i])
		if err != nil {
			slog.WarnContext(r.Context(), "failed to fetch entry versions", "game_id", entries[i].GameID, "err", err)
		}
		matches[i] = map[string]any{"entry": &entries[i], "versions": versions}
	}
	if len(matches) == 1 {
		jsonOK(w, matches[0])
		return
	}
	jsonOK(w, map[string]any{"matches": matches})
}

// ---------------------------------------------------------------------------
// GET /entries/{gameID}/eligible — "what can I apply to this item?"
// ---------------------------------------------------------------------------

func (h *handler) getEntryEligible(w http.ResponseWriter, r *http.Request) {
	entry := pathEntry(w, r, "gameID", "not found")
	if entry == nil {
		return
	}
	facts, err := eligibility.FactsFor(entry.Type, entry.Name, entry.Attrs)
	if err != nil {
		internalError(w, r, "handler", err)
		return
	}
	edition := ""
	if entry.Edition != nil {
		edition = *entry.Edition
	}

	resp := eligibility.Response{
		Item:      eligibility.ItemRef{EntryID: entry.EntryID, GameID: entry.GameID, Name: entry.Name, Type: entry.Type, Host: facts.Host},
		Runes:     eligibility.RuneGroups{Fundamental: []eligibility.RuneCandidate{}, Property: []eligibility.RuneCandidate{}},
		Materials: []eligibility.MaterialCandidate{},
		Spells:    eligibility.SpellsFor(entry.Attrs),
	}

	// Runes + materials only apply to a weapon/armor/shield host; a non-host item
	// (e.g. a consumable, or a rune itself) still returns its spell slots if any.
	if facts.Host != "" {
		runes, err := db.EquipmentByAttr(r.Context(), db.Global(), "$.rune_host", facts.Host, edition)
		if err != nil {
			internalError(w, r, "handler", err)
			return
		}
		resp.Runes = eligibility.BuildRunes(toCandidates(runes), facts)

		mats, err := db.EquipmentByAttr(r.Context(), db.Global(), "$.material_use_host", facts.Host, edition)
		if err != nil {
			internalError(w, r, "handler", err)
			return
		}
		resp.Materials = eligibility.BuildMaterials(toCandidates(mats))
	}

	jsonOK(w, resp)
}

// applyToItem applies a rune, material, or spell (effectGameID) to an item
// (itemGameID) and returns the modified item. Every apply is boundary-checked
// against the eligibility rules — an ineligible apply is refused (409), so the API
// is the authority. Runes reuse the template engine (patches); materials/spells are
// direct state changes. GET /entries/{itemGameID}/apply/{effectGameID}?grade=<level>
// starts from the base S3 item; the POST form (applyToItemPost) chains onto an
// in-progress item supplied in the body.
func (h *handler) applyToItem(w http.ResponseWriter, r *http.Request) {
	itemEntry, effectEntry, ok := h.loadApplyEntries(w, r)
	if !ok {
		return
	}
	itemDoc, err := h.fetchDoc(r, itemEntry.S3Key)
	if err != nil {
		jsonError(w, err.Error(), http.StatusBadGateway)
		return
	}
	h.dispatchApply(w, r, itemDoc, itemEntry, effectEntry)
}

// applyToItemPost chains a modification onto the in-progress item in the request
// body (so a customize panel can stack potency + striking + property runes +
// material). Eligibility facts still come from the base item's index entry keyed by
// {itemGameID} — a rune doesn't change the item's weapon_type/host.
func (h *handler) applyToItemPost(w http.ResponseWriter, r *http.Request) {
	itemEntry, effectEntry, ok := h.loadApplyEntries(w, r)
	if !ok {
		return
	}
	// An item doc is small; cap the body so a runaway/hostile payload can't be read
	// unbounded into memory (an oversized body then fails the decode → 400).
	var itemDoc map[string]any
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxBodyBytes)).Decode(&itemDoc); err != nil {
		jsonError(w, "invalid item body: "+err.Error(), http.StatusBadRequest)
		return
	}
	if itemDoc == nil {
		jsonError(w, "item body required", http.StatusBadRequest)
		return
	}
	h.dispatchApply(w, r, itemDoc, itemEntry, effectEntry)
}

// loadApplyEntries resolves the item + effect index entries shared by both apply
// forms; it writes the 404/410/500 response and returns ok=false on failure.
func (h *handler) loadApplyEntries(w http.ResponseWriter, r *http.Request) (item, effect *db.Entry, ok bool) {
	item = pathEntry(w, r, "itemGameID", "not found")
	if item == nil {
		return nil, nil, false
	}
	effect, err := findEntry(r, urlParam(r, "effectGameID"), "")
	if !entryFound(w, r, effect, err, "not found") {
		return nil, nil, false
	}
	return item, effect, true
}

// dispatchApply applies the effect to itemDoc and writes the uniform result. itemDoc
// is the base S3 item (GET) or the in-progress item from the body (POST).
func (h *handler) dispatchApply(w http.ResponseWriter, r *http.Request, itemDoc map[string]any, itemEntry, effectEntry *db.Entry) {
	facts, err := eligibility.FactsFor(itemEntry.Type, itemEntry.Name, itemEntry.Attrs)
	if err != nil {
		internalError(w, r, "handler", err)
		return
	}

	switch itemapply.KindOf(effectEntry.Type, effectEntry.Attrs) {
	case itemapply.KindRune:
		h.applyRune(w, r, itemDoc, itemEntry, effectEntry, facts)
	case itemapply.KindMaterial:
		q := r.URL.Query()
		pick := itemapply.MaterialPick{Grade: q.Get("grade"), Form: q.Get("form")}
		switch q.Get("price") {
		case "", "add":
		case "replace":
			pick.Replace = true
		default:
			jsonError(w, "price must be add or replace", http.StatusBadRequest)
			return
		}
		h.applyMutation(w, r, itemDoc, "material", effectEntry, func() error {
			return itemapply.ApplyMaterial(itemDoc, entryRef(effectEntry), effectEntry.Attrs, facts, pick)
		})
	case itemapply.KindSpell:
		h.applySpell(w, r, itemDoc, itemEntry, effectEntry)
	default:
		jsonError(w, "effect is not a rune, material, or spell", http.StatusBadRequest)
	}
}

func (h *handler) applySpell(w http.ResponseWriter, r *http.Request, itemDoc map[string]any, holder, spell *db.Entry) {
	rank, spellType, err := spellRankAndType(spell)
	if err != nil {
		internalError(w, r, "handler", err)
		return
	}
	castRank := 0
	if v := r.URL.Query().Get("rank"); v != "" {
		if castRank, err = strconv.Atoi(v); err != nil || castRank < 1 {
			jsonError(w, "rank must be a whole number, 1 or higher", http.StatusBadRequest)
			return
		}
	}
	h.applyMutation(w, r, itemDoc, "spell", spell, func() error {
		if err := itemapply.ApplySpell(itemDoc, holder.Attrs, spell.Name,
			int64Deref(spell.AonID), rank, castRank, spellType); err != nil {
			return err
		}
		return itemapply.TakeSpellRarity(itemDoc, holder.Attrs, spell.Attrs)
	})
}

func entryRef(e *db.Entry) itemapply.Ref {
	return itemapply.Ref{Name: e.Name, AonID: e.AonID, GameID: e.GameID, EntryID: e.EntryID}
}

func (h *handler) applyRune(w http.ResponseWriter, r *http.Request, itemDoc map[string]any, host, rune *db.Entry, facts eligibility.ItemFacts) {
	// Boundary: the rune must be eligible for this item (the API is the authority).
	if err := itemapply.CheckRuneBoundary(rune.Attrs, facts); err != nil {
		itemApplyError(w, r, err, rune)
		return
	}
	// The item must take a rune record; refuse a malformed (POST) body up front,
	// before the engine runs.
	if err := itemapply.CheckRunesTarget(itemDoc); err != nil {
		itemApplyError(w, r, err, rune)
		return
	}
	choices, err := itemapply.ParseChoices(r.URL.Query().Get("choices"))
	if err != nil {
		jsonError(w, err.Error(), http.StatusBadRequest)
		return
	}
	runeDoc, err := h.fetchDoc(r, rune.S3Key)
	if err != nil {
		jsonError(w, err.Error(), http.StatusBadGateway)
		return
	}
	grade, _ := strconv.Atoi(r.URL.Query().Get("grade"))
	effects, label, err := itemapply.RuneVariantEffects(runeDoc, grade)
	if err != nil {
		jsonError(w, err.Error(), http.StatusUnprocessableEntity)
		return
	}
	if label == "" {
		label = rune.Name
	}
	// Recorded first: a rune etched again takes its earlier damage off before it adds
	// its own. Each patch group is diffed from the item as the one before left it.
	patches, err := diffing(itemDoc, "rune", label, func() error {
		return itemapply.AppendRune(itemDoc, runeDoc, grade, entryRef(rune), choices, *cmp.Or(host.Level, new(int)))
	})
	if err != nil {
		internalError(w, r, "handler", err)
		return
	}
	item, changed, skipped, err := runRuneEngine(itemDoc, effects, label)
	if err != nil {
		itemApplyError(w, r, fmt.Errorf("%w: %w", itemapply.ErrBadItem, err), rune)
		return
	}
	if err := credit(item, runeDoc, false); err != nil {
		itemApplyError(w, r, err, rune)
		return
	}
	writeApplyResult(w, item, label, append(patches, changed...), skipped)
}

// runRuneEngine applies a rune's structured effects, most of them through the template
// engine. A property rune whose mechanics are prose has none: the item is returned as
// is. The returned patches start from itemDoc as given; skipped tells what an effect
// found nothing to add to.
func runRuneEngine(itemDoc map[string]any, effects []template.Effect, label string) (item map[string]any, patches []template.PatchGroup, skipped []string, err error) {
	// Add the rune's damage, then seed the modifier arrays the rune targets so the
	// engine appends rather than no-op'ing on a base item that carries no modifier list.
	// This also drops an item bonus the rune supersedes; that is diffed here, as the
	// engine's patches start from the pruned item.
	seeded, err := diffing(itemDoc, "rune", label, func() error {
		effects, skipped = itemapply.AddItems(itemDoc, effects)
		itemapply.EnsureModifierTargets(itemDoc, effects)
		return nil
	})
	if err != nil || len(effects) == 0 {
		return itemDoc, seeded, skipped, err
	}
	resp, err := template.Apply(itemDoc, itemapply.AsTemplate(effects, label))
	if err != nil {
		return nil, nil, nil, err
	}
	return resp.Creature, append(seeded, resp.PatchDoc.AppliedPatches...), skipped, nil
}

// diffing runs change on doc and returns the patch from doc before to after it.
func diffing(doc map[string]any, category, label string, change func() error) ([]template.PatchGroup, error) {
	before, _ := json.Marshal(doc)
	if err := change(); err != nil {
		return nil, err
	}
	after, _ := json.Marshal(doc)
	return template.DiffPatch(before, after, category, label)
}

// applyMutation runs a non-engine apply (material/spell), diffs the item before/after
// into the same patch shape a rune apply returns, and writes the uniform response.
func (h *handler) applyMutation(w http.ResponseWriter, r *http.Request, itemDoc map[string]any, category string, effect *db.Entry, apply func() error) {
	before, _ := json.Marshal(itemDoc)
	if err := apply(); err != nil {
		itemApplyError(w, r, err, effect)
		return
	}
	after, _ := json.Marshal(itemDoc)
	patches, err := template.DiffPatch(before, after, category, effect.Name)
	if err != nil {
		slog.Error("applyMutation: diff", "err", err)
		jsonError(w, "internal error", http.StatusInternalServerError)
		return
	}
	writeApplyResult(w, itemDoc, effect.Name, patches, nil)
}

// writeApplyResult is the single item-apply contract for all effect kinds:
// {item: resolved doc, applied: label, patches: RFC 6902 groups}, plus skipped when
// part of the effect found nothing to change.
func writeApplyResult(w http.ResponseWriter, item map[string]any, applied string, patches []template.PatchGroup, skipped []string) {
	if patches == nil {
		patches = []template.PatchGroup{}
	}
	result := map[string]any{"item": item, "applied": applied, "patches": patches}
	if len(skipped) > 0 {
		result["skipped"] = skipped
	}
	jsonOK(w, result)
}

// itemApplyError answers 409 for an effect the item can't take, and 400 for a posted
// item that is malformed. Anything else, a stored item included, is a fault in our data.
// The caller's item can be quoted in the error, so that log names only the effect.
func itemApplyError(w http.ResponseWriter, r *http.Request, err error, effect *db.Entry) {
	switch {
	case errors.Is(err, itemapply.ErrIneligible):
		jsonError(w, err.Error(), http.StatusConflict)
	case errors.Is(err, itemapply.ErrBadItem) && r.Method == http.MethodPost:
		slog.WarnContext(r.Context(), "item apply refused", "effect", cmp.Or(effect.EntryID, effect.GameID))
		jsonError(w, err.Error(), http.StatusBadRequest)
	default:
		internalError(w, r, "item apply", err)
	}
}

// fetchDoc pulls an entry's JSON from S3 and unmarshals it to a map. The cause of
// a failure is logged; the error returned is safe to send to the caller.
func (h *handler) fetchDoc(r *http.Request, s3Key string) (map[string]any, error) {
	body, err := h.cfg.S3Client.GetObjectBytes(r.Context(), s3Key)
	var doc map[string]any
	if err == nil {
		err = json.Unmarshal(body, &doc)
	}
	if err != nil {
		slog.ErrorContext(r.Context(), "fetchDoc", "key", s3Key, "err", err)
		return nil, errors.New("entry data unavailable")
	}
	return doc, nil
}

// spellRankAndType reads a spell entry's rank (its level) and its spell_type: "spell",
// "focus" or "cantrip".
func spellRankAndType(e *db.Entry) (int, string, error) {
	rank := 0
	if e.Level != nil {
		rank = *e.Level
	}
	var a struct {
		Type string `json:"spell_type"`
	}
	if len(e.Attrs) > 0 {
		if err := json.Unmarshal(e.Attrs, &a); err != nil {
			return 0, "", fmt.Errorf("spell %s has malformed attrs: %w", e.Name, err)
		}
	}
	return rank, a.Type, nil
}

func int64Deref(p *int64) int {
	if p == nil {
		return 0
	}
	return int(*p)
}

func toCandidates(entries []db.Entry) []eligibility.Candidate {
	out := make([]eligibility.Candidate, len(entries))
	for i, e := range entries {
		out[i] = eligibility.Candidate{EntryID: e.EntryID, GameID: e.GameID, Name: e.Name, Attrs: e.Attrs}
	}
	return out
}

// ---------------------------------------------------------------------------
// GET /entries/{gameID}/full
// ---------------------------------------------------------------------------

func (h *handler) getEntryFull(w http.ResponseWriter, r *http.Request) {
	entry := pathEntry(w, r, "gameID", "not found")
	if entry == nil {
		return
	}

	s3Key, err := versionedKey(w, r, entry, "version", r.URL.Query().Get("version"))
	if err != nil {
		internalError(w, r, "handler", err)
		return
	}

	body, err := h.cfg.S3Client.GetObjectBytes(r.Context(), s3Key)
	if err != nil {
		if isNotFound(err) {
			jsonError(w, "not found in S3", http.StatusNotFound)
			return
		}
		internalError(w, r, "handler", err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	if _, err := w.Write(body); err != nil {
		slog.ErrorContext(r.Context(), "failed to write response", "s3_key", s3Key, "err", err)
	}
}

// ---------------------------------------------------------------------------
// GET /db/status
// ---------------------------------------------------------------------------

// codeCommit is the git commit Go stamped this build with; empty in tests and builds outside a checkout.
var codeCommit = func() string {
	info, _ := debug.ReadBuildInfo()
	return revision(info)
}()

func revision(info *debug.BuildInfo) string {
	if info == nil {
		return ""
	}
	for _, s := range info.Settings {
		if s.Key == "vcs.revision" {
			return s.Value
		}
	}
	return ""
}

// versionHeader names the index and code that answer. Running copies change one by
// one, so a caller that caches results can't take them from another reply's /db/status.
func versionHeader(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if etag := startup.Status().LocalEtag; etag != "" && codeCommit != "" {
			w.Header().Set("X-Rules-Version", strings.Trim(etag, `"`)+"-"+codeCommit)
		}
		next.ServeHTTP(w, r)
	})
}

func (h *handler) dbStatus(w http.ResponseWriter, r *http.Request) {
	status := startup.Status()
	if step, _, found := strings.Cut(status.LastError, ": "); found && !h.cfg.LocalRoutes {
		// The rest is a raw S3 error, and this route is public. The watcher logs it.
		status.LastError = step + " failed"
	}
	jsonOK(w, struct {
		startup.DBStatus
		Code string `json:"code,omitempty"`
	}{status, codeCommit})
}

// ---------------------------------------------------------------------------
// POST /db/refresh
// ---------------------------------------------------------------------------

func (h *handler) dbRefresh(w http.ResponseWriter, r *http.Request) {
	if err := startup.ForceRefresh(r.Context()); err != nil {
		internalError(w, r, "handler", err)
		return
	}
	jsonOK(w, map[string]string{"status": "refreshed"})
}

// ---------------------------------------------------------------------------
// GET /templates/{monsterGameID}/apply/{templateGameID}
// ---------------------------------------------------------------------------

func (h *handler) applyTemplateByID(w http.ResponseWriter, r *http.Request) {
	monsterEntry := pathEntry(w, r, "monsterGameID", "monster not found")
	if monsterEntry == nil {
		return
	}

	monsterS3Key, err := versionedKey(w, r, monsterEntry, "monster_version", r.URL.Query().Get("monster_version"))
	if err != nil {
		internalError(w, r, "handler", err)
		return
	}
	creatureBytes, err := h.cfg.S3Client.GetObjectBytes(r.Context(), monsterS3Key)
	if err != nil {
		if isNotFound(err) {
			jsonError(w, "monster JSON not found in S3", http.StatusNotFound)
			return
		}
		internalError(w, r, "handler", err)
		return
	}
	var creature map[string]any
	if err := json.Unmarshal(creatureBytes, &creature); err != nil {
		jsonError(w, "invalid creature JSON", http.StatusInternalServerError)
		return
	}
	tmpl, err := h.fetchTemplateFromS3(w, r, urlParam(r, "templateGameID"), r.URL.Query().Get("template_version"), monsterEntry.Edition)
	if err != nil {
		return
	}

	resp, err := h.applyAndCredit(r.Context(), creature, tmpl, nil, jsengine.Finders{}, false)
	if err != nil {
		internalError(w, r, "handler", err)
		return
	}
	writeTemplateResult(w, resp)
}

// ---------------------------------------------------------------------------
// POST /templates/apply
// ---------------------------------------------------------------------------

func (h *handler) applyTemplateInline(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Creature        map[string]any             `json:"creature"`
		TemplateEntryID string                     `json:"template_entry_id,omitempty"`
		TemplateGameID  string                     `json:"template_game_id,omitempty"`
		TemplateVer     string                     `json:"template_version,omitempty"`
		Template        *template.TemplateJSON     `json:"template,omitempty"`
		Selections      []template.SelectionChoice `json:"selections,omitempty"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxBodyBytes)).Decode(&body); err != nil {
		jsonError(w, "invalid request body", http.StatusBadRequest)
		return
	}
	if body.Creature == nil {
		jsonError(w, "creature is required", http.StatusBadRequest)
		return
	}

	var tmpl template.TemplateJSON

	if body.Template != nil {
		tmpl = *body.Template
		if err := checkTemplateShape(tmpl); err != nil {
			jsonError(w, err.Error(), http.StatusBadRequest)
			return
		}
	} else if id := pickID(r, body.TemplateEntryID, body.TemplateGameID); id != "" {
		fetched, err := h.fetchTemplateFromS3(w, r, id, body.TemplateVer, swapEdition(body.Creature, id, body.TemplateEntryID))
		if err != nil {
			return
		}
		tmpl = fetched
	} else {
		jsonError(w, "template, template_entry_id or template_game_id is required", http.StatusBadRequest)
		return
	}

	resp, err := h.applyAndCredit(r.Context(), body.Creature, tmpl, body.Selections, jsengine.Finders{Spell: h.spellFinder(r), Record: h.recordFinder(w, r)}, body.Template != nil)
	if err != nil {
		applyError(w, r, err, body.Template != nil)
		return
	}
	writeTemplateResult(w, resp)
}

// checkTemplateShape refuses a caller's template that would break the JS engine instead of being refused by it: a null
// change or effect, an effect with no target (a select needs none), or a replace with no value.
func checkTemplateShape(tmpl template.TemplateJSON) error {
	type rules struct {
		Changes []*struct {
			Effects []*effectShape `json:"effects"`
		} `json:"changes"`
	}
	var doc struct {
		Template rules `json:"monster_template"`
		Family   rules `json:"monster_family"`
	}
	if err := json.Unmarshal(tmpl.Raw, &doc); err != nil {
		return fmt.Errorf("invalid template: %w", err)
	}
	for i, c := range append(doc.Template.Changes, doc.Family.Changes...) {
		if c == nil {
			return fmt.Errorf("invalid template: change %d is null", i)
		}
		for j, e := range c.Effects {
			if hole := e.hole(); hole != "" {
				return fmt.Errorf("invalid template: change %d, effect %d %s", i, j, hole)
			}
		}
	}
	return nil
}

type effectShape struct {
	Operation string          `json:"operation"`
	Target    string          `json:"target"`
	Value     json.RawMessage `json:"value"`
	ValueFrom string          `json:"value_from"`
}

// hole says what the effect lacks, or "".
func (e *effectShape) hole() string {
	switch {
	case e == nil:
		return "is null"
	case e.Target == "" && e.Operation != "select":
		return "has no target"
	case e.Operation == "replace" && e.Value == nil && e.ValueFrom == "":
		return "has no value"
	}
	return ""
}

// applyError answers 400 for a bad selection, for a creature that can't take a credit, and for a template of the caller's own that can't be applied.
func applyError(w http.ResponseWriter, r *http.Request, err error, callersTemplate bool) {
	if errors.Is(err, template.ErrBadSelection) || errors.Is(err, errOtherLicences) || callersTemplate && !errors.Is(err, errOurs) {
		// Monster Lab sends options out of our own entries, so this can be a fault in our data.
		// The error can quote what a person typed, so the caller gets it and the log doesn't (wyng6).
		slog.WarnContext(r.Context(), "template apply refused", "reason", jsengine.Reason(err))
		jsonError(w, err.Error(), http.StatusBadRequest)
		return
	}
	slog.ErrorContext(r.Context(), "template apply failed", "reason", jsengine.Reason(err))
	jsonError(w, "internal error", http.StatusInternalServerError)
}

// pickID returns the id to look an entry up by: its entry_id, or its game_id when
// there is no live entry with that entry_id.
func pickID(r *http.Request, entryID, gameID string) string {
	if entryID == "" || gameID == "" {
		return cmp.Or(entryID, gameID)
	}
	e, err := db.GetEntry(r.Context(), db.Global(), entryID, "")
	if errors.Is(err, db.ErrGone) || (e == nil && err == nil) {
		return gameID
	}
	return entryID
}

// spellFinder loads the replacement spells that spell-swap selections name.
func (h *handler) spellFinder(r *http.Request) jsengine.SpellFinder {
	return func(ctx context.Context, id string) (map[string]any, error) {
		doc, err := h.loadSpell(r.WithContext(ctx), id)
		if err != nil {
			slog.ErrorContext(ctx, "spell lookup", "err", err) // ours, so its text is safe; applyError drops it
			return nil, fmt.Errorf("%w: %w", errOurs, err)
		}
		return doc, nil
	}
}

func (h *handler) loadSpell(r *http.Request, id string) (map[string]any, error) {
	entry, err := findEntry(r, id, "spells")
	var shared *db.SharedIDError // two spells, so the id doesn't say which
	if errors.Is(err, db.ErrGone) || errors.As(err, &shared) || (entry == nil && err == nil) {
		return nil, nil // both engines call it a bad selection
	}
	if err != nil {
		return nil, err
	}
	raw, err := h.cfg.S3Client.GetObjectBytes(r.Context(), entry.S3Key)
	if err != nil {
		return nil, err
	}
	var doc map[string]any
	err = json.Unmarshal(raw, &doc)
	return doc, err
}

func (h *handler) recordFinder(w http.ResponseWriter, r *http.Request) jsengine.RecordFinder {
	return func(ctx context.Context, ref jsengine.RecordRef) ([]json.RawMessage, error) {
		docs, err := h.loadRecords(w, r.WithContext(ctx), ref)
		if err != nil {
			slog.ErrorContext(ctx, "record lookup", "err", err)
			return nil, fmt.Errorf("%w: %w", errOurs, err)
		}
		return docs, nil
	}
}

func (h *handler) loadRecords(w http.ResponseWriter, r *http.Request, ref jsengine.RecordRef) ([]json.RawMessage, error) {
	keys, err := recordKeys(w, r, ref)
	if err != nil {
		return nil, err
	}
	docs := make([]json.RawMessage, len(keys))
	for i, key := range keys {
		if docs[i], err = h.cfg.S3Client.GetObjectBytes(r.Context(), key); err != nil {
			return nil, err
		}
	}
	return docs, nil
}

// recordKeys finds the S3 keys of what ref names: every match for a link, at most one for a deity.
func recordKeys(w http.ResponseWriter, r *http.Request, ref jsengine.RecordRef) ([]string, error) {
	if ref.GameObj != "" {
		entries, err := db.GetByAonID(r.Context(), db.Global(), ref.GameObj, ref.AonID)
		keys := make([]string, len(entries))
		for i, e := range entries {
			keys[i] = e.S3Key
		}
		return keys, err
	}
	entry, err := findEntry(r, pickID(r, ref.EntryID, ref.GameID), "deities")
	var shared *db.SharedIDError // two deities, so the id doesn't say which
	if errors.Is(err, db.ErrGone) || errors.As(err, &shared) || (entry == nil && err == nil) {
		return nil, nil // the engine calls it a bad selection
	}
	if err != nil {
		return nil, err
	}
	key, err := versionedKey(w, r, entry, "record_version", ref.Version)
	return []string{key}, err
}

// ---------------------------------------------------------------------------
// POST /defects — user-submitted defect report (wyrd pattern)
// ---------------------------------------------------------------------------

func (h *handler) reportDefect(w http.ResponseWriter, r *http.Request) {
	var report defects.Report
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&report); err != nil {
		jsonError(w, "invalid request body", http.StatusBadRequest)
		return
	}
	if err := report.Validate(); err != nil {
		jsonError(w, err.Error(), http.StatusBadRequest)
		return
	}
	client, err := defects.NewClient(r.Context())
	if err != nil {
		slog.ErrorContext(r.Context(), "defects client", "err", err)
		jsonError(w, "defect reporting is not configured", http.StatusServiceUnavailable)
		return
	}
	if err := client.Put(r.Context(), &report); err != nil {
		if errors.Is(err, defects.ErrBadReport) {
			jsonError(w, err.Error(), http.StatusBadRequest)
			return
		}
		slog.ErrorContext(r.Context(), "defect put", "err", err)
		jsonError(w, "failed to store defect", http.StatusInternalServerError)
		return
	}
	jsonOK(w, map[string]any{"id": report.ID, "status": report.Status})
}

// resolveTemplateEntry looks up a template by id, and if the creature has a
// different edition, tries to find its counterpart in that edition. Returns the
// best-match template entry.
func resolveTemplateEntry(r *http.Request, id string, creatureEdition *string) (*db.Entry, error) {
	tmplEntry, err := findEntry(r, id, "")
	if tmplEntry == nil || err != nil {
		return nil, err
	}
	if creatureEdition == nil || tmplEntry.Edition == nil || *creatureEdition == *tmplEntry.Edition {
		return tmplEntry, nil
	}
	alt, err := db.GetAlternate(r.Context(), db.Global(), tmplEntry, *creatureEdition)
	if alt != nil || err != nil {
		return alt, err
	}
	// No same-type alternate: the rules carrier may have changed TYPE
	// across editions (BotD vampire template <-> Monster Core vampire
	// family) — try the curated equivalents.
	equiv, err := db.GetEquivalent(r.Context(), db.Global(), tmplEntry, *creatureEdition)
	if equiv != nil || err != nil {
		return equiv, err
	}
	return tmplEntry, nil
}

// fetchTemplateFromS3 looks up a template by id (with edition resolution),
// fetches its JSON from S3, and returns the parsed template. On error it writes
// the HTTP response and returns a non-nil error so the caller can return.
func (h *handler) fetchTemplateFromS3(w http.ResponseWriter, r *http.Request, id, wantVersion string, creatureEdition *string) (template.TemplateJSON, error) {
	var tmpl template.TemplateJSON
	tmplEntry, err := resolveTemplateEntry(r, id, creatureEdition)
	if !entryFound(w, r, tmplEntry, err, "template not found") {
		return tmpl, fmt.Errorf("template not found: %s", id)
	}

	s3Key, err := versionedKey(w, r, tmplEntry, "template_version", wantVersion)
	if err != nil {
		internalError(w, r, "handler", err)
		return tmpl, err
	}

	tmplBytes, err := h.cfg.S3Client.GetObjectBytes(r.Context(), s3Key)
	if err != nil {
		if isNotFound(err) {
			jsonError(w, "template JSON not found in S3", http.StatusNotFound)
		} else {
			internalError(w, r, "handler", err)
		}
		return tmpl, err
	}
	if err := json.Unmarshal(tmplBytes, &tmpl); err != nil {
		jsonError(w, "invalid template JSON", http.StatusInternalServerError)
		return tmpl, err
	}
	return tmpl, nil
}

// swapEdition returns the edition to swap template id to: the creature's, or none
// when id is the entry_id the caller picked (jkgv).
func swapEdition(creature map[string]any, id, entryID string) *string {
	if id == entryID {
		return nil
	}
	return creatureEditionFromJSON(creature)
}

// creatureEditionFromJSON reads the "edition" field from an inline creature JSON.
func creatureEditionFromJSON(creature map[string]any) *string {
	if ed, ok := creature["edition"].(string); ok {
		return &ed
	}
	return nil
}

// versionFallbackHeader names each version parameter that asked for a schema
// version the entry doesn't have, and the version served instead: "version=1.4".
const versionFallbackHeader = "X-Version-Fallback"

// versionedKey returns the S3 key of entry's want schema version. A version that
// doesn't exist gets the current one, reported in versionFallbackHeader under param.
func versionedKey(w http.ResponseWriter, r *http.Request, entry *db.Entry, param, want string) (string, error) {
	if want == "" || want == entry.CurrentSchemaVersion {
		return entry.S3Key, nil
	}
	versions, err := db.GetVersions(r.Context(), db.Global(), entry)
	if err != nil {
		return "", err
	}
	for _, v := range versions {
		if v.SchemaVersion == want {
			return v.S3Key, nil
		}
	}
	w.Header().Add(versionFallbackHeader, param+"="+entry.CurrentSchemaVersion)
	return entry.S3Key, nil
}

// ---------------------------------------------------------------------------
// GET /creatures/{gameID}/resolved?template=X&template=Y&version=1.3
// ---------------------------------------------------------------------------

// resolvedCreatureResponse is the server-authoritative summary of a creature
// with its templates applied (lets-roll ImportFromEb resolves max HP from it).
type resolvedCreatureResponse struct {
	EntryID     string             `json:"entry_id,omitempty"`
	GameID      string             `json:"game_id"`
	Version     string             `json:"version,omitempty"`
	Name        string             `json:"name"`
	DisplayName string             `json:"display_name"`
	Level       any                `json:"level"`
	MaxHealth   any                `json:"max_health"`
	Size        string             `json:"size,omitempty"`
	Edition     string             `json:"edition,omitempty"`
	Templates   []resolvedTemplate `json:"templates"`
}

type resolvedTemplate struct {
	EntryID string `json:"entry_id,omitempty"`
	GameID  string `json:"game_id"`
	Name    string `json:"name"`
}

// resolvedCreature applies the template query params, in order, to the base
// creature and returns its name, level and max HP. Templates apply with their
// default selections: a content_ref's modifications carry none.
func (h *handler) resolvedCreature(w http.ResponseWriter, r *http.Request) {
	if n := len(r.URL.Query()["template"]); n > maxResolvedTemplates {
		jsonError(w, fmt.Sprintf("at most %d templates", maxResolvedTemplates), http.StatusBadRequest)
		return
	}
	entry := pathEntry(w, r, "gameID", "creature not found: "+urlParam(r, "gameID"))
	if entry == nil {
		return
	}
	key, err := versionedKey(w, r, entry, "version", r.URL.Query().Get("version"))
	if err != nil {
		internalError(w, r, "resolved: creature versions", err)
		return
	}
	var creature map[string]any
	if status, err := h.fetchJSON(r, key, &creature); err != nil {
		jsonError(w, "creature JSON unavailable", status)
		return
	}
	if _, ok := creature["stat_block"].(map[string]any); !ok {
		jsonError(w, "not a creature", http.StatusUnprocessableEntity)
		return
	}
	creature, applied, status, err := h.applyTemplateChain(r, entry, creature)
	if err != nil {
		jsonError(w, err.Error(), status)
		return
	}
	resp := summarizeCreature(creature, entry.Name)
	resp.EntryID = entry.EntryID
	resp.GameID, resp.Version, resp.Templates = entry.GameID, schemaVersionOfKey(key), applied
	if entry.Edition != nil {
		resp.Edition = *entry.Edition
	}
	names := make([]string, 0, len(applied)+1)
	for _, t := range applied {
		names = append(names, t.Name)
	}
	resp.DisplayName = strings.Join(append(names, resp.Name), " ")
	jsonOK(w, resp)
}

// maxResolvedTemplates bounds per-request work on a public route; real
// stacks are one or two templates deep.
const maxResolvedTemplates = 8

// schemaVersionOfKey reads the schema version a JSON key was served from
// (json/{type}/{schema_version}/...), so the response reports the version
// actually used, not the one asked for.
func schemaVersionOfKey(key string) string {
	if parts := strings.Split(key, "/"); len(parts) > 2 {
		return parts[2]
	}
	return ""
}

// internalError logs err and returns a generic 500: raw DB/S3 errors name
// buckets and keys, and this route is public.
func internalError(w http.ResponseWriter, r *http.Request, what string, err error) {
	slog.ErrorContext(r.Context(), what, "err", err)
	jsonError(w, "internal error", http.StatusInternalServerError)
}

// applyTemplateChain applies each ?template= in order, each resolved to the
// creature's edition, returning the result and the templates applied. Errors
// carry client-safe messages; internal causes are logged.
func (h *handler) applyTemplateChain(r *http.Request, entry *db.Entry, creature map[string]any) (map[string]any, []resolvedTemplate, int, error) {
	applied := []resolvedTemplate{}
	for _, tid := range r.URL.Query()["template"] {
		tmplEntry, tmpl, status, err := h.loadTemplate(r, tid, entry.Edition)
		if err != nil {
			return nil, nil, status, err
		}
		res, err := h.applyTemplate(r.Context(), creature, tmpl, nil, jsengine.Finders{})
		if err != nil {
			slog.WarnContext(r.Context(), "resolved: apply failed", "template", tid, "err", err)
			return nil, nil, http.StatusUnprocessableEntity, fmt.Errorf("template %s could not be applied", tid)
		}
		creature = res.Creature
		applied = append(applied, resolvedTemplate{EntryID: tmplEntry.EntryID, GameID: tmplEntry.GameID, Name: tmplEntry.Name})
	}
	return creature, applied, 0, nil
}

// loadTemplate resolves a template id to the creature's edition and loads
// its JSON, refusing ids that aren't monster templates or families.
func (h *handler) loadTemplate(r *http.Request, tid string, edition *string) (*db.Entry, template.TemplateJSON, int, error) {
	var tmpl template.TemplateJSON
	tmplEntry, err := resolveTemplateEntry(r, tid, edition)
	if errors.Is(err, db.ErrGone) {
		return nil, tmpl, http.StatusGone, fmt.Errorf("template is gone: %s", tid)
	}
	var shared *db.SharedIDError
	if errors.As(err, &shared) {
		return nil, tmpl, http.StatusConflict, fmt.Errorf("template %s: %w", tid, err)
	}
	if err != nil {
		slog.ErrorContext(r.Context(), "resolved: template lookup", "template", tid, "err", err)
		return nil, tmpl, http.StatusInternalServerError, errors.New("internal error")
	}
	if tmplEntry == nil {
		return nil, tmpl, http.StatusNotFound, fmt.Errorf("template not found: %s", tid)
	}
	// Families too: a Book of the Dead undead template's remastered equivalent
	// is a Monster Core family.
	if tmplEntry.Type != "monster_templates" && tmplEntry.Type != "monster_families" {
		return nil, tmpl, http.StatusUnprocessableEntity, fmt.Errorf("not a template: %s", tid)
	}
	if status, err := h.fetchJSON(r, tmplEntry.S3Key, &tmpl); err != nil {
		return nil, tmpl, status, fmt.Errorf("template JSON unavailable: %s", tid)
	}
	return tmplEntry, tmpl, 0, nil
}

// summarizeCreature reads name, level, size and max HP (the first hitpoints entry)
// off a creature document; fallbackName covers a document with no name.
func summarizeCreature(creature map[string]any, fallbackName string) resolvedCreatureResponse {
	var resp resolvedCreatureResponse
	resp.Name, _ = creature["name"].(string)
	if resp.Name == "" {
		resp.Name = fallbackName
	}
	sb, _ := creature["stat_block"].(map[string]any)
	if ct, ok := sb["creature_type"].(map[string]any); ok {
		resp.Level = ct["level"]
		resp.Size, _ = ct["size"].(string)
	}
	def, _ := sb["defense"].(map[string]any)
	if hps, ok := def["hitpoints"].([]any); ok && len(hps) > 0 {
		if hp, ok := hps[0].(map[string]any); ok {
			resp.MaxHealth = hp["hp"]
		}
	}
	return resp
}

// fetchJSON reads an S3 object and decodes it into v, returning the HTTP
// status to report on failure.
func (h *handler) fetchJSON(r *http.Request, key string, v any) (int, error) {
	body, err := h.cfg.S3Client.GetObjectBytes(r.Context(), key)
	if err != nil {
		if isNotFound(err) {
			return http.StatusNotFound, errors.New("not found")
		}
		slog.ErrorContext(r.Context(), "fetchJSON", "key", key, "err", err)
		return http.StatusInternalServerError, errors.New("internal error")
	}
	if err := json.Unmarshal(body, v); err != nil {
		return http.StatusInternalServerError, errors.New("invalid JSON")
	}
	return 0, nil
}

// ---------------------------------------------------------------------------
// Multipart template response
// ---------------------------------------------------------------------------

// writeTemplateResult writes an ApplyResult as a multipart/mixed response with
// two JSON parts: the patch document and the modified creature.
func writeTemplateResult(w http.ResponseWriter, resp *template.ApplyResult) {
	mw := multipart.NewWriter(w)
	w.Header().Set("Content-Type", "multipart/mixed; boundary="+mw.Boundary())
	defer func() {
		if err := mw.Close(); err != nil {
			slog.Error("failed to close multipart writer", "err", err)
		}
	}()

	if err := writeJSONPart(mw, "patches", resp.PatchDoc); err != nil {
		slog.Error("failed to write patches part", "err", err)
		return
	}
	if err := writeJSONPart(mw, "creature", resp.Creature); err != nil {
		slog.Error("failed to write creature part", "err", err)
	}
}

// writeJSONPart writes a single JSON-encoded part to a multipart writer.
func writeJSONPart(mw *multipart.Writer, name string, v any) error {
	part, err := mw.CreatePart(textproto.MIMEHeader{
		"Content-Type":        {"application/json"},
		"Content-Disposition": {fmt.Sprintf("inline; name=%q", name)},
	})
	if err != nil {
		return fmt.Errorf("create part %s: %w", name, err)
	}
	if err := json.NewEncoder(part).Encode(v); err != nil {
		return fmt.Errorf("encode part %s: %w", name, err)
	}
	return nil
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

func jsonOK(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(v); err != nil {
		slog.Error("jsonOK: failed to encode response", "err", err)
	}
}

func jsonError(w http.ResponseWriter, msg string, code int) {
	if code >= http.StatusInternalServerError {
		slog.Error("server error", "code", code, "msg", msg)
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	if err := json.NewEncoder(w).Encode(map[string]string{"error": msg}); err != nil {
		slog.Error("jsonError: failed to encode error response", "err", err)
	}
}

// queryFlag reads an on/off parameter: absent or "" is off, "1" or "true" is
// on, anything else is a 400.
func queryFlag(r *http.Request, key string) (bool, error) {
	switch r.URL.Query().Get(key) {
	case "":
		return false, nil
	case "1", "true":
		return true, nil
	}
	return false, fmt.Errorf("%s must be 1 or true", key)
}

// queryTradition reads the tradition filter; false means it has answered the
// request with an error. On an index without traditions that is a 503, as an
// empty list would read as "no such spells".
func queryTradition(w http.ResponseWriter, r *http.Request) (string, bool) {
	t := strings.ToLower(r.URL.Query().Get("tradition"))
	switch t {
	case "":
		return "", true
	case "arcane", "divine", "occult", "primal":
	default:
		jsonError(w, "tradition must be arcane, divine, occult or primal", http.StatusBadRequest)
		return "", false
	}
	has, err := db.HasTraditions(r.Context(), db.Global())
	if err != nil {
		internalError(w, r, "traditions", err)
		return "", false
	}
	if !has {
		jsonError(w, "the index has no spell traditions yet", http.StatusServiceUnavailable)
	}
	return t, has
}

func queryInt(r *http.Request, key string, def int) int {
	v := r.URL.Query().Get(key)
	if v == "" {
		return def
	}
	n, err := strconv.Atoi(v)
	if err != nil {
		return def
	}
	return n
}

// queryLevel parses an optional level bound, which can be negative.
func queryLevel(r *http.Request, key string) (*int, error) {
	v := r.URL.Query().Get(key)
	if v == "" {
		return nil, nil
	}
	n, err := strconv.Atoi(v)
	if err != nil {
		return nil, fmt.Errorf("%s must be a whole number", key)
	}
	return &n, nil
}

// queryCopper parses an optional price bound in copper. Unlike queryInt it
// rejects bad input, because a dropped price_max would silently return
// over-budget items.
func queryCopper(r *http.Request, key string) (*int, error) {
	v := r.URL.Query().Get(key)
	if v == "" {
		return nil, nil
	}
	n, err := strconv.Atoi(v)
	if err != nil || n < 0 {
		return nil, fmt.Errorf("%s must be a non-negative integer number of copper pieces", key)
	}
	return &n, nil
}

func isNotFound(err error) bool {
	if err == nil {
		return false
	}
	return strings.Contains(err.Error(), "NoSuchKey") ||
		strings.Contains(err.Error(), "404") ||
		strings.Contains(err.Error(), "not found")
}

// contextKey is used for request-scoped values (future use: auth, trace IDs).
type contextKey string

// urlParam returns a decoded route param. chi matches on RawPath when the
// request has escapes (e.g. Monsters%3A232), leaving params escaped.
func urlParam(r *http.Request, name string) string {
	v := chi.URLParam(r, name)
	if u, err := url.PathUnescape(v); err == nil {
		return u
	}
	return v
}
