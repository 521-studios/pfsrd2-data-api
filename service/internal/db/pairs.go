package db

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Half is one entry of a result: the result itself, or one of its Alternates.
type Half struct {
	Entry
	MatchedVariant *string `json:"matched_variant,omitempty"` // the item variant whose name the query matched
	Fits           *bool   `json:"fits,omitempty"`            // false when it doesn't meet the filters; never true
	Alternates     []*Half `json:"alternates,omitempty"`      // hides Entry's short form
}

// PairResult is returned by SearchPairs.
type PairResult struct {
	Results []*Half `json:"results"`
	Total   int     `json:"total"`
	// Counts has, for each group of types asked for, the Total with only those types.
	Counts map[string]int `json:"counts,omitempty"`
}

// ErrNoPairs means the index predates entry ids, which pairs are keyed on.
var ErrNoPairs = errors.New("the index can't pair editions yet")

// SearchPairs is /search?pairs=true: a legacy entry and its remaster are one result. The contract is section 2 of
// 521-architect docs/architecture/rules-search.md. It ignores p.Edition and p.ApplicableTo. Each of counts is a comma-separated group of types; no type may
// be in two of them.
func SearchPairs(ctx context.Context, db *sql.DB, p SearchParams, counts []string) (*PairResult, error) {
	has, err := HasEntryIDs(ctx, db)
	if err != nil {
		return nil, err
	}
	if !has {
		return nil, ErrNoPairs
	}
	if p.Limit <= 0 {
		p.Limit = 20
	}
	res := &PairResult{}
	if res.Results, res.Total, err = pairPage(ctx, db, p); err != nil {
		return nil, fmt.Errorf("pairs: %w", err)
	}
	if len(counts) > 0 {
		if res.Counts, err = pairCounts(ctx, db, p, counts); err != nil {
			return nil, fmt.Errorf("pair counts: %w", err)
		}
	}
	return res, nil
}

// pairPage is one page of results, best first, and how many there are on all pages.
func pairPage(ctx context.Context, db *sql.DB, p SearchParams) ([]*Half, int, error) {
	types := slices.DeleteFunc(slices.Clone(p.Types), func(t string) bool { return t == "" }) // a bare ?type= is no filter
	q := rankedPairs(ctx, db, p, [][]string{types})
	order := "ranked.rank, m.name, m.id"
	if p.SortByPrice != "" {
		order, _ = searchOrder(p, "")
		order = strings.ReplaceAll(order, "e.", "m.")
	}
	q.add(`, page AS MATERIALIZED (
		SELECT ranked.main, ROW_NUMBER() OVER (ORDER BY `+order+`) AS place FROM ranked CROSS JOIN entries m ON m.id = ranked.main
		ORDER BY place LIMIT ? OFFSET ?)
	SELECT (SELECT COUNT(*) FROM ranked), page.main, hit.variant, `+q.fits+`, e.id, e.entry_id, e.game_id, e.aonid, e.type,
		e.name, e.current_schema_version, e.base_path, e.s3_key, e.level, e.source, e.source_page, e.edition, e.image_s3_key,
		e.attrs, e.indexed_at
	FROM page CROSS JOIN entries m ON m.id = page.main JOIN typ mt ON mt.type = m.type
		CROSS JOIN entries e ON e.id = m.id OR (m.edition = 'remastered' AND e.entry_id IN (`+linked("m", "legacy", "mt.grp")+`))
		LEFT JOIN hit ON hit.id = e.id
	ORDER BY page.place, e.id <> m.id, hit.id IS NULL, e.name <> m.name, e.name, e.id`, p.Limit, p.Offset)

	rows, err := db.QueryContext(ctx, q.sql.String(), q.args...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	results, total, err := scanHalves(rows)
	if err != nil || len(results) > 0 || p.Offset <= 0 {
		return results, total, err
	}
	// The total comes with the rows, and there are none past the last page.
	q = rankedPairs(ctx, db, p, [][]string{types})
	q.add(` SELECT COUNT(*) FROM ranked`)
	return results, total, db.QueryRowContext(ctx, q.sql.String(), q.args...).Scan(&total)
}

// scanHalves reads the results and their total. Each result's own row comes before its alternates'.
func scanHalves(rows *sql.Rows) (results []*Half, total int, err error) {
	results = []*Half{}
	for rows.Next() {
		var main int64
		h := &Half{}
		if h.Entry, err = scanEntry(after{rows, []any{&total, &main, &h.MatchedVariant, &h.Fits}}); err != nil {
			return nil, 0, err
		}
		if h.ID == main {
			results = append(results, h)
		} else {
			last := results[len(results)-1]
			last.Alternates = append(last.Alternates, h)
		}
	}
	return results, total, rows.Err()
}

type after struct {
	rows  *sql.Rows
	first []any
}

func (a after) Scan(dest ...any) error { return a.rows.Scan(append(a.first, dest...)...) }

// pairCounts is the total for each group of types, whatever p.Types is.
func pairCounts(ctx context.Context, db *sql.DB, p SearchParams, counts []string) (map[string]int, error) {
	groups := make([][]string, len(counts))
	out := make(map[string]int, len(counts))
	for i, c := range counts {
		groups[i], out[c] = strings.Split(c, ","), 0
	}
	q := rankedPairs(ctx, db, p, groups)
	q.add(` SELECT typ.grp, COUNT(*) FROM ranked CROSS JOIN entries m ON m.id = ranked.main JOIN typ ON typ.type = m.type GROUP BY 1`)
	rows, err := db.QueryContext(ctx, q.sql.String(), q.args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var group, n int
		if err := rows.Scan(&group, &n); err != nil {
			return nil, err
		}
		out[counts[group]] = n
	}
	return out, rows.Err()
}

// pairQuery is SQL text with its arguments, in the order of their placeholders.
type pairQuery struct {
	sql  strings.Builder
	args []any
	fits string // the expression for Half.Fits
}

func (q *pairQuery) add(sql string, args ...any) {
	q.sql.WriteString(sql)
	q.args = append(q.args, args...)
}

// rankedPairs starts a query with these tables:
//
//	typ(type, grp)          the types searched. Entries pair only within a group. One empty group is every type.
//	hit(id, rank, variant)  the entries that match p.Q, or every one when it is blank
//	fit(id)                 the entries that meet p's filters, if it has any
//	ranked(main, rank)      the results, by row id
func rankedPairs(ctx context.Context, db *sql.DB, p SearchParams, groups [][]string) *pairQuery {
	q := &pairQuery{fits: "NULL"}
	if len(groups) == 1 && len(groups[0]) == 0 {
		q.add(`WITH typ AS MATERIALIZED (SELECT DISTINCT type, 0 AS grp FROM entries)`)
	} else {
		js, _ := json.Marshal(groups) // strings always marshal
		q.add(`WITH typ AS MATERIALIZED (SELECT DISTINCT t.value AS type, g.key AS grp FROM json_each(?) g, json_each(g.value) t)`, string(js))
	}
	q.addHits(ctx, db, p.Q)
	conds, args := rowFilters(ctx, db, p)
	where := ""
	if len(conds) > 0 {
		q.add(`, fit AS MATERIALIZED (SELECT e.id FROM entries e JOIN typ ON typ.type = e.type WHERE `+
			keyedByEntryID.Replace(strings.Join(conds, " AND "))+`)`, args...)
		q.fits = "CASE WHEN e.id NOT IN (SELECT id FROM fit) THEN 0 END"
		// The query and the filters may be met by different halves.
		where = " WHERE COALESCE(m.id, e.id) IN (SELECT COALESCE(m.id, e.id) FROM fit" + toMain("fit") + ")"
	}
	q.add(`, ranked AS MATERIALIZED (SELECT COALESCE(m.id, e.id) AS main, MIN(hit.rank) AS rank FROM hit` + toMain("hit") + where + ` GROUP BY 1)`)
	return q
}

// toMain joins a table of row ids to each entry e and, for a legacy one, to every remastered counterpart m.
func toMain(table string) string {
	return ` CROSS JOIN entries e ON e.id = ` + table + `.id CROSS JOIN typ ON typ.type = e.type
		LEFT JOIN entries m ON e.edition = 'legacy' AND m.entry_id IN (` + linked("e", "remastered", "typ.grp") + `)`
}

// linked selects the counterparts of an entry in an edition, among the types of a group. Either half may carry the
// link. It is two lookups and not a join on OR, which takes minutes.
func linked(entry, edition, group string) string {
	half := func(from, to string) string {
		return `SELECT o.entry_id FROM alternates x CROSS JOIN entries o ON o.entry_id = x.` + to + ` CROSS JOIN typ ot ON ot.type = o.type
			WHERE x.` + from + ` = ` + entry + `.entry_id AND o.edition = '` + edition + `' AND ot.grp = ` + group
	}
	return half("entry_id", "alternate_entry_id") + " UNION " + half("alternate_entry_id", "entry_id")
}

// Where a name matches the query, best first. hit.rank is this times tierStep plus BM25, which is far smaller.
const (
	tierExact = iota // the name is the query
	tierStart        // it starts with it
	tierWord         // a word in it starts with it
	tierWords        // it contains every word
	tierText         // the match is elsewhere in the entry
	tierStep  = 1_000_000
)

// addHits adds the hit table. A variant's name counts as a name, and is reported when it is the better match.
func (q *pairQuery) addHits(ctx context.Context, db *sql.DB, query string) {
	words := strings.Fields(strings.ToLower(foldApostrophes(query)))
	if len(words) == 0 {
		q.add(`, hit AS MATERIALIZED (SELECT e.id, 0 AS rank, NULL AS variant FROM entries e JOIN typ ON typ.type = e.type)`)
		return
	}
	text := strings.Join(words, " ")
	q.add(`, word_start AS MATERIALIZED (SELECT rowid AS id FROM entries_fts WHERE entries_fts MATCH ?),
	found AS MATERIALIZED (
		SELECT rowid AS id, bm25(entries_fts, 10.0) AS score, `+fmt.Sprint(tierText)+` AS tier FROM entries_fts WHERE entries_fts MATCH ?`,
		"{name}: "+ftsString(text)+"*", ftsPrefixQuery(text))
	q.addNameHits(words)
	q.add(`), named AS (
		SELECT e.id, MIN(found.score) AS score, NULL AS variant, CASE WHEN `+nameKey+` = ? THEN `+fmt.Sprint(tierExact)+`
			WHEN SUBSTR(`+nameKey+`, 1, LENGTH(?)) = ? THEN `+fmt.Sprint(tierStart)+`
			WHEN e.id IN (SELECT id FROM word_start) THEN `+fmt.Sprint(tierWord)+` ELSE MIN(found.tier) END AS tier
		FROM found CROSS JOIN entries e ON e.id = found.id JOIN typ ON typ.type = e.type GROUP BY e.id`, text, text, text)
	if hasTable(ctx, db, "entry_variants") { // an older index has none
		q.addVariantHits(words, text)
	}
	// SQLite takes the bare columns from the row with the MIN.
	q.add(`), hit AS MATERIALIZED (SELECT id, variant, MIN(tier * ` + fmt.Sprint(tierStep) + ` + score) AS rank FROM named GROUP BY id)`)
}

// addNameHits adds the names that contain every word: a word of 3 letters or more anywhere in the name, as in suggest,
// and a shorter one, which the trigram index can't find, at the start of a word.
func (q *pairQuery) addNameHits(words []string) {
	var long, short []string
	for _, w := range words {
		switch {
		case utf8.RuneCountInString(w) >= 3:
			long = append(long, "("+trigramQuery(w)+")")
		case strings.ContainsFunc(w, isWordRune):
			short = append(short, ftsString(w)+"*")
		}
	}
	name := func(cond string) string { return fmt.Sprintf(` SELECT rowid, 0, %d FROM %s`, tierWords, cond) }
	const shorts = `entries_fts WHERE entries_fts MATCH ?`
	shortQuery := "{name}: (" + strings.Join(short, " AND ") + ")"
	switch {
	case len(long) > 0 && len(short) > 0:
		q.add(` UNION ALL`+name(`entries_trigram WHERE name MATCH ? AND rowid IN (SELECT rowid FROM `+shorts+`)`), strings.Join(long, " AND "), shortQuery)
	case len(long) > 0:
		q.add(` UNION ALL`+name(`entries_trigram WHERE name MATCH ?`), strings.Join(long, " AND "))
	case len(short) > 0:
		q.add(` UNION ALL`+name(shorts), shortQuery)
	}
}

func isWordRune(r rune) bool { return unicode.IsLetter(r) || unicode.IsDigit(r) }

// variantWords is a variant's name with a space before each word, so INSTR can find where a word starts.
const variantWords = "' ' || REPLACE(REPLACE(" + variantNameKey + ", '(', ' '), '-', ' ')"

// addVariantHits adds each item with a variant whose name contains every word, with the best such variant: the
// shortest among those that match equally well.
func (q *pairQuery) addVariantHits(words []string, text string) {
	var conds []string
	var args []any
	for _, w := range words {
		if utf8.RuneCountInString(w) >= 3 {
			conds, args = append(conds, "INSTR("+variantNameKey+", ?) > 0"), append(args, w)
		} else if strings.ContainsFunc(w, isWordRune) {
			conds, args = append(conds, "INSTR("+variantWords+", ?) > 0"), append(args, " "+w)
		}
	}
	if len(conds) == 0 {
		return
	}
	q.add(` UNION ALL SELECT id, 0, name, tier FROM (
		SELECT e.id, v.name, CASE WHEN `+variantNameKey+` = ? THEN `+fmt.Sprint(tierExact)+`
			WHEN SUBSTR(`+variantNameKey+`, 1, LENGTH(?)) = ? THEN `+fmt.Sprint(tierStart)+`
			WHEN INSTR(`+variantWords+`, ?) > 0 THEN `+fmt.Sprint(tierWord)+` ELSE `+fmt.Sprint(tierWords)+` END AS tier
		FROM entry_variants v CROSS JOIN entries e ON e.entry_id = v.entry_id JOIN typ ON typ.type = e.type WHERE `, text, text, text, " "+text)
	q.add(strings.Join(conds, " AND ")+` ORDER BY tier, LENGTH(v.name), v.name)`, args...)
}
