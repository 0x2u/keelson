package sqlitesnap

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/explore"
)

// What the database explorer reads of a SQLite file, in the throwaway container of the hidden command `sqlite-explore`.
// The file is opened read-only with query_only on, every statement has explore.StatementTimeout, and the only text that
// reaches a statement from a request is a parameter: table and column names are those the file's schema lists, quoted.

// openQuery opens a database file read-only for queries: query_only refuses even what a read-only file would let through
// (an attached database, a temporary table).
func openQuery(file string) (*sql.DB, error) {
	if err := regular(file); err != nil {
		return nil, err
	}
	return open(file, "query_only(1)")
}

// stmt bounds one statement.
func stmt(ctx context.Context) (context.Context, context.CancelFunc) {
	return context.WithTimeout(ctx, explore.StatementTimeout)
}

// quote writes a name the file's schema gave as an identifier.
func quote(name string) string { return `"` + strings.ReplaceAll(name, `"`, `""`) + `"` }

// Overview describes the file and its tables and views: their rows counted up to explore.CountBound (the first MaxTables
// of them, a view's not at all), their size from the dbstat table when SQLite has it.
func Overview(ctx context.Context, file string) (apitypes.DatabaseOverview, error) {
	db, err := openQuery(file)
	if err != nil {
		return apitypes.DatabaseOverview{}, err
	}
	defer db.Close()
	out := apitypes.DatabaseOverview{Engine: "sqlite", Database: filepath.Base(file), Tables: []apitypes.ExploreTable{}}
	c, cancel := stmt(ctx)
	err = db.QueryRowContext(c, "SELECT sqlite_version(), (SELECT page_size FROM pragma_page_size), (SELECT page_count FROM pragma_page_count), (SELECT journal_mode FROM pragma_journal_mode)").
		Scan(&out.ServerVersion, &out.PageSize, &out.PageCount, &out.JournalMode)
	cancel()
	if err != nil {
		return out, fmt.Errorf("read %s: %w", file, err)
	}

	c, cancel = stmt(ctx)
	defer cancel()
	rows, err := db.QueryContext(c, `SELECT type, name, tbl_name FROM sqlite_schema WHERE type IN ('table', 'view', 'index') AND name NOT LIKE 'sqlite\_%' ESCAPE '\' ORDER BY name COLLATE BINARY`)
	if err != nil {
		return out, fmt.Errorf("list the tables of %s: %w", file, err)
	}
	owner := map[string]string{}
	indexes := map[string]int{}
	for rows.Next() {
		var typ, name, table string
		if err := rows.Scan(&typ, &name, &table); err != nil {
			rows.Close()
			return out, err
		}
		switch typ {
		case "index":
			owner[name] = table
			indexes[table]++
		case "view":
			out.Tables = append(out.Tables, apitypes.ExploreTable{Schema: "main", Name: name, Kind: apitypes.TableKindView, RowCount: apitypes.RowsUnknown})
		default:
			out.Tables = append(out.Tables, apitypes.ExploreTable{Schema: "main", Name: name, Kind: apitypes.TableKindTable})
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return out, err
	}
	// The automatic indexes of UNIQUE and PRIMARY KEY constraints are named sqlite_autoindex_<table>_N: they count too.
	if err := autoIndexes(ctx, db, owner, indexes); err != nil {
		return out, err
	}

	sizes := tableSizes(ctx, db, owner)
	counted := 0
	for i := range out.Tables {
		t := &out.Tables[i]
		t.Indexes = indexes[t.Name]
		if size, ok := sizes[t.Name]; ok {
			t.SizeBytes = &size
		}
		if t.Kind != apitypes.TableKindTable {
			continue
		}
		if counted >= MaxTables {
			t.RowCount = apitypes.RowsUnknown
			continue
		}
		counted++
		t.Rows, t.RowCount = countRows(ctx, db, t.Name)
	}
	sort.SliceStable(out.Tables, func(i, j int) bool {
		a, b := out.Tables[i], out.Tables[j]
		if sa, sb := sizeOf(a), sizeOf(b); sa != sb {
			return sa > sb
		}
		return a.Rows > b.Rows
	})
	if len(out.Tables) > explore.MaxTables {
		out.Tables, out.TablesCapped = out.Tables[:explore.MaxTables], true
	}
	// The size last: the file described is the one measured.
	info, err := os.Stat(file)
	if err != nil {
		return out, err
	}
	out.SizeBytes = info.Size()
	return out, nil
}

func sizeOf(t apitypes.ExploreTable) int64 {
	if t.SizeBytes == nil {
		return -1
	}
	return *t.SizeBytes
}

// autoIndexes adds the automatic indexes to the counts: sqlite_schema lists them under the sqlite_ prefix that the list of
// tables leaves out.
func autoIndexes(ctx context.Context, db *sql.DB, owner map[string]string, counts map[string]int) error {
	c, cancel := stmt(ctx)
	defer cancel()
	rows, err := db.QueryContext(c, `SELECT name, tbl_name FROM sqlite_schema WHERE type = 'index' AND name LIKE 'sqlite\_autoindex\_%' ESCAPE '\'`)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var name, table string
		if err := rows.Scan(&name, &table); err != nil {
			return err
		}
		owner[name] = table
		counts[table]++
	}
	return rows.Err()
}

// tableSizes adds up the pages of each table and of its indexes, from the dbstat table. A SQLite without it, or a file too
// large to measure in time, has no sizes: the overview says nothing rather than something wrong.
func tableSizes(ctx context.Context, db *sql.DB, owner map[string]string) map[string]int64 {
	c, cancel := stmt(ctx)
	defer cancel()
	rows, err := db.QueryContext(c, "SELECT name, sum(pgsize) FROM dbstat GROUP BY name")
	if err != nil {
		return nil
	}
	defer rows.Close()
	sizes := map[string]int64{}
	for rows.Next() {
		var name string
		var size int64
		if rows.Scan(&name, &size) != nil {
			return nil
		}
		if table, ok := owner[name]; ok {
			name = table
		}
		sizes[name] += size
	}
	if rows.Err() != nil {
		return nil
	}
	return sizes
}

// countRows counts the rows of a table up to explore.CountBound; a count that fails or runs out of time is unknown.
func countRows(ctx context.Context, db *sql.DB, table string) (int64, apitypes.RowCount) {
	c, cancel := stmt(ctx)
	defer cancel()
	var n int64
	if err := db.QueryRowContext(c, fmt.Sprintf("SELECT count(*) FROM (SELECT 1 FROM %s LIMIT %d)", quote(table), explore.CountBound+1)).Scan(&n); err != nil {
		return 0, apitypes.RowsUnknown
	}
	if n > explore.CountBound {
		return explore.CountBound, apitypes.RowsAtLeast
	}
	return n, apitypes.RowsExact
}

// Rows reads one page of a table: its columns, its indexes and the rows q asks for. q must have been through
// explore.Normalize. A table the file does not have is explore.ErrUnknownTable; a filter it cannot run, a RequestError.
func Rows(ctx context.Context, file string, q apitypes.ExploreRowsRequest) (apitypes.ExploreRows, error) {
	db, err := openQuery(file)
	if err != nil {
		return apitypes.ExploreRows{}, err
	}
	defer db.Close()
	out := apitypes.ExploreRows{Schema: "main", Table: q.Table, Offset: q.Offset, Limit: q.Limit, Revealed: q.Reveal, OrderBy: []string{}, Rows: [][]apitypes.ExploreCell{}}

	c, cancel := stmt(ctx)
	var typ string
	err = db.QueryRowContext(c, "SELECT type FROM sqlite_schema WHERE name = ? AND type IN ('table', 'view')", q.Table).Scan(&typ)
	cancel()
	switch {
	case errors.Is(err, sql.ErrNoRows):
		return out, explore.ErrUnknownTable
	case err != nil:
		return out, err
	}
	out.Kind = apitypes.TableKindTable
	if typ == "view" {
		out.Kind = apitypes.TableKindView
	}
	if out.Columns, out.OrderBy, err = columns(ctx, db, q.Table); err != nil {
		return out, err
	}
	if out.Indexes, err = tableIndexes(ctx, db, q.Table); err != nil {
		return out, err
	}
	if _, err := explore.Check(q, out.Columns); err != nil {
		return out, err
	}
	// A table without a primary key has a rowid (WITHOUT ROWID needs a key); a view has neither, and no order.
	byRowid := len(out.OrderBy) == 0 && out.Kind == apitypes.TableKindTable

	query, args := rowsQuery(q, out, byRowid)
	c, cancel = stmt(ctx)
	defer cancel()
	rows, err := db.QueryContext(c, query, args...)
	if err != nil {
		return out, fmt.Errorf("read the rows of %s: %w", q.Table, err)
	}
	defer rows.Close()
	n := len(out.Columns)
	for rows.Next() {
		if len(out.Rows) == q.Limit {
			out.More = true
			break
		}
		// Each column is read as three values: its type, its size in bytes, and the head of its text (a hidden column:
		// whether it is NULL, in the first).
		vals := make([]any, 3*n)
		ptrs := make([]any, 3*n)
		for i := range vals {
			ptrs[i] = &vals[i]
		}
		if err := rows.Scan(ptrs...); err != nil {
			return out, err
		}
		row := make([]apitypes.ExploreCell, n)
		for i, col := range out.Columns {
			row[i] = cellOf(col, q.Reveal, vals[3*i], vals[3*i+1], vals[3*i+2])
		}
		out.Rows = append(out.Rows, row)
	}
	if err := rows.Err(); err != nil {
		return out, fmt.Errorf("read the rows of %s: %w", q.Table, err)
	}
	return out, nil
}

// columns lists the columns of a table or view (generated ones included, the hidden ones of a virtual table not) and the
// columns of its primary key, in their order in the key.
func columns(ctx context.Context, db *sql.DB, table string) ([]apitypes.ExploreColumn, []string, error) {
	c, cancel := stmt(ctx)
	defer cancel()
	rows, err := db.QueryContext(c, `SELECT name, type, "notnull", dflt_value, pk FROM pragma_table_xinfo(?) WHERE hidden <> 1 ORDER BY cid`, table)
	if err != nil {
		return nil, nil, fmt.Errorf("read the columns of %s: %w", table, err)
	}
	defer rows.Close()
	cols := []apitypes.ExploreColumn{}
	keys := map[int]string{}
	for rows.Next() {
		var (
			col     apitypes.ExploreColumn
			notNull bool
			def     sql.NullString
			pk      int
		)
		if err := rows.Scan(&col.Name, &col.Type, &notNull, &def, &pk); err != nil {
			return nil, nil, err
		}
		col.Nullable = !notNull && pk == 0
		if def.Valid {
			col.Default = &def.String
		}
		col.PrimaryKey = pk > 0
		col.Sensitive = explore.Sensitive(col.Name)
		col.Binary = strings.Contains(strings.ToUpper(col.Type), "BLOB")
		if pk > 0 {
			keys[pk] = col.Name
		}
		cols = append(cols, col)
	}
	if err := rows.Err(); err != nil {
		return nil, nil, err
	}
	order := make([]string, 0, len(keys))
	for i := 1; i <= len(keys); i++ {
		order = append(order, keys[i])
	}
	return cols, order, nil
}

// tableIndexes lists the indexes of a table with their columns, in the byte order of their names.
func tableIndexes(ctx context.Context, db *sql.DB, table string) ([]apitypes.ExploreIndex, error) {
	c, cancel := stmt(ctx)
	defer cancel()
	rows, err := db.QueryContext(c, `SELECT l.name, l."unique", l.origin, coalesce(s.sql, '') FROM pragma_index_list(?) AS l LEFT JOIN sqlite_schema AS s ON s.type = 'index' AND s.name = l.name ORDER BY l.name COLLATE BINARY`, table)
	if err != nil {
		return nil, fmt.Errorf("read the indexes of %s: %w", table, err)
	}
	out := []apitypes.ExploreIndex{}
	for rows.Next() {
		var ix apitypes.ExploreIndex
		var origin string
		if err := rows.Scan(&ix.Name, &ix.Unique, &origin, &ix.Definition); err != nil {
			rows.Close()
			return nil, err
		}
		ix.Primary = origin == "pk"
		out = append(out, ix)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for i := range out {
		cols, err := indexColumns(ctx, db, out[i].Name)
		if err != nil {
			return nil, err
		}
		out[i].Columns = cols
	}
	return out, nil
}

func indexColumns(ctx context.Context, db *sql.DB, index string) ([]string, error) {
	c, cancel := stmt(ctx)
	defer cancel()
	rows, err := db.QueryContext(c, "SELECT coalesce(name, '(expression)') FROM pragma_index_info(?) ORDER BY seqno", index)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	cols := []string{}
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return nil, err
		}
		cols = append(cols, name)
	}
	return cols, rows.Err()
}

// rowsQuery is the statement of a page and its parameters. A visible column is selected as its type, its size and the
// head of its text, so that a large value is never read whole into the page; a hidden one only as whether it is NULL.
func rowsQuery(q apitypes.ExploreRowsRequest, out apitypes.ExploreRows, byRowid bool) (string, []any) {
	sel := make([]string, 0, len(out.Columns))
	for _, col := range out.Columns {
		c := quote(col.Name)
		if col.Sensitive && !q.Reveal {
			sel = append(sel, fmt.Sprintf("%s IS NULL, NULL, NULL", c))
			continue
		}
		sel = append(sel, fmt.Sprintf("typeof(%[1]s), CASE typeof(%[1]s) WHEN 'blob' THEN length(%[1]s) ELSE length(CAST(%[1]s AS BLOB)) END, CASE WHEN typeof(%[1]s) = 'blob' THEN NULL ELSE substr(%[1]s, 1, %[2]d) END", c, explore.CellBytes))
	}
	query := "SELECT " + strings.Join(sel, ", ") + " FROM " + quote(q.Table)
	var args []any
	if f := q.Filter; f != nil {
		if f.Op == apitypes.FilterContains {
			query += fmt.Sprintf(` WHERE CAST(%s AS TEXT) LIKE ? ESCAPE '\'`, quote(f.Column))
			args = append(args, explore.LikePattern(f.Value))
		} else {
			query += fmt.Sprintf(" WHERE %s = ?", quote(f.Column))
			args = append(args, f.Value)
		}
	}
	switch {
	case byRowid:
		query += " ORDER BY rowid"
	case len(out.OrderBy) > 0:
		keys := make([]string, len(out.OrderBy))
		for i, k := range out.OrderBy {
			keys[i] = quote(k)
		}
		query += " ORDER BY " + strings.Join(keys, ", ")
	}
	query += " LIMIT ? OFFSET ?"
	args = append(args, q.Limit+1, q.Offset)
	return query, args
}

// cellOf is the cell of one column from its three values.
func cellOf(col apitypes.ExploreColumn, reveal bool, typ, size, head any) apitypes.ExploreCell {
	if col.Sensitive && !reveal {
		if isNull, _ := typ.(int64); isNull == 1 {
			return apitypes.ExploreCell{Null: true}
		}
		return apitypes.ExploreCell{Hidden: true}
	}
	n, _ := size.(int64)
	switch typ {
	case "null":
		return apitypes.ExploreCell{Null: true}
	case "blob":
		return explore.Binary(n)
	}
	s, _ := head.(string)
	return explore.TextCell(s, n)
}
