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

type resolveRef struct {
	GameID string `json:"game_id"`
	Type   string `json:"type,omitempty"`
}

// resolvedRef answers one ref: an entry_id, or candidates when several entries
// match. A null entry_id with no candidates matched nothing, or, with gone set,
// an entry that no longer exists.
type resolvedRef struct {
	resolveRef
	EntryID    *string        `json:"entry_id"`
	Candidates []db.Candidate `json:"candidates,omitempty"`
	Gone       bool           `json:"gone,omitempty"`
}

// resolveRefs is POST /resolve: it maps stored game_ids to entry_ids, for the
// apps' backfills. These lookups don't count as alias use.
func (h *handler) resolveRefs(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Refs []resolveRef `json:"refs"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&body); err != nil {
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
	out := resolvedRef{resolveRef: ref}
	matches, err := db.Resolve(ctx, d, ref.GameID, ref.Type)
	if errors.Is(err, db.ErrGone) {
		out.Gone = true
		return out, nil
	}
	if len(matches) == 1 {
		out.EntryID = &matches[0].EntryID
	} else {
		out.Candidates = matches
	}
	return out, err
}
