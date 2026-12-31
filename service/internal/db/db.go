// Package db manages the SQLite connection and provides query functions
// for the pfsrd2 search index.
//
// The DB is downloaded from S3 to /tmp at cold start and periodically refreshed
// by the watcher. All queries go through the singleton opened here.
//
// Extending queries:
//   - FTS search: add fields to SearchParams, extend the WHERE clause in Search()
//   - New type-specific filters: use json_extract(attrs, '$.field') in SQL
//   - New structured columns: add to entries table in schema.py and mirror here
package db

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"maps"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	_ "modernc.org/sqlite"
)

// ---------------------------------------------------------------------------
// Singleton
// ---------------------------------------------------------------------------

// globalDB is swapped whole by SetGlobal; readers load the current handle.
var globalDB atomic.Pointer[sql.DB]

// retireGrace is how long a replaced handle stays open, so a request that
// loaded it just before the swap can still run its queries.
var retireGrace = time.Minute

// Open opens the SQLite DB at path read-only.
func Open(path string) (*sql.DB, error) {
	db, err := sql.Open("sqlite", path+"?_journal=WAL&_synchronous=NORMAL&mode=ro")
	if err != nil {
		return nil, fmt.Errorf("open sqlite: %w", err)
	}
	db.SetMaxOpenConns(1) // SQLite: single writer, but reads are fine
	return db, nil
}

// SetGlobal replaces the package-level DB and closes the old handle after
// retireGrace.
func SetGlobal(db *sql.DB) {
	if old := globalDB.Swap(db); old != nil {
		time.AfterFunc(retireGrace, func() {
			if err := old.Close(); err != nil {
				log.Printf("[db] close retired handle: %v", err)
			}
		})
	}
}

// Global returns the current package-level DB.
func Global() *sql.DB {
	return globalDB.Load()
}

// ---------------------------------------------------------------------------
// Data types
// ---------------------------------------------------------------------------

// keyedBy fills the placeholders in a query for the index's shape. Indexes built
// before entry ids key every table on game_id; newer ones key on entry_id and
// may have several entries with one game_id. {key} is the key column, and
// {entry_id} (with or without a table alias) selects the entry_id, "" if there is none.
//
// ponytail: drop the game_id shape once production serves an entry_id index.
var (
	keyedByEntryID = strings.NewReplacer("{key}", "entry_id",
		"{entry_id}", "entry_id", "{e.entry_id}", "e.entry_id", "{a2.entry_id}", "a2.entry_id")
	keyedByGameID = strings.NewReplacer("{key}", "game_id",
		"{entry_id}", "''", "{e.entry_id}", "''", "{a2.entry_id}", "''")
)

// HasEntryIDs reports whether the index carries entry_ids.
func HasEntryIDs(ctx context.Context, db *sql.DB) (bool, error) {
	var n int
	if err := db.QueryRowContext(ctx,
		"SELECT COUNT(*) FROM pragma_table_info('entries') WHERE name = 'entry_id'").Scan(&n); err != nil {
		return false, fmt.Errorf("index shape: %w", err)
	}
	return n > 0, nil
}

func keyedBy(ctx context.Context, db *sql.DB) (*strings.Replacer, error) {
	has, err := HasEntryIDs(ctx, db)
	if has {
		return keyedByEntryID, err
	}
	return keyedByGameID, err
}

// queryKeyed runs a query with placeholders filled for the index's shape.
func queryKeyed(ctx context.Context, db *sql.DB, query string, args ...any) (*sql.Rows, error) {
	keyed, err := keyedBy(ctx, db)
	if err != nil {
		return nil, err
	}
	return db.QueryContext(ctx, keyed.Replace(query), args...)
}

// scanKeyed is queryKeyed for a single row, read into dest.
func scanKeyed(ctx context.Context, db *sql.DB, query string, args []any, dest ...any) error {
	keyed, err := keyedBy(ctx, db)
	if err != nil {
		return err
	}
	return db.QueryRowContext(ctx, keyed.Replace(query), args...).Scan(dest...)
}

// Entry is a single row from the entries table, with attrs decoded.
type Entry struct {
	ID                   int64           `json:"id"`
	EntryID              string          `json:"entry_id,omitempty"` // "" on an index without entry ids
	GameID               string          `json:"game_id"`
	AonID                *int64          `json:"aonid,omitempty"`
	Type                 string          `json:"type"`
	Name                 string          `json:"name"`
	CurrentSchemaVersion string          `json:"current_schema_version"`
	BasePath             string          `json:"base_path"`
	S3Key                string          `json:"s3_key"`
	Level                *int            `json:"level,omitempty"`
	Source               *string         `json:"source,omitempty"`
	SourcePage           *int            `json:"source_page,omitempty"`
	Edition              *string         `json:"edition,omitempty"`
	ImageS3Key           *string         `json:"image_s3_key,omitempty"`
	Attrs                json.RawMessage `json:"attrs"`
	IndexedAt            string          `json:"indexed_at"`
	Alternates           []Alternate     `json:"alternates,omitempty"` // only Search fills it
}

// Alternate is an entry's counterpart in the other edition.
type Alternate struct {
	EntryID string  `json:"entry_id,omitempty"`
	GameID  string  `json:"game_id"`
	Name    string  `json:"name"`
	Edition *string `json:"edition,omitempty"`
}

// key is the value the index's other tables know the entry by.
func (e *Entry) key() string { return cmp.Or(e.EntryID, e.GameID) }

// EntryVersion is one schema version of an entry in S3.
type EntryVersion struct {
	EntryID       string `json:"entry_id,omitempty"`
	GameID        string `json:"game_id"`
	SchemaVersion string `json:"schema_version"`
	S3Key         string `json:"s3_key"`
}

// TypeCount is a type name with its entry count.
type TypeCount struct {
	Type  string `json:"type"`
	Count int    `json:"count"`
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

// SearchParams mirrors the GET /search query parameters.
type SearchParams struct {
	Q           string   // full-text query (FTS5 prefix search)
	Types       []string // any of these content types (none = all)
	Level       string   // "3" or "1-5" (range)
	LevelMin    *int     // inclusive; Level can't start a range at -1
	LevelMax    *int
	Source      string
	Edition     string
	Traits      string // comma-separated (AND)
	Category    string // item_category exact
	Subcategory string // item_subcategory exact
	Complexity  string // hazard complexity exact (Simple|Complex)
	Tradition   string // only spells of this tradition, in lower case
	Affliction  bool   // only afflictions: curses, diseases and poisons (attrs.affliction_type)
	PriceMinCp  *int   // inclusive price bounds in copper (attrs.price_cp)
	PriceMaxCp  *int
	SortByPrice string // "" (relevance/name), "asc" or "desc"; unpriced sort last
	Limit       int    // default 20
	Offset      int
	// ApplicableTo filters for a creature's edition: entries of that
	// edition (or edition-less), plus other-edition entries with no
	// same-edition counterpart via alternates or curated equivalents —
	// so unpaired content (BotD wight, jiang-shi) still lists, while
	// paired content never double-lists. An equivalent counts only when its
	// type is in Types: a template must not vanish in favour of a family this
	// search can't return (e58k). Applying it still uses the family's rules.
	// AppliesAsTemplate limits both kinds of counterpart the same way.
	ApplicableTo string
	// AppliesAsTemplate keeps only what a creature can take as a template: every
	// monster template, and the families the index marks as having rules (0kbv).
	AppliesAsTemplate bool
}

// hasTable reports whether a table exists — older index DBs predate the
// equivalents table and must not break search.
func hasTable(ctx context.Context, db *sql.DB, name string) bool {
	var n int
	err := db.QueryRowContext(ctx,
		"SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?", name).Scan(&n)
	return err == nil && n > 0
}

// sourceCond matches a record printed in the book: its sources[0]
// (e.source) or, where the index has entry_sources, any of its sources[] so
// reprints list too (0igm). Older DBs only have sources[0].
func sourceCond(ctx context.Context, db *sql.DB, source string) (string, []any) {
	if !hasTable(ctx, db, "entry_sources") {
		return "e.source = ?", []any{source}
	}
	return "(e.source = ? OR e.{key} IN (SELECT {key} FROM entry_sources WHERE source = ?))",
		[]any{source, source}
}

// SearchResult is returned by Search.
type SearchResult struct {
	Results []Entry `json:"results"`
	Total   int     `json:"total"`
}

// addAttrFilters appends the JSON attrs filters shared by Search and the suggest
// endpoints — traits (comma-separated, AND, case-insensitive), item_category,
// item_subcategory, and hazard complexity. Entries are aliased `e`, so callers must
// use that alias. Empty inputs contribute nothing.
func addAttrFilters(conds []string, args []any, traits, category, subcategory, complexity string) ([]string, []any) {
	for _, trait := range strings.Split(traits, ",") {
		t := strings.TrimSpace(trait)
		if t == "" {
			continue
		}
		conds = append(conds,
			"EXISTS (SELECT 1 FROM json_each(json_extract(e.attrs,'$.traits')) WHERE LOWER(value) = LOWER(?))")
		args = append(args, t)
	}
	if category != "" {
		conds = append(conds, "json_extract(e.attrs,'$.item_category') = ?")
		args = append(args, category)
	}
	if subcategory != "" {
		conds = append(conds, "json_extract(e.attrs,'$.item_subcategory') = ?")
		args = append(args, subcategory)
	}
	if complexity != "" {
		conds = append(conds, "json_extract(e.attrs,'$.complexity') = ?")
		args = append(args, complexity)
	}
	return conds, args
}

// addLevelRangeFilter appends inclusive level bounds from min/max strings. Each is
// parsed as an int (negatives are fine — creatures reach -1) and skipped when
// blank or non-numeric. A level-less entry (NULL) fails either comparison, so a
// level filter excludes it. Entries are aliased `e`.
func addLevelRangeFilter(conds []string, args []any, levelMin, levelMax string) ([]string, []any) {
	if n, err := strconv.Atoi(strings.TrimSpace(levelMin)); err == nil {
		conds = append(conds, "e.level >= ?")
		args = append(args, n)
	}
	if n, err := strconv.Atoi(strings.TrimSpace(levelMax)); err == nil {
		conds = append(conds, "e.level <= ?")
		args = append(args, n)
	}
	return conds, args
}

// addAfflictionFilter keeps only afflictions: every curse and disease, and the
// poisons among the equipment (agle). Unlike a traits filter, it doesn't drop
// curses and diseases, so one search ranks all three together.
func addAfflictionFilter(conds []string, on bool) []string {
	if !on {
		return conds
	}
	return append(conds, "json_extract(e.attrs,'$.affliction_type') IS NOT NULL")
}

// addTraditionFilter keeps only spells of the tradition.
func addTraditionFilter(conds []string, args []any, tradition string) ([]string, []any) {
	if tradition == "" {
		return conds, args
	}
	return append(conds, "EXISTS (SELECT 1 FROM json_each(json_extract(e.attrs,'$.traditions')) WHERE value = ?)"),
		append(args, tradition)
}

// HasTraditions reports whether the index knows its spells' traditions; older
// ones list none (1qyn).
func HasTraditions(ctx context.Context, db *sql.DB) (bool, error) {
	var has bool
	err := db.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM entries
		WHERE type = 'spells' AND json_extract(attrs,'$.traditions[0]') IS NOT NULL)`).Scan(&has)
	return has, err
}

// addTemplateFilter keeps only entries that apply as a template. alias names
// the entries table in the query.
func addTemplateFilter(conds []string, alias string, on bool) []string {
	if !on {
		return conds
	}
	return append(conds, "("+alias+".type = 'monster_templates' OR ("+alias+".type = 'monster_families'"+
		" AND json_extract("+alias+".attrs,'$.applies_as_template') = 1))")
}

// addPriceRangeFilter appends inclusive copper bounds on attrs.price_cp (the
// indexer's normalized price). An unpriced entry fails either comparison, so a
// price filter excludes it. Entries are aliased `e`.
func addPriceRangeFilter(conds []string, args []any, minCp, maxCp *int) ([]string, []any) {
	if minCp != nil {
		conds = append(conds, "json_extract(e.attrs,'$.price_cp') >= ?")
		args = append(args, *minCp)
	}
	if maxCp != nil {
		conds = append(conds, "json_extract(e.attrs,'$.price_cp') <= ?")
		args = append(args, *maxCp)
	}
	return conds, args
}

// searchOrder: an explicit price sort wins; otherwise, for a text query, an exact name first, then BM25 with a
// match in the name counting ten times one elsewhere; else by name. BM25 only scores the table that MATCH is on.
// Every order ends in the row id, so pages never overlap.
func searchOrder(p SearchParams, ftsQuery string) (orderBy string, args []any) {
	switch {
	case p.SortByPrice == "asc":
		return "json_extract(e.attrs,'$.price_cp') IS NULL, json_extract(e.attrs,'$.price_cp') ASC, e.name ASC, e.id", nil
	case p.SortByPrice == "desc":
		return "json_extract(e.attrs,'$.price_cp') IS NULL, json_extract(e.attrs,'$.price_cp') DESC, e.name ASC, e.id", nil
	case ftsQuery != "":
		return "e.name = ? COLLATE NOCASE DESC, bm25(entries_fts, 10.0) ASC, e.name ASC, e.id", []any{strings.Join(strings.Fields(p.Q), " ")}
	}
	return "e.name ASC, e.id", nil
}

// rowFilters are p's filters that look at one entry alone: all but the types, the edition and ApplicableTo.
func rowFilters(ctx context.Context, db *sql.DB, p SearchParams) (conds []string, args []any) {
	if p.Source != "" {
		cond, condArgs := sourceCond(ctx, db, p.Source)
		conds = append(conds, cond)
		args = append(args, condArgs...)
	}
	conds = addTemplateFilter(conds, "e", p.AppliesAsTemplate)
	// traits (AND, case-insensitive) + item_category/item_subcategory/complexity
	conds, args = addAttrFilters(conds, args, p.Traits, p.Category, p.Subcategory, p.Complexity)
	conds, args = addTraditionFilter(conds, args, p.Tradition)
	conds = addAfflictionFilter(conds, p.Affliction)
	conds, args = addPriceRangeFilter(conds, args, p.PriceMinCp, p.PriceMaxCp)
	if p.Level != "" {
		if strings.Contains(p.Level, "-") {
			parts := strings.SplitN(p.Level, "-", 2)
			conds = append(conds, "e.level BETWEEN ? AND ?")
			args = append(args, parts[0], parts[1])
		} else {
			conds = append(conds, "e.level = ?")
			args = append(args, p.Level)
		}
	}
	if p.LevelMin != nil {
		conds, args = append(conds, "e.level >= ?"), append(args, *p.LevelMin)
	}
	if p.LevelMax != nil {
		conds, args = append(conds, "e.level <= ?"), append(args, *p.LevelMax)
	}
	return conds, args
}

// Search runs a hybrid FTS5 + structured-filter query over entries.
func Search(ctx context.Context, db *sql.DB, p SearchParams) (*SearchResult, error) {
	if p.Limit <= 0 {
		p.Limit = 20
	}

	args := []any{}
	conds := []string{}

	// FTS5 match, joined so that searchOrder can rank by it. CROSS JOIN makes SQLite run the match first: left to
	// choose, it can walk entries and run the match again for each one, which takes seconds.
	from := "entries e"
	ftsQuery := ftsPrefixQuery(p.Q)
	if ftsQuery != "" {
		from = "entries_fts CROSS JOIN entries e ON e.id = entries_fts.rowid"
		conds = append(conds, "entries_fts MATCH ?")
		args = append(args, ftsQuery)
	}

	// Structured filters
	conds, args = addTypeFilter(conds, args, p.Types)
	if p.Edition != "" {
		conds = append(conds, "e.edition = ?")
		args = append(args, p.Edition)
	}
	if p.ApplicableTo != "" {
		equivClause := ""
		var equivArgs []any
		if hasTable(ctx, db, "equivalents") {
			// JOIN entries so a dangling curated row (typo'd game_id)
			// can never suppress an entry whose counterpart doesn't exist
			// (e here is the equivalent, so addTypeFilter tests its type).
			var qConds []string
			qConds, equivArgs = addTypeFilter([]string{"q.equivalent_edition = ?"}, []any{p.ApplicableTo}, p.Types)
			qConds = addTemplateFilter(qConds, "e", p.AppliesAsTemplate)
			equivClause = " AND e.{key} NOT IN (SELECT q.{key} FROM equivalents q" +
				" JOIN entries e ON e.{key} = q.equivalent_{key}" +
				" WHERE " + strings.Join(qConds, " AND ") + ")"
		}
		altConds := addTemplateFilter([]string{"a.{key} = e.{key}", "a.alternate_type = ?"}, "alt", p.AppliesAsTemplate)
		cond := "(e.edition = ? OR e.edition IS NULL OR (" +
			"NOT EXISTS (SELECT 1 FROM alternates a" +
			" LEFT JOIN entries alt ON alt.{key} = a.alternate_{key}" +
			" WHERE " + strings.Join(altConds, " AND ") + ")" +
			equivClause + "))"
		conds = append(conds, cond)
		args = append(append(args, p.ApplicableTo, p.ApplicableTo), equivArgs...)
	}
	filters, filterArgs := rowFilters(ctx, db, p)
	conds, args = append(conds, filters...), append(args, filterArgs...)

	where := "1=1"
	if len(conds) > 0 {
		where = strings.Join(conds, " AND ")
	}

	// Count query
	countSQL := fmt.Sprintf("SELECT COUNT(*) FROM %s WHERE %s", from, where)
	var total int
	if err := scanKeyed(ctx, db, countSQL, args, &total); err != nil {
		return nil, fmt.Errorf("count: %w", err)
	}

	orderBy, orderArgs := searchOrder(p, ftsQuery)

	dataSQL := fmt.Sprintf(`
		SELECT e.id, {e.entry_id}, e.game_id, e.aonid, e.type, e.name,
		       e.current_schema_version, e.base_path, e.s3_key,
		       e.level, e.source, e.source_page, e.edition,
		       e.image_s3_key, e.attrs, e.indexed_at
		FROM %s
		WHERE %s
		ORDER BY %s
		LIMIT ? OFFSET ?
	`, from, where, orderBy)
	dataArgs := append(append(args, orderArgs...), p.Limit, p.Offset)

	rows, err := queryKeyed(ctx, db, dataSQL, dataArgs...)
	if err != nil {
		return nil, fmt.Errorf("query: %w", err)
	}
	defer rows.Close()

	entries, err := scanEntries(rows)
	if err != nil {
		return nil, err
	}
	return &SearchResult{Results: entries, Total: total}, addAlternates(ctx, db, entries)
}

func addAlternates(ctx context.Context, db *sql.DB, entries []Entry) error {
	byKey := make(map[string]*Entry, len(entries))
	for i := range entries {
		byKey[entries[i].key()] = &entries[i]
	}
	keys, err := json.Marshal(slices.Collect(maps.Keys(byKey)))
	if err != nil {
		return err
	}
	rows, err := queryKeyed(ctx, db, `
		SELECT a.{key}, {a2.entry_id}, a2.game_id, a2.name, a2.edition
		FROM alternates a JOIN entries a2 ON a2.{key} = a.alternate_{key}
		WHERE a.{key} IN (SELECT value FROM json_each(?))
		ORDER BY a2.id`, string(keys))
	if err != nil {
		return fmt.Errorf("alternates: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var key string
		var alt Alternate
		if err := rows.Scan(&key, &alt.EntryID, &alt.GameID, &alt.Name, &alt.Edition); err != nil {
			return fmt.Errorf("alternates: %w", err)
		}
		byKey[key].Alternates = append(byKey[key].Alternates, alt)
	}
	return rows.Err()
}

// ---------------------------------------------------------------------------
// List
// ---------------------------------------------------------------------------

// ListParams for GET /{type}
type ListParams struct {
	Type         string
	Source       string
	Edition      string
	Level        string
	Limit        int
	Offset       int
	ApplicableTo string
}

// List returns a paginated list of entries for a given type.
func List(ctx context.Context, db *sql.DB, p ListParams) (*SearchResult, error) {
	var types []string
	if p.Type != "" {
		types = []string{p.Type}
	}
	return Search(ctx, db, SearchParams{
		Types:        types,
		Source:       p.Source,
		Edition:      p.Edition,
		Level:        p.Level,
		Limit:        p.Limit,
		Offset:       p.Offset,
		ApplicableTo: p.ApplicableTo,
	})
}

// ---------------------------------------------------------------------------
// Get
// ---------------------------------------------------------------------------

// ErrGone means an id belonged to an entry that no longer exists.
var ErrGone = errors.New("entry is gone")

// SharedIDError means several live entries share an id that came with no type.
type SharedIDError struct{ Candidates []Candidate }

func (e *SharedIDError) Error() string { return "several entries share this id" }

// GetEntry finds the entry an id names: its entry_id, or any id entry_aliases
// knows (a game_id, a moved or pre-md5 id, a merged entry's id). typ, when set,
// is the type the entry had under a non-UUID id. It returns nil for an unknown
// id, ErrGone for a retired one, and a *SharedIDError when several entries match.
func GetEntry(ctx context.Context, db *sql.DB, id, typ string) (*Entry, error) {
	e, err := getByKey(ctx, db, id)
	if e != nil || err != nil {
		return e, err
	}
	has, err := HasEntryIDs(ctx, db)
	if !has || err != nil {
		return nil, err
	}
	if isUUID(id) {
		typ = ""
	}
	matches, err := Resolve(ctx, db, id, typ)
	if len(matches) == 0 || err != nil {
		return nil, err
	}
	if len(matches) > 1 {
		return nil, &SharedIDError{Candidates: matches}
	}
	return getByKey(ctx, db, matches[0].EntryID)
}

func isUUID(id string) bool {
	return len(id) == 36 && id[8] == '-' && id[13] == '-' && id[18] == '-' && id[23] == '-'
}

// Candidate is a live entry that an alias names.
type Candidate struct {
	EntryID string `json:"entry_id"`
	Type    string `json:"type"`
	Name    string `json:"name"`
}

// Resolve returns the live entries an alias names: none for an unknown alias, ErrGone when all of them are gone. typ
// limits it to entries that had that type under the alias. The index must have
// entry ids.
func Resolve(ctx context.Context, db *sql.DB, alias, typ string) ([]Candidate, error) {
	rows, err := db.QueryContext(ctx, `
		SELECT a.entry_id, e.type, e.name
		FROM entry_aliases a LEFT JOIN entries e ON e.entry_id = a.entry_id
		WHERE a.alias = ? AND (? = '' OR a.type = ?)
		ORDER BY a.kind = 'game_id' DESC, e.type DESC
	`, alias, typ, typ)
	if err != nil {
		return nil, fmt.Errorf("resolve alias: %w", err)
	}
	defer rows.Close()
	live, gone, err := scanCandidates(rows)
	if err != nil {
		return nil, fmt.Errorf("resolve alias: %w", err)
	}
	if len(live) == 0 && gone {
		return nil, ErrGone
	}
	return live, nil
}

// scanCandidates reads Resolve's rows. gone means some row's entry is not in
// the index.
func scanCandidates(rows *sql.Rows) (live []Candidate, gone bool, err error) {
	for rows.Next() {
		var c Candidate
		var entryType, name *string
		if err := rows.Scan(&c.EntryID, &entryType, &name); err != nil {
			return nil, false, err
		}
		if entryType == nil {
			gone = true
			continue
		}
		c.Type, c.Name = *entryType, deref(name)
		if !slices.Contains(live, c) { // one entry can have an alias under two types
			live = append(live, c)
		}
	}
	return live, gone, rows.Err()
}

// getByKey fetches the entry with a key, as other tables hold it. An index
// without entry ids also follows game_id_aliases.
func getByKey(ctx context.Context, db *sql.DB, key string) (*Entry, error) {
	e, err := getEntryExact(ctx, db, key)
	if e != nil || err != nil {
		return e, err
	}
	canonical, err := aliasTarget(ctx, db, key)
	if canonical == "" || err != nil {
		return nil, err
	}
	return getEntryExact(ctx, db, canonical)
}

// aliasTarget maps a retired id (a pre-md5 fallback like "Monsters:232") to
// its canonical game_id, or "" when it isn't an alias. Stored refs in
// lets-roll and EB keep the old ids forever, so aliases must resolve
// directly. Only an index without entry ids has this table.
func aliasTarget(ctx context.Context, db *sql.DB, alias string) (string, error) {
	var canonical string
	err := db.QueryRowContext(ctx, `SELECT game_id FROM game_id_aliases WHERE alias = ?`, alias).Scan(&canonical)
	switch {
	case err == sql.ErrNoRows:
		return "", nil
	case err != nil && strings.Contains(err.Error(), "no such table"):
		return "", nil
	case err != nil:
		return "", fmt.Errorf("get alias: %w", err)
	}
	return canonical, nil
}

func getEntryExact(ctx context.Context, db *sql.DB, key string) (*Entry, error) {
	keyed, err := keyedBy(ctx, db)
	if err != nil {
		return nil, err
	}
	e, err := scanEntry(db.QueryRowContext(ctx, keyed.Replace(entryCols+` FROM entries WHERE {key} = ?`), key))
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("get entry: %w", err)
	}
	return &e, nil
}

const entryCols = `SELECT id, {entry_id}, game_id, aonid, type, name, current_schema_version, base_path, s3_key,
	level, source, source_page, edition, image_s3_key, attrs, indexed_at`

// scanEntry reads one entryCols row (a *sql.Row or *sql.Rows).
func scanEntry(row interface{ Scan(...any) error }) (Entry, error) {
	var e Entry
	var attrsStr string
	err := row.Scan(
		&e.ID, &e.EntryID, &e.GameID, &e.AonID, &e.Type, &e.Name,
		&e.CurrentSchemaVersion, &e.BasePath, &e.S3Key,
		&e.Level, &e.Source, &e.SourcePage, &e.Edition,
		&e.ImageS3Key, &attrsStr, &e.IndexedAt,
	)
	e.Attrs = json.RawMessage(attrsStr)
	return e, err
}

// GetByAonID returns every entry with the given AoN game-obj and id: usually
// one, several for e.g. a reprinted trait.
func GetByAonID(ctx context.Context, db *sql.DB, gameObj string, aonid int64) ([]Entry, error) {
	rows, err := queryKeyed(ctx, db, entryCols+` FROM entries WHERE game_obj = ? AND aonid = ? ORDER BY game_id, type`, gameObj, aonid)
	if err != nil {
		return nil, fmt.Errorf("entries by aonid: %w", err)
	}
	defer rows.Close()
	return scanEntries(rows)
}

// EquipmentByAttr returns equipment entries whose attrs JSON has attrPath equal to
// value, optionally scoped to an edition. Used by the eligibility endpoint to pull
// rune / material candidates by host (e.g. attrPath "$.rune_host", value "weapon")
// straight from the index — no full-text search, no per-candidate JSON fetch.
func EquipmentByAttr(ctx context.Context, db *sql.DB, attrPath, value, edition string) ([]Entry, error) {
	q := entryCols + ` FROM entries WHERE type = 'equipment' AND json_extract(attrs, ?) = ?`
	args := []any{attrPath, value}
	if edition != "" {
		// Include edition-agnostic candidates (a rune/material with no cross-edition
		// counterpart has a NULL/empty edition) — NULL = 'remastered' is NULL in SQL,
		// so a plain `edition = ?` would silently drop them.
		q += ` AND (edition = ? OR edition IS NULL OR edition = '')`
		args = append(args, edition)
	}
	rows, err := queryKeyed(ctx, db, q, args...)
	if err != nil {
		return nil, fmt.Errorf("equipment by attr: %w", err)
	}
	defer rows.Close()
	return scanEntries(rows)
}

// GetVersions returns all known schema versions of an entry.
func GetVersions(ctx context.Context, db *sql.DB, e *Entry) ([]EntryVersion, error) {
	rows, err := queryKeyed(ctx, db, `
		SELECT schema_version, s3_key
		FROM entry_versions WHERE {key} = ?
		ORDER BY schema_version
	`, e.key())
	if err != nil {
		return nil, fmt.Errorf("query entry_versions: %w", err)
	}
	defer rows.Close()
	var versions []EntryVersion
	for rows.Next() {
		v := EntryVersion{EntryID: e.EntryID, GameID: e.GameID}
		if err := rows.Scan(&v.SchemaVersion, &v.S3Key); err != nil {
			return nil, fmt.Errorf("scan entry_version: %w", err)
		}
		versions = append(versions, v)
	}
	return versions, rows.Err()
}

// GetAlternate returns the entry's counterpart in another edition, or nil. For
// example, a remastered template and edition "legacy" give the legacy template.
func GetAlternate(ctx context.Context, db *sql.DB, e *Entry, wantEdition string) (*Entry, error) {
	return getLinked(ctx, db, e, `SELECT alternate_{key} FROM alternates WHERE {key} = ? AND alternate_type = ?`, wantEdition)
}

// GetEquivalent returns the entry's curated cross-type edition equivalent
// (e.g. Book of the Dead vampire template <-> Monster Core vampire family),
// or nil. Used as an edition-resolution fallback after alternates. Older
// indexes have no equivalents table.
func GetEquivalent(ctx context.Context, db *sql.DB, e *Entry, wantEdition string) (*Entry, error) {
	if !hasTable(ctx, db, "equivalents") {
		return nil, nil
	}
	return getLinked(ctx, db, e, `SELECT equivalent_{key} FROM equivalents WHERE {key} = ? AND equivalent_edition = ?`, wantEdition)
}

// getLinked follows a link table from e to the entry of the wanted edition.
func getLinked(ctx context.Context, db *sql.DB, e *Entry, query, wantEdition string) (*Entry, error) {
	var key string
	err := scanKeyed(ctx, db, query, []any{e.key(), wantEdition}, &key)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("get linked entry: %w", err)
	}
	return getByKey(ctx, db, key)
}

// ---------------------------------------------------------------------------
// Types / Sources
// ---------------------------------------------------------------------------

// Types returns all content types with their entry counts.
func Types(ctx context.Context, db *sql.DB) ([]TypeCount, error) {
	rows, err := db.QueryContext(ctx, `
		SELECT type, COUNT(*) as count
		FROM entries GROUP BY type ORDER BY type
	`)
	if err != nil {
		return nil, fmt.Errorf("query types: %w", err)
	}
	defer rows.Close()
	var types []TypeCount
	for rows.Next() {
		var t TypeCount
		if err := rows.Scan(&t.Type, &t.Count); err != nil {
			return nil, fmt.Errorf("scan type count: %w", err)
		}
		types = append(types, t)
	}
	return types, rows.Err()
}

// Skill is one standard character skill for the encounter-builder picker.
type Skill struct {
	Name    string `json:"name"`
	Ability string `json:"ability,omitempty"` // key attribute (dex/wis/…); "" if absent
}

// Skills returns the distinct standard CHARACTER skills — skill.skill_type ==
// 'character_skill' — excluding Kingmaker kingdom skills (kingdom_skill / null). Each
// name appears once (GROUP BY name collapses the core_rulebook + player_core duplicates),
// with its key ability, sorted by name.
func Skills(ctx context.Context, db *sql.DB) ([]Skill, error) {
	rows, err := db.QueryContext(ctx, `
		SELECT name, json_extract(attrs, '$.ability') AS ability
		FROM entries
		WHERE type = 'skills' AND json_extract(attrs, '$.skill_type') = 'character_skill'
		GROUP BY name
		ORDER BY name
	`)
	if err != nil {
		return nil, fmt.Errorf("query skills: %w", err)
	}
	defer rows.Close()
	var out []Skill
	for rows.Next() {
		var s Skill
		var ability sql.NullString
		if err := rows.Scan(&s.Name, &ability); err != nil {
			return nil, fmt.Errorf("scan skill: %w", err)
		}
		s.Ability = ability.String
		out = append(out, s)
	}
	return out, rows.Err()
}

// Sources returns all source books from the sources table.
func Sources(ctx context.Context, db *sql.DB) ([]map[string]any, error) {
	rows, err := db.QueryContext(ctx, `SELECT name, aonid FROM sources ORDER BY name`)
	if err != nil {
		return nil, fmt.Errorf("query sources: %w", err)
	}
	defer rows.Close()
	var sources []map[string]any
	for rows.Next() {
		var name string
		var aonid *int
		if err := rows.Scan(&name, &aonid); err != nil {
			return nil, fmt.Errorf("scan source: %w", err)
		}
		sources = append(sources, map[string]any{"name": name, "aonid": aonid})
	}
	return sources, rows.Err()
}

// ---------------------------------------------------------------------------
// Facets (category/subcategory + trait typeahead)
// ---------------------------------------------------------------------------

// addTypeFilter appends an `e.type IN (...)` condition for the given content
// types (nothing when types is empty). Entries must be aliased `e`. Shared by
// Search, addTypeVersionFilters, Facets, and SuggestTraits.
func addTypeFilter(conds []string, args []any, types []string) ([]string, []any) {
	var ph []string
	for _, t := range types {
		if t == "" { // a bare ?type= is no filter
			continue
		}
		ph = append(ph, "?")
		args = append(args, t)
	}
	if len(ph) == 0 {
		return conds, args
	}
	return append(conds, "e.type IN ("+strings.Join(ph, ",")+")"), args
}

// Facets returns the distinct item categories present in the index (optionally
// restricted to the given content types), each mapped to its sorted list of
// subcategories. Populates the cascading category/subcategory filter dropdowns.
func Facets(ctx context.Context, db *sql.DB, types []string) (map[string][]string, error) {
	conds := []string{"json_extract(e.attrs,'$.item_category') IS NOT NULL"}
	args := []any{}
	conds, args = addTypeFilter(conds, args, types)
	query := fmt.Sprintf(`
		SELECT DISTINCT json_extract(e.attrs,'$.item_category')    AS cat,
		                json_extract(e.attrs,'$.item_subcategory') AS subcat
		FROM entries e
		WHERE %s
		ORDER BY cat, subcat
	`, strings.Join(conds, " AND "))

	rows, err := db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("facets: %w", err)
	}
	defer rows.Close()

	facets := map[string][]string{}
	for rows.Next() {
		var cat string
		var subcat *string
		if err := rows.Scan(&cat, &subcat); err != nil {
			return nil, fmt.Errorf("scan facet: %w", err)
		}
		if _, ok := facets[cat]; !ok {
			facets[cat] = []string{} // category with no subcategories still lists
		}
		if subcat != nil && *subcat != "" {
			facets[cat] = append(facets[cat], *subcat)
		}
	}
	return facets, rows.Err()
}

// TraitSuggestParams for GET /search/traits.
type TraitSuggestParams struct {
	Q           string   // trait-name prefix
	Types       []string // content types to search within
	Selected    []string // already-chosen trait chips (results co-occur with all)
	Category    string   // item_category exact (narrow to co-occur within this facet)
	Subcategory string   // item_subcategory exact
	Limit       int      // hard cap at 50
}

// SuggestTraits returns distinct trait names for the trait-chip typeahead. Results
// are co-occurrence–filtered: only traits carried by entries that match p.Types
// AND already carry every trait in p.Selected (so a suggestion always narrows
// further). p.Q prefix-filters the trait name; p.Selected traits are excluded from
// the output. Case-insensitive throughout. Limit hard-capped at 50.
func SuggestTraits(ctx context.Context, db *sql.DB, p TraitSuggestParams) ([]string, error) {
	limit := p.Limit
	if limit <= 0 || limit > 50 {
		limit = 50
	}
	conds := []string{"1=1"}
	args := []any{}

	conds, args = addTypeFilter(conds, args, p.Types)
	// each already-selected trait must be present on the entry (AND)
	for _, s := range p.Selected {
		s = strings.TrimSpace(s)
		if s == "" {
			continue
		}
		conds = append(conds,
			"EXISTS (SELECT 1 FROM json_each(json_extract(e.attrs,'$.traits')) WHERE LOWER(value) = LOWER(?))")
		args = append(args, s)
		// don't offer a trait that's already a chip
		conds = append(conds, "LOWER(je.value) <> LOWER(?)")
		args = append(args, s)
	}
	// narrow co-occurrence to the active item facet (empty inputs contribute none)
	conds, args = addAttrFilters(conds, args, "", p.Category, p.Subcategory, "")
	if q := strings.TrimSpace(p.Q); q != "" {
		conds = append(conds, "LOWER(je.value) LIKE ?")
		args = append(args, strings.ToLower(q)+"%")
	}

	query := fmt.Sprintf(`
		SELECT DISTINCT je.value
		FROM entries e, json_each(json_extract(e.attrs,'$.traits')) je
		WHERE %s
		ORDER BY je.value
		LIMIT ?
	`, strings.Join(conds, " AND "))
	args = append(args, limit)

	rows, err := db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("suggest traits: %w", err)
	}
	defer rows.Close()

	traits := make([]string, 0, limit)
	for rows.Next() {
		var t string
		if err := rows.Scan(&t); err != nil {
			return nil, fmt.Errorf("scan trait: %w", err)
		}
		traits = append(traits, t)
	}
	return traits, rows.Err()
}

// ---------------------------------------------------------------------------
// Suggest (typeahead)
// ---------------------------------------------------------------------------

// Suggestion is a minimal entry for typeahead results.
type Suggestion struct {
	EntryID         string  `json:"entry_id,omitempty"`
	GameID          string  `json:"game_id"`
	Name            string  `json:"name"`
	Type            string  `json:"type"`
	Level           *int    `json:"level,omitempty"`
	ImageS3Key      *string `json:"image_s3_key,omitempty"`
	ItemCategory    *string `json:"item_category,omitempty"`
	ItemSubcategory *string `json:"item_subcategory,omitempty"`
}

// SuggestParams for GET /search/suggest.
type SuggestParams struct {
	Q           string   // trigram search query (min 3 chars)
	Types       []string // content types to include
	Version     string   // only entries with this schema version in entry_versions
	Traits      string   // comma-separated (AND)
	Category    string   // item_category exact
	Subcategory string   // item_subcategory exact
	Complexity  string   // hazard complexity exact (Simple|Complex)
	Tradition   string   // only spells of this tradition, in lower case
	LevelMin    string   // inclusive lower level bound
	LevelMax    string   // inclusive upper level bound
	Limit       int      // hard cap at 15
}

// Names are stored with either ' or ’, and phones type ’ by default, so the
// suggest searches match both: queries are folded to ', and names are compared
// through nameKey (LIKE) or trigramQuery (trigram index).
var foldApostrophes = strings.NewReplacer("’", "'", "‘", "'").Replace

const (
	nameKey        = "REPLACE(LOWER(e.name), '’', '''')"
	variantNameKey = "REPLACE(LOWER(v.name), '’', '''')"
)

// trigramQuery is the trigram MATCH for a folded word, with either apostrophe.
func trigramQuery(word string) string {
	q := ftsString(word)
	if strings.Contains(word, "'") {
		q += " OR " + ftsString(strings.ReplaceAll(word, "'", "’"))
	}
	return q
}

// suggestShortQuery handles queries where all words are < 3 chars (too short for trigrams).
// Falls back to an exact name match so creatures like "I" can still be found.
func suggestShortQuery(ctx context.Context, db *sql.DB, p SuggestParams, query string) ([]Suggestion, error) {
	if p.Limit <= 0 || p.Limit > 15 {
		p.Limit = 15
	}

	args := []any{}
	conds := []string{nameKey + " = ?"}
	args = append(args, strings.ToLower(query))

	if len(p.Types) > 0 {
		placeholders := make([]string, len(p.Types))
		for i, t := range p.Types {
			placeholders[i] = "?"
			args = append(args, t)
		}
		conds = append(conds, "e.type IN ("+strings.Join(placeholders, ",")+")")
	}

	if p.Version != "" {
		conds = append(conds,
			"EXISTS (SELECT 1 FROM entry_versions ev WHERE ev.{key} = e.{key} AND ev.schema_version = ?)")
		args = append(args, p.Version)
	}

	conds, args = addAttrFilters(conds, args, p.Traits, p.Category, p.Subcategory, p.Complexity)
	conds, args = addTraditionFilter(conds, args, p.Tradition)
	conds, args = addLevelRangeFilter(conds, args, p.LevelMin, p.LevelMax)

	where := strings.Join(conds, " AND ")
	sqlQuery := fmt.Sprintf(`
		SELECT {e.entry_id}, e.game_id, e.name, e.type, e.level, e.image_s3_key,
		       json_extract(e.attrs,'$.item_category'), json_extract(e.attrs,'$.item_subcategory')
		FROM entries e
		WHERE %s
		ORDER BY e.name ASC
		LIMIT ?
	`, where)
	args = append(args, p.Limit)

	rows, err := queryKeyed(ctx, db, sqlQuery, args...)
	if err != nil {
		return nil, fmt.Errorf("suggest short query: %w", err)
	}
	defer rows.Close()

	results := make([]Suggestion, 0, p.Limit)
	for rows.Next() {
		var s Suggestion
		if err := rows.Scan(&s.EntryID, &s.GameID, &s.Name, &s.Type, &s.Level, &s.ImageS3Key, &s.ItemCategory, &s.ItemSubcategory); err != nil {
			return nil, fmt.Errorf("scan suggestion: %w", err)
		}
		results = append(results, s)
	}
	return results, rows.Err()
}

// ftsString quotes s as an FTS5 string, so user punctuation (half-elf,
// charau-ka, quotes, parentheses) is matched literally, not parsed as query
// syntax: unquoted, "half-elf" is "half NOT column elf" and errors.
func ftsString(s string) string {
	return `"` + strings.ReplaceAll(s, `"`, `""`) + `"`
}

// ftsPrefixQuery turns user text into an FTS5 query: every word must match,
// the last as a prefix. "" when q has no words.
func ftsPrefixQuery(q string) string {
	words := strings.Fields(q)
	if len(words) == 0 {
		return ""
	}
	for i, w := range words {
		words[i] = ftsString(w)
	}
	return strings.Join(words, " ") + "*"
}

// buildWordMatchConds builds SQL conditions for word-based matching.
// Words with 3+ chars use trigram index; completed words (followed by space)
// use word-boundary LIKE; short partial words use LIKE substring.
func buildWordMatchConds(words []string, hasTrailingSpace bool) (conds []string, args []any) {
	for i, word := range words {
		isComplete := i < len(words)-1 || hasTrailingSpace
		wc, wa := wordMatchConds(word, isComplete)
		if isRuneWord(word) {
			// The book prints "Pacifying Rune"; AoN and pfsrd2 name it "Pacifying".
			// "rune" matches the name as usual, or any item in the Runes category.
			wc = []string{"((" + strings.Join(wc, " AND ") + ") OR json_extract(e.attrs,'$.item_category') = 'Runes')"}
		}
		conds, args = append(conds, wc...), append(args, wa...)
	}
	return conds, args
}

func isRuneWord(w string) bool {
	w = strings.ToLower(w)
	return w == "rune" || w == "runes"
}

// wordMatchConds is one word's share of buildWordMatchConds.
func wordMatchConds(word string, isComplete bool) (conds []string, args []any) {
	if len(word) >= 3 {
		conds = append(conds,
			"e.id IN (SELECT rowid FROM entries_trigram WHERE name MATCH ?)")
		args = append(args, trigramQuery(word))
	}

	if isComplete {
		// Padding the name with spaces lets one LIKE find the word anywhere in it.
		conds = append(conds, "' ' || "+nameKey+" || ' ' LIKE ?")
		args = append(args, "% "+strings.ToLower(word)+" %")
	} else if len(word) < 3 {
		conds = append(conds, nameKey+" LIKE ?")
		args = append(args, "%"+strings.ToLower(word)+"%")
	}
	return conds, args
}

// addTypeVersionFilters appends type and version filter conditions.
func addTypeVersionFilters(conds []string, args []any, types []string, version string) ([]string, []any) {
	conds, args = addTypeFilter(conds, args, types)
	if version != "" {
		conds = append(conds,
			"EXISTS (SELECT 1 FROM entry_versions ev WHERE ev.{key} = e.{key} AND ev.schema_version = ?)")
		args = append(args, version)
	}
	return conds, args
}

// Suggest runs a trigram substring search, returning minimal results for typeahead.
func Suggest(ctx context.Context, db *sql.DB, p SuggestParams) ([]Suggestion, error) {
	p.Q = foldApostrophes(p.Q)
	trimmed := strings.TrimRight(p.Q, " ")
	hasTrailingSpace := len(p.Q) > len(trimmed)
	words := strings.Fields(trimmed)

	if len(words) == 0 {
		return []Suggestion{}, nil
	}

	hasTrigram := false
	for _, w := range words {
		if len(w) >= 3 {
			hasTrigram = true
			break
		}
	}
	if !hasTrigram {
		return suggestShortQuery(ctx, db, p, trimmed)
	}
	if p.Limit <= 0 || p.Limit > 15 {
		p.Limit = 15
	}

	conds, args := buildWordMatchConds(words, hasTrailingSpace)
	conds, args = addTypeVersionFilters(conds, args, p.Types, p.Version)
	conds, args = addAttrFilters(conds, args, p.Traits, p.Category, p.Subcategory, p.Complexity)
	conds, args = addTraditionFilter(conds, args, p.Tradition)
	conds, args = addLevelRangeFilter(conds, args, p.LevelMin, p.LevelMax)
	where := strings.Join(conds, " AND ")

	query := fmt.Sprintf(`
		SELECT {e.entry_id}, e.game_id, e.name, e.type, e.level, e.image_s3_key,
		       json_extract(e.attrs,'$.item_category'), json_extract(e.attrs,'$.item_subcategory')
		FROM entries e
		WHERE %s
		ORDER BY CASE WHEN %s LIKE ? THEN 0 ELSE 1 END, e.name ASC
		LIMIT ?
	`, where, nameKey)
	args = append(args, strings.ToLower(trimmed)+"%", p.Limit)

	rows, err := queryKeyed(ctx, db, query, args...)
	if err != nil {
		return nil, fmt.Errorf("suggest: %w", err)
	}
	defer rows.Close()

	results := make([]Suggestion, 0, p.Limit)
	for rows.Next() {
		var s Suggestion
		if err := rows.Scan(&s.EntryID, &s.GameID, &s.Name, &s.Type, &s.Level, &s.ImageS3Key, &s.ItemCategory, &s.ItemSubcategory); err != nil {
			return nil, fmt.Errorf("scan suggestion: %w", err)
		}
		results = append(results, s)
	}
	return results, rows.Err()
}

// ---------------------------------------------------------------------------
// Unified Suggest (edition-aware typeahead)
// ---------------------------------------------------------------------------

// UnifiedSuggestion is a typeahead result that includes the entry's edition
// and optionally its cross-edition alternate.
type UnifiedSuggestion struct {
	EntryID         string          `json:"entry_id,omitempty"`
	GameID          string          `json:"game_id"`
	Name            string          `json:"name"`
	Type            string          `json:"type"`
	Level           *int            `json:"level,omitempty"`
	Edition         *string         `json:"edition,omitempty"`
	ImageS3Key      *string         `json:"image_s3_key,omitempty"`
	ItemCategory    *string         `json:"item_category,omitempty"`    // items only; null for creatures
	ItemSubcategory *string         `json:"item_subcategory,omitempty"` // as first-class as traits, per-row
	Price           *string         `json:"price,omitempty"`            // display string ("20 gp")
	PriceCp         *int            `json:"price_cp,omitempty"`         // copper; null when unpriced
	Bulk            *string         `json:"bulk,omitempty"`
	Traits          json.RawMessage `json:"traits,omitempty"`
	// Items priced only per variant (Retrieval Belt 340–2,500 gp) carry their
	// cheapest and dearest variant prices instead of price/price_cp.
	PriceMin   *string            `json:"price_min,omitempty"`
	PriceMinCp *int               `json:"price_min_cp,omitempty"`
	PriceMax   *string            `json:"price_max,omitempty"`
	PriceMaxCp *int               `json:"price_max_cp,omitempty"`
	LevelMin   *int               `json:"level_min,omitempty"`
	LevelMax   *int               `json:"level_max,omitempty"`
	SaveDC     *int               `json:"save_dc,omitempty"`
	SaveType   *string            `json:"save_type,omitempty"`
	SpellType  *string            `json:"spell_type,omitempty"`
	Traditions json.RawMessage    `json:"traditions,omitempty"`
	Alternate  *UnifiedSuggestion `json:"alternate,omitempty"`
	// MatchedVariant is set when the query matched one of the item's variants
	// ("Healing Potion (Lesser)") rather than its own name.
	MatchedVariant *string `json:"matched_variant,omitempty"`
}

func (s *UnifiedSuggestion) key() string { return cmp.Or(s.EntryID, s.GameID) }

// UnifiedSuggestParams for GET /search/suggest/unified.
type UnifiedSuggestParams struct {
	Q           string
	Types       []string
	Version     string
	Traits      string // comma-separated (AND)
	Category    string // item_category exact
	Subcategory string // item_subcategory exact
	Complexity  string // hazard complexity exact (Simple|Complex)
	Tradition   string // only spells of this tradition, in lower case
	Affliction  bool   // only afflictions: curses, diseases and poisons
	LevelMin    string // inclusive lower level bound
	LevelMax    string // inclusive upper level bound
	Limit       int
}

// SuggestUnified runs a typeahead search that joins alternates to produce
// edition-aware results. No minimum character requirement — 1-2 char queries
// use direct LIKE matching, 3+ use the trigram index.
func SuggestUnified(ctx context.Context, db *sql.DB, p UnifiedSuggestParams) ([]UnifiedSuggestion, error) {
	if p.Limit <= 0 || p.Limit > 15 {
		p.Limit = 15
	}

	p.Q = foldApostrophes(p.Q)
	trimmed := strings.TrimRight(p.Q, " ")
	hasTrailingSpace := len(p.Q) > len(trimmed)
	words := strings.Fields(trimmed)

	// Filter-only browse: with no query text but an active trait/category/
	// subcategory filter, list the matching entries (name order) so a picker can
	// populate without typing.
	var conds []string
	var args []any
	matchedExpr, matchedArgs := "NULL", []any(nil)
	if len(words) > 0 {
		conds, args = buildUnifiedMatchConds(words, hasTrailingSpace, trimmed)
		// Older index DBs predate entry_variants; they match base names only.
		if hasTable(ctx, db, "entry_variants") {
			var cond string
			cond, matchedExpr, args = variantMatch(words, conds, args)
			conds, matchedArgs = []string{cond}, slices.Clone(args)
		}
	}
	conds, args = addTypeVersionFilters(conds, args, p.Types, p.Version)
	beforeFilters := len(conds)
	conds, args = addAttrFilters(conds, args, p.Traits, p.Category, p.Subcategory, p.Complexity)
	conds, args = addTraditionFilter(conds, args, p.Tradition)
	conds = addAfflictionFilter(conds, p.Affliction)
	conds, args = addLevelRangeFilter(conds, args, p.LevelMin, p.LevelMax)
	hasFilter := len(conds) > beforeFilters

	// Nothing to match on: no query words AND no real filter (attribute or level)
	// → return nothing (a bare type must not dump the catalog; a degenerate filter
	// such as traits="," produces no condition and is caught here, not just by the
	// raw string being non-empty).
	if len(words) == 0 && !hasFilter {
		return []UnifiedSuggestion{}, nil
	}
	if len(conds) == 0 {
		conds = []string{"1=1"}
	}
	where := strings.Join(conds, " AND ")

	query := fmt.Sprintf(`
		SELECT {e.entry_id}, e.game_id, e.name, e.type, e.level, e.edition, e.image_s3_key,
		       json_extract(e.attrs,'$.item_category'), json_extract(e.attrs,'$.item_subcategory'),
		       json_extract(e.attrs,'$.price'), json_extract(e.attrs,'$.price_cp'),
		       json_extract(e.attrs,'$.bulk'), json_extract(e.attrs,'$.traits'),
		       json_extract(e.attrs,'$.price_min'), json_extract(e.attrs,'$.price_min_cp'),
		       json_extract(e.attrs,'$.price_max'), json_extract(e.attrs,'$.price_max_cp'),
		       json_extract(e.attrs,'$.level_min'), json_extract(e.attrs,'$.level_max'),
		       json_extract(e.attrs,'$.save_dc'), json_extract(e.attrs,'$.save_type'), json_extract(e.attrs,'$.spell_type'),
		       NULLIF(json_extract(e.attrs,'$.traditions'), '[]'),
		       {a2.entry_id}, a2.game_id, a2.name, a2.type, a2.level, a2.edition, a2.image_s3_key,
		       json_extract(a2.attrs,'$.price'), json_extract(a2.attrs,'$.price_cp'),
		       json_extract(a2.attrs,'$.bulk'), json_extract(a2.attrs,'$.traits'),
		       json_extract(a2.attrs,'$.price_min'), json_extract(a2.attrs,'$.price_min_cp'),
		       json_extract(a2.attrs,'$.price_max'), json_extract(a2.attrs,'$.price_max_cp'),
		       json_extract(a2.attrs,'$.level_min'), json_extract(a2.attrs,'$.level_max'),
		       json_extract(a2.attrs,'$.save_dc'), json_extract(a2.attrs,'$.save_type'), json_extract(a2.attrs,'$.spell_type'),
		       NULLIF(json_extract(a2.attrs,'$.traditions'), '[]'),
		       %s
		FROM entries e
		LEFT JOIN alternates alt ON alt.{key} = e.{key}
		LEFT JOIN entries a2 ON a2.{key} = alt.alternate_{key}
		WHERE %s
		ORDER BY CASE WHEN %s LIKE ? THEN 0 ELSE 1 END, e.name ASC
		LIMIT ?
	`, matchedExpr, where, nameKey)
	args = append(append(matchedArgs, args...), strings.ToLower(trimmed)+"%", p.Limit*2)

	rows, err := queryKeyed(ctx, db, query, args...)
	if err != nil {
		return nil, fmt.Errorf("suggest unified: %w", err)
	}
	defer rows.Close()

	rawRows, err := scanUnifiedRows(rows)
	if err != nil {
		return nil, err
	}

	return deduplicateUnified(rawRows, p.Limit), nil
}

// buildUnifiedMatchConds builds match conditions for unified suggest.
// Unlike Suggest, short queries (1-2 chars) use LIKE instead of being rejected.
func buildUnifiedMatchConds(words []string, hasTrailingSpace bool, trimmed string) ([]string, []any) {
	hasTrigram := false
	for _, w := range words {
		if len(w) >= 3 {
			hasTrigram = true
			break
		}
	}

	if !hasTrigram {
		return []string{nameKey + " LIKE ?"},
			[]any{"%" + strings.ToLower(trimmed) + "%"}
	}
	return buildWordMatchConds(words, hasTrailingSpace)
}

// variantMatch widens the name match to item variant names: a row matches when
// its own name does, or when one variant name contains every query word. It also
// returns the SELECT expression naming that variant (NULL when the base name
// matched) and the args shared by both, name args first.
func variantMatch(words, nameConds []string, nameArgs []any) (cond, matchedExpr string, args []any) {
	nameExpr := "(" + strings.Join(nameConds, " AND ") + ")"
	vConds := make([]string, len(words))
	args = append([]any{}, nameArgs...)
	for i, w := range words {
		vConds[i] = variantNameKey + " LIKE ?"
		args = append(args, "%"+strings.ToLower(w)+"%")
	}
	vExpr := strings.Join(vConds, " AND ")
	cond = fmt.Sprintf("(%s OR e.{key} IN (SELECT v.{key} FROM entry_variants v WHERE %s))", nameExpr, vExpr)
	matchedExpr = fmt.Sprintf(`CASE WHEN %s THEN NULL ELSE
		(SELECT v.name FROM entry_variants v WHERE v.{key} = e.{key} AND %s
		 ORDER BY length(v.name), v.name LIMIT 1) END`, nameExpr, vExpr)
	return cond, matchedExpr, args
}

// unifiedRawRow pairs a primary match with its optional alternate.
type unifiedRawRow struct {
	primary   UnifiedSuggestion
	alternate *UnifiedSuggestion
}

// scanUnifiedRows reads all rows from the unified suggest query.
func scanUnifiedRows(rows *sql.Rows) ([]unifiedRawRow, error) {
	var rawRows []unifiedRawRow
	for rows.Next() {
		var s UnifiedSuggestion
		var alt UnifiedSuggestion
		var altEntryID, altGameID, altName, altType *string
		var traits, altTraits, traditions, altTraditions []byte

		if err := rows.Scan(
			&s.EntryID, &s.GameID, &s.Name, &s.Type, &s.Level, &s.Edition, &s.ImageS3Key,
			&s.ItemCategory, &s.ItemSubcategory,
			&s.Price, &s.PriceCp, &s.Bulk, &traits,
			&s.PriceMin, &s.PriceMinCp, &s.PriceMax, &s.PriceMaxCp, &s.LevelMin, &s.LevelMax, &s.SaveDC, &s.SaveType, &s.SpellType, &traditions,
			&altEntryID, &altGameID, &altName, &altType, &alt.Level, &alt.Edition, &alt.ImageS3Key,
			&alt.Price, &alt.PriceCp, &alt.Bulk, &altTraits,
			&alt.PriceMin, &alt.PriceMinCp, &alt.PriceMax, &alt.PriceMaxCp, &alt.LevelMin, &alt.LevelMax, &alt.SaveDC, &alt.SaveType, &alt.SpellType, &altTraditions,
			&s.MatchedVariant,
		); err != nil {
			return nil, fmt.Errorf("scan unified suggestion: %w", err)
		}

		s.Traits, s.Traditions = traits, traditions
		r := unifiedRawRow{primary: s}
		if altGameID != nil {
			alt.EntryID = deref(altEntryID)
			alt.GameID, alt.Name, alt.Type = *altGameID, deref(altName), deref(altType)
			alt.Traits, alt.Traditions = altTraits, altTraditions
			r.alternate = &alt
		}
		rawRows = append(rawRows, r)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return rawRows, nil
}

// deduplicateUnified merges alternate pairs into single results.
// When both editions matched: same name → remastered wins; different names → lexical order.
// When only one matched, it stays primary.
// An entry whose alternate is already shown, paired with another, is listed on its own (154t).
func deduplicateUnified(rawRows []unifiedRawRow, limit int) []UnifiedSuggestion {
	matched := map[string]UnifiedSuggestion{}
	for _, r := range rawRows {
		matched[r.primary.key()] = r.primary
	}

	seen := map[string]bool{}
	results := make([]UnifiedSuggestion, 0, limit)

	for _, r := range rawRows {
		if seen[r.primary.key()] {
			continue
		}

		s := r.primary
		alt := r.alternate

		if alt != nil && !seen[alt.key()] {
			s = pairAlternate(s, *alt, matched)
			seen[alt.key()] = true
		}

		seen[r.primary.key()] = true
		results = append(results, s)
		if len(results) >= limit {
			break
		}
	}

	return results
}

// pairAlternate attaches alt to s, preferring remastered as primary. alt is
// swapped for its own matched row when it has one (a JOINed alternate carries no
// category or matched_variant).
func pairAlternate(s, alt UnifiedSuggestion, matched map[string]UnifiedSuggestion) UnifiedSuggestion {
	if full, ok := matched[alt.key()]; ok {
		alt = full
	}
	if s.Edition != nil && *s.Edition == "legacy" && alt.Edition != nil && *alt.Edition == "remastered" {
		s, alt = alt, s
	}
	s.Alternate = &alt
	return s
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

// ---------------------------------------------------------------------------
// Row scanning helpers
// ---------------------------------------------------------------------------

type rowScanner interface {
	Scan(dest ...any) error
}

// wrappedRow adapts *sql.Row to the rowScanner interface for scanEntries.
type wrappedRow struct{ r *sql.Row }

func (w wrappedRow) Scan(dest ...any) error { return w.r.Scan(dest...) }
func (w wrappedRow) Next() bool             { return true }
func (w wrappedRow) Close() error           { return nil }
func (w wrappedRow) Err() error             { return nil }

// multiScanner is a minimal rows-like interface.
type multiScanner interface {
	Next() bool
	Scan(dest ...any) error
	Close() error
	Err() error
}

// singleRow wraps wrappedRow to implement multiScanner for a single *sql.Row.
type singleRow struct {
	w    wrappedRow
	done bool
}

func (s *singleRow) Next() bool {
	if s.done {
		return false
	}
	s.done = true
	return true
}
func (s *singleRow) Scan(d ...any) error { return s.w.Scan(d...) }
func (s *singleRow) Close() error        { return nil }
func (s *singleRow) Err() error          { return nil }

func scanEntries(rows multiScanner) ([]Entry, error) {
	var results []Entry
	for rows.Next() {
		e, err := scanEntry(rows)
		if err != nil {
			return nil, fmt.Errorf("scan entry: %w", err)
		}
		results = append(results, e)
	}
	return results, rows.Err()
}
