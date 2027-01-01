package api

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"

	"github.com/521studios/pfsrd2-data-api/internal/db"
)

// findEntry looks up an id from a request: an entry_id, or a deprecated alias
// such as a game_id. Alias lookups are logged, and terraform counts the log line
// as the AliasLookups metric: aliases can be removed once it stays at zero.
func findEntry(r *http.Request, id, typ string) (*db.Entry, error) {
	entry, err := db.GetEntry(r.Context(), db.Global(), id, typ)
	if entry != nil && isAlias(entry, id) {
		slog.InfoContext(r.Context(), "alias lookup", "caller", caller(r), "id", id, "entry_id", entry.EntryID)
	}
	return entry, err
}

// isAlias reports whether id is a deprecated name for entry. On an index
// without entry ids nothing is deprecated yet.
func isAlias(entry *db.Entry, id string) bool {
	return entry.EntryID != "" && entry.EntryID != id
}

// caller names the app behind a request as well as its headers can: a browser
// app by origin, a server by user agent.
func caller(r *http.Request) string {
	if o := r.Header.Get("Origin"); o != "" {
		return cut(o)
	}
	if u, err := url.Parse(r.Referer()); err == nil && u.Host != "" {
		return cut(u.Scheme + "://" + u.Host)
	}
	return cut(cmp.Or(r.UserAgent(), "unknown"))
}

// entryFound writes the error response for a findEntry that found nothing.
func entryFound(w http.ResponseWriter, r *http.Request, entry *db.Entry, err error, notFound string) bool {
	var shared *db.SharedIDError
	switch {
	case errors.As(err, &shared):
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusConflict)
		jsonOK(w, map[string]any{"error": shared.Error(), "candidates": shared.Candidates})
	case errors.Is(err, db.ErrGone):
		jsonError(w, "gone", http.StatusGone)
	case err != nil:
		internalError(w, r, "entry lookup", err)
	case entry == nil:
		jsonError(w, notFound, http.StatusNotFound)
	default:
		return true
	}
	return false
}

// pathEntry looks up the entry a route is about, by the id in path parameter
// param and an optional ?type=. A deprecated id is answered with headers that
// point at the entry_id. It writes the error response and returns nil on failure.
func pathEntry(w http.ResponseWriter, r *http.Request, param, notFound string) *db.Entry {
	id := urlParam(r, param)
	entry, err := findEntry(r, id, r.URL.Query().Get("type"))
	if !entryFound(w, r, entry, err, notFound) {
		return nil
	}
	if isAlias(entry, id) {
		w.Header().Set("Deprecation", "true")
		w.Header().Set("Link", "</api/pfsrd2/entries/"+entry.EntryID+`>; rel="canonical"`)
	}
	return entry
}

const maxResolveRefs = 500

// storedRef is the part of a ref that its answer repeats.
type storedRef struct {
	GameID string `json:"game_id"`
	Type   string `json:"type,omitempty"`
}

type resolveRef struct {
	storedRef
	EntryID string `json:"entry_id"` // tried before GameID
}

// resolvedRef answers one ref: a live entry's entry_id, name and level, or
// candidates when several entries match. A null entry_id with no candidates
// matched nothing, or, with gone set, an entry that no longer exists.
type resolvedRef struct {
	storedRef
	EntryID    *string        `json:"entry_id"`
	Name       string         `json:"name,omitempty"`
	Level      *int           `json:"level,omitempty"`
	Candidates []db.Candidate `json:"candidates,omitempty"`
	Gone       bool           `json:"gone,omitempty"`
}

// resolveRefs is POST /resolve: it maps stored ids to live entries, for the apps'
// backfills and for naming many entries at once. These lookups don't count as
// alias use.
func (h *handler) resolveRefs(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Refs []resolveRef `json:"refs"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxBodyBytes)).Decode(&body); err != nil {
		jsonError(w, "invalid request body", http.StatusBadRequest)
		return
	}
	if len(body.Refs) > maxResolveRefs {
		jsonError(w, fmt.Sprintf("at most %d refs", maxResolveRefs), http.StatusBadRequest)
		return
	}
	d := db.Global()
	has, err := db.HasEntryIDs(r.Context(), d)
	if err != nil {
		internalError(w, r, "resolve", err)
		return
	}
	if !has { // a null here would read as "no such entry"
		jsonError(w, "the index has no entry ids yet", http.StatusServiceUnavailable)
		return
	}
	out := make([]resolvedRef, len(body.Refs))
	for i, ref := range body.Refs {
		if out[i], err = resolveOne(r.Context(), d, ref); err != nil {
			internalError(w, r, "resolve", err)
			return
		}
	}
	jsonOK(w, out)
}

func resolveOne(ctx context.Context, d *sql.DB, ref resolveRef) (resolvedRef, error) {
	out := resolvedRef{storedRef: ref.storedRef}
	if ref.EntryID != "" {
		entry, err := db.GetEntry(ctx, d, ref.EntryID, ref.Type)
		var shared *db.SharedIDError
		switch {
		case entry != nil:
			out.found(entry)
			return out, nil
		case errors.Is(err, db.ErrGone):
			out.Gone = true
		case errors.As(err, &shared):
			out.Candidates = shared.Candidates
			return out, nil
		case err != nil:
			return out, err
		}
		if ref.GameID == "" {
			return out, nil
		}
	}
	matches, err := db.Resolve(ctx, d, ref.GameID, ref.Type)
	switch {
	case errors.Is(err, db.ErrGone):
		out.Gone = true
		return out, nil
	case err != nil || len(matches) == 0:
		return out, err
	}
	out.Gone = false // the game_id names something live, whatever became of the entry_id
	if len(matches) > 1 {
		out.Candidates = matches
		return out, nil
	}
	entry, err := db.GetEntry(ctx, d, matches[0].EntryID, "")
	if entry != nil {
		out.found(entry)
	}
	return out, err
}

func (r *resolvedRef) found(e *db.Entry) {
	r.EntryID, r.Name, r.Level = &e.EntryID, e.Name, e.Level
}
