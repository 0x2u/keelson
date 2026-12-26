package databases

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/explore"
	"github.com/0x2u/keelson/agent/internal/model"
)

// The database explorer: what a database server says of itself and of its tables, and one page of the rows of a table.
// Like everything else in this package it runs in a throwaway container: psql for PostgreSQL, the agent's own
// `sqlite-explore` for a SQLite file (package sqlitesnap).
//
// PostgreSQL is read in a READ ONLY transaction whose statements time out after explore.StatementTimeout, under the
// database's own role. The statements are a script psql reads on its standard input, from an environment variable of the
// container: the only parts of it a request decides are names the catalogue gave back, quoted as identifiers, and numbers
// the agent checked. Values (the schema and table asked for, a filter's value) are psql variables, passed as arguments and
// sent with \bind as parameters of the extended protocol: they are never part of a statement. \bind needs psql 16: an
// older server is read with the newer client.

const (
	// maxExplorers is how many reads of the explorer run at once, over every database: each is a container.
	maxExplorers = 4
	// psqlBindMajor is the first major version of psql that has \bind.
	psqlBindMajor = 16
)

// QueryError is what a server answered to a statement of the explorer: a timeout, a permission it lacks, a value it
// could not compare. Its text is the server's ERROR line, which a person can act on and which holds no secret.
type QueryError struct{ Msg string }

func (e *QueryError) Error() string { return "the database refused the query: " + e.Msg }

// beginExplore resolves the database and waits for a place among the explorers. The read ends when the request does or
// when the agent shuts down; release gives the place back.
func (s *Service) beginExplore(ctx context.Context, ref model.Ref) (resolved, context.Context, func(), error) {
	db, err := s.database(ref)
	if err != nil {
		return db, nil, nil, err
	}
	if db.Engine == engineVolume {
		return db, nil, nil, fmt.Errorf("%w: a volume database is files, it has no table to browse", ErrEngineNotImplemented)
	}
	if db, err = s.connect(db); err != nil {
		return db, nil, nil, err
	}
	s.mu.Lock()
	closed := s.closed
	s.mu.Unlock()
	if closed {
		return db, nil, nil, ErrShuttingDown
	}
	ctx, cancel := context.WithCancel(ctx)
	stop := context.AfterFunc(s.ctx, cancel)
	select {
	case s.explorers <- struct{}{}:
	case <-ctx.Done():
		stop()
		cancel()
		return db, nil, nil, ctx.Err()
	}
	return db, ctx, func() { <-s.explorers; stop(); cancel() }, nil
}

// Explore describes a database and its tables.
func (s *Service) Explore(ctx context.Context, ref model.Ref) (apitypes.DatabaseOverview, error) {
	db, ctx, release, err := s.beginExplore(ctx, ref)
	if err != nil {
		return apitypes.DatabaseOverview{}, err
	}
	defer release()
	if db.Engine == engineSQLite {
		var out apitypes.DatabaseOverview
		lines, err := s.sqliteExplore(ctx, db, nil)
		if err != nil {
			return out, err
		}
		if err := decodeFirst(lines, &out); err != nil {
			return out, classify(ErrServer, err)
		}
		return out, nil
	}
	if db.Engine == engineMySQL {
		lines, err := s.mysqlScript(ctx, db, mysqlOverview)
		if err != nil {
			return apitypes.DatabaseOverview{}, err
		}
		out, err := parseMySQLOverview(lines, s.now())
		if err != nil {
			return out, classify(ErrServer, err)
		}
		return out, nil
	}
	lines, err := s.psqlScript(ctx, db, overviewScript, nil)
	if err != nil {
		return apitypes.DatabaseOverview{}, err
	}
	out, err := parseOverview(lines)
	if err != nil {
		return out, classify(ErrServer, err)
	}
	return out, nil
}

// ExploreRows reads one page of a table with its columns and indexes.
func (s *Service) ExploreRows(ctx context.Context, ref model.Ref, q apitypes.ExploreRowsRequest) (apitypes.ExploreRows, error) {
	if err := explore.Normalize(&q); err != nil {
		return apitypes.ExploreRows{}, err
	}
	db, ctx, release, err := s.beginExplore(ctx, ref)
	if err != nil {
		return apitypes.ExploreRows{}, err
	}
	defer release()
	if db.Engine == engineSQLite {
		return s.sqliteRows(ctx, db, q)
	}
	if db.Engine == engineMySQL {
		return s.mysqlRows(ctx, db, q)
	}
	if q.Schema == "" {
		q.Schema = "public"
	}
	lines, err := s.psqlScript(ctx, db, tableScript, []string{"schema=" + q.Schema, "table=" + q.Table})
	if err != nil {
		return apitypes.ExploreRows{}, err
	}
	t, err := parseTable(lines)
	if err != nil {
		return apitypes.ExploreRows{}, err
	}
	page := t.page(q)
	script, vars, err := rowsScript(q, t, page)
	if err != nil {
		return page, err
	}
	if lines, err = s.psqlScript(ctx, db, script, vars); err != nil {
		return page, err
	}
	return withRows(page, lines, q.Limit)
}

// withRows adds to a page the rows a server printed for it: one more than the limit when there is a next page.
func withRows(page apitypes.ExploreRows, lines []string, limit int) (apitypes.ExploreRows, error) {
	var err error
	if page.Rows, err = parseRows(lines, len(page.Columns)); err != nil {
		return page, classify(ErrServer, err)
	}
	if len(page.Rows) > limit {
		page.Rows, page.More = page.Rows[:limit], true
	}
	return page, nil
}

// --- SQLite ---------------------------------------------------------------------------------------------------

// sqliteExplore runs `sqlite-explore` on the file: the overview, or the page q asks for. A refusal it printed is
// returned as the error it stands for.
func (s *Service) sqliteExplore(ctx context.Context, db resolved, q *apitypes.ExploreRowsRequest) ([]string, error) {
	if err := s.ensureImage(ctx, agentImage, nil); err != nil {
		return nil, classify(ErrServer, err)
	}
	args := []string{"sqlite-explore"}
	if q != nil {
		b, err := json.Marshal(q)
		if err != nil {
			return nil, err
		}
		args = append(args, "--rows", string(b))
	}
	lines, err := s.agentRun(ctx, db, "", []string{db.mount + ":" + dataMount}, append(args, liveFile(db))...)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, classify(ErrServer, err)
	}
	for _, l := range lines {
		var r explore.Refusal
		if strings.HasPrefix(l, "{") && json.Unmarshal([]byte(l), &r) == nil && r.Refused != "" {
			return nil, r.Err()
		}
	}
	return lines, nil
}

func (s *Service) sqliteRows(ctx context.Context, db resolved, q apitypes.ExploreRowsRequest) (apitypes.ExploreRows, error) {
	var page apitypes.ExploreRows
	lines, err := s.sqliteExplore(ctx, db, &q)
	if err != nil {
		return page, err
	}
	if err := decodeFirst(lines, &page); err != nil {
		return page, classify(ErrServer, err)
	}
	page.Rows = [][]apitypes.ExploreCell{}
	for _, l := range lines {
		if !strings.HasPrefix(l, "[") {
			continue
		}
		var row []apitypes.ExploreCell
		if err := json.Unmarshal([]byte(l), &row); err != nil || len(row) != len(page.Columns) {
			return page, classify(ErrServer, errors.New("sqlite-explore printed a row that could not be read"))
		}
		page.Rows = append(page.Rows, row)
	}
	return page, nil
}

// decodeFirst reads the first line of JSON object a command printed into v.
func decodeFirst(lines []string, v any) error {
	for _, l := range lines {
		if strings.HasPrefix(l, "{") {
			return json.Unmarshal([]byte(l), v)
		}
	}
	return errors.New("the explorer printed no answer")
}

// --- PostgreSQL -----------------------------------------------------------------------------------------------

// psqlScript runs a script of the explorer with psql in a throwaway container, vars ("name=value") set as psql variables,
// and returns what it printed. An ERROR of the server is a QueryError; anything else (the server cannot be reached, the
// password is refused) is ErrServer, whose text stays in the agent's log.
func (s *Service) psqlScript(ctx context.Context, db resolved, script string, vars []string) ([]string, error) {
	image, err := s.psqlImage(ctx, db)
	if err != nil {
		return nil, err
	}
	if err := s.ensureImage(ctx, image, nil); err != nil {
		return nil, classify(ErrServer, err)
	}
	// The script is the variable's value, printed by the shell's builtin: it is in no argument of a process, and the
	// arguments after "psql" reach psql as they are, never read by the shell.
	cmd := []string{"sh", "-c", `printf '%s\n' "$KEELSON_SQL" | psql "$@"`, "psql"}
	cmd = append(cmd, conn(db, db.Database)...)
	cmd = append(cmd, "-X", "-q", "-At", "-v", "ON_ERROR_STOP=1")
	for _, v := range vars {
		cmd = append(cmd, "-v", v)
	}
	cmd = append(cmd, "-f", "-")
	env := append(pgEnv(db), "PGAPPNAME=keelson-explorer", "KEELSON_SQL="+script)
	lines, err := s.throwaway(ctx, db, docker.ContainerSpec{Image: image, Env: env, Cmd: cmd, NetworkMode: db.Network, User: s.user})
	switch {
	case err == nil:
		return lines, nil
	case ctx.Err() != nil:
		return nil, ctx.Err()
	}
	if msg := serverError(lines); msg != "" {
		return nil, &QueryError{Msg: msg}
	}
	// What was printed may hold rows: the log gets psql's own complaint (it could not connect), not the last line.
	for _, l := range lines {
		if strings.Contains(l, "psql: error") {
			return nil, classify(ErrServer, errors.New(l))
		}
	}
	if len(lines) > 0 {
		err = errors.New("psql failed")
	}
	return nil, classify(ErrServer, err)
}

// psqlImage is the client the explorer reads a server with: its own version's, unless that psql has no \bind.
func (s *Service) psqlImage(ctx context.Context, db resolved) (string, error) {
	image, err := s.clientImage(ctx, db)
	if err != nil {
		return "", classify(ErrServer, err)
	}
	var major int
	if _, err := fmt.Sscanf(image, "postgres:%d-alpine", &major); err != nil || major < psqlBindMajor {
		return probeImage, nil
	}
	return image, nil
}

// serverError is the message of the first ERROR the server sent, "" when there is none (psql could not connect: that
// line names the host, and stays in the log).
func serverError(lines []string) string {
	for _, l := range lines {
		// A row is a JSON line, whatever its text says.
		if strings.HasPrefix(l, "[") || strings.HasPrefix(l, "{") {
			continue
		}
		if _, msg, ok := strings.Cut(l, "ERROR:"); ok {
			return strings.TrimSpace(msg)
		}
	}
	return ""
}

// beginReadOnly opens the transaction every script of the explorer runs in, and its bounds. The scripts end with a
// ROLLBACK: nothing they could have done is kept.
var beginReadOnly = fmt.Sprintf(`BEGIN TRANSACTION READ ONLY;
SET LOCAL statement_timeout = %d;
SET LOCAL lock_timeout = 1000;
SET LOCAL idle_in_transaction_session_timeout = %d;
`, explore.StatementTimeout.Milliseconds(), 2*explore.StatementTimeout.Milliseconds())

// relkinds are the relations the explorer lists: tables, partitioned tables, views, materialized views, foreign tables.
const relkinds = `('r', 'p', 'v', 'm', 'f')`

// overviewScript prints one line of JSON about the server, then one per table, biggest first. Its sessions are those of
// the database, the explorer's own left out; a long query is one that has run for more than a minute.
var overviewScript = beginReadOnly + `SELECT jsonb_build_object(
	'kind', 'server',
	'version', current_setting('server_version'),
	'database', current_database(),
	'size_bytes', pg_database_size(current_database()),
	'connections', (SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()),
	'max_connections', current_setting('max_connections')::int,
	'started_at', pg_postmaster_start_time(),
	'long_queries', (SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()
		AND state = 'active' AND query_start < now() - interval '1 minute'))::text;
SELECT jsonb_build_object(
	'kind', 'table',
	'schema', n.nspname,
	'name', c.relname,
	'relkind', c.relkind,
	'rows', CASE WHEN c.relkind IN ('v', 'f') THEN NULL WHEN c.reltuples >= 0 THEN c.reltuples::bigint ELSE s.n_live_tup END,
	'size_bytes', CASE WHEN c.relkind IN ('r', 'm', 'p') THEN pg_total_relation_size(c.oid) END,
	'indexes', (SELECT count(*) FROM pg_index i WHERE i.indrelid = c.oid))::text
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace LEFT JOIN pg_stat_all_tables s ON s.relid = c.oid
WHERE c.relkind IN ` + relkinds + ` AND NOT c.relispartition
	AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg\_toast%' AND n.nspname NOT LIKE 'pg\_temp\_%'
	AND has_table_privilege(c.oid, 'SELECT')
ORDER BY pg_total_relation_size(c.oid) DESC, n.nspname, c.relname
LIMIT ` + strconv.Itoa(explore.MaxTables+1) + `;
ROLLBACK;
`

// tableScript prints one line of JSON about the table the variables schema and table name, or nothing when there is no
// such table the role may read: its kind, its columns (with the base type of a domain), its primary key and its indexes.
var tableScript = beginReadOnly + `SELECT jsonb_build_object(
	'relkind', c.relkind,
	'columns', (SELECT coalesce(jsonb_agg(jsonb_build_object(
			'name', a.attname,
			'type', format_type(a.atttypid, a.atttypmod),
			'base', bt.typname,
			'nullable', NOT a.attnotnull,
			'default', pg_get_expr(d.adbin, d.adrelid)) ORDER BY a.attnum), '[]')
		FROM pg_attribute a JOIN pg_type t ON t.oid = a.atttypid
		JOIN pg_type bt ON bt.oid = CASE WHEN t.typtype = 'd' THEN t.typbasetype ELSE t.oid END
		LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
		WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped),
	'primary_key', (SELECT coalesce(jsonb_agg(a.attname ORDER BY k.ord), '[]')
		FROM pg_index i CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord)
		JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
		WHERE i.indrelid = c.oid AND i.indisprimary),
	'indexes', (SELECT coalesce(jsonb_agg(jsonb_build_object(
			'name', ic.relname,
			'definition', pg_get_indexdef(i.indexrelid),
			'unique', i.indisunique,
			'primary', i.indisprimary,
			'columns', (SELECT jsonb_agg(pg_get_indexdef(i.indexrelid, k, true) ORDER BY k) FROM generate_series(1, i.indnkeyatts) AS k)) ORDER BY ic.relname), '[]')
		FROM pg_index i JOIN pg_class ic ON ic.oid = i.indexrelid WHERE i.indrelid = c.oid))::text
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = $1 AND c.relname = $2 AND c.relkind IN ` + relkinds + ` AND has_table_privilege(c.oid, 'SELECT')
\bind :schema :table \g
ROLLBACK;
`

var relkindNames = map[string]apitypes.TableKind{
	"r": apitypes.TableKindTable, "p": apitypes.TableKindPartitioned, "v": apitypes.TableKindView,
	"m": apitypes.TableKindMaterialized, "f": apitypes.TableKindForeign,
}

// parseOverview reads what overviewScript printed.
func parseOverview(lines []string) (apitypes.DatabaseOverview, error) {
	out := apitypes.DatabaseOverview{Engine: enginePostgres, Tables: []apitypes.ExploreTable{}}
	server := false
	for _, l := range lines {
		if !strings.HasPrefix(l, "{") {
			continue
		}
		var v struct {
			Kind           string    `json:"kind"`
			Version        string    `json:"version"`
			Database       string    `json:"database"`
			SizeBytes      *int64    `json:"size_bytes"`
			Connections    int       `json:"connections"`
			MaxConnections int       `json:"max_connections"`
			StartedAt      time.Time `json:"started_at"`
			LongQueries    int       `json:"long_queries"`
			Schema         string    `json:"schema"`
			Name           string    `json:"name"`
			Relkind        string    `json:"relkind"`
			Rows           *int64    `json:"rows"`
			Indexes        int       `json:"indexes"`
		}
		if err := json.Unmarshal([]byte(l), &v); err != nil {
			return out, fmt.Errorf("read the overview: %w", err)
		}
		switch v.Kind {
		case "server":
			server = true
			out.ServerVersion, _, _ = strings.Cut(v.Version, " ")
			out.Database = v.Database
			if v.SizeBytes != nil {
				out.SizeBytes = *v.SizeBytes
			}
			out.Connections, out.MaxConnections, out.LongQueries = &v.Connections, &v.MaxConnections, &v.LongQueries
			out.StartedAt = &v.StartedAt
		case "table":
			if len(out.Tables) == explore.MaxTables {
				out.TablesCapped = true
				continue
			}
			t := apitypes.ExploreTable{Schema: v.Schema, Name: v.Name, Kind: relkindNames[v.Relkind], SizeBytes: v.SizeBytes, Indexes: v.Indexes, RowCount: apitypes.RowsUnknown}
			if v.Rows != nil {
				t.Rows, t.RowCount = *v.Rows, apitypes.RowsEstimated
			}
			out.Tables = append(out.Tables, t)
		}
	}
	if !server {
		return out, errors.New("the server printed no overview")
	}
	return out, nil
}

// pgTable is a table as the catalogue describes it.
type pgTable struct {
	Relkind string `json:"relkind"`
	Columns []struct {
		Name     string  `json:"name"`
		Type     string  `json:"type"`
		Base     string  `json:"base"`
		Nullable bool    `json:"nullable"`
		Default  *string `json:"default"`
	} `json:"columns"`
	PrimaryKey []string `json:"primary_key"`
	Indexes    []struct {
		Name       string   `json:"name"`
		Definition string   `json:"definition"`
		Unique     bool     `json:"unique"`
		Primary    bool     `json:"primary"`
		Columns    []string `json:"columns"`
	} `json:"indexes"`
}

// parseTable reads what tableScript printed: no line is a table that does not exist, or that the role may not read.
func parseTable(lines []string) (pgTable, error) {
	for _, l := range lines {
		if !strings.HasPrefix(l, "{") {
			continue
		}
		var t pgTable
		if err := json.Unmarshal([]byte(l), &t); err != nil {
			return t, classify(ErrServer, fmt.Errorf("read the table: %w", err))
		}
		return t, nil
	}
	return pgTable{}, explore.ErrUnknownTable
}

// page is the answer to q without its rows yet.
func (t pgTable) page(q apitypes.ExploreRowsRequest) apitypes.ExploreRows {
	keys := map[string]bool{}
	for _, k := range t.PrimaryKey {
		keys[k] = true
	}
	out := apitypes.ExploreRows{
		Schema: q.Schema, Table: q.Table, Kind: relkindNames[t.Relkind], Offset: q.Offset, Limit: q.Limit, Revealed: q.Reveal,
		Columns: make([]apitypes.ExploreColumn, 0, len(t.Columns)), Indexes: make([]apitypes.ExploreIndex, 0, len(t.Indexes)),
		OrderBy: append([]string{}, t.PrimaryKey...), Rows: [][]apitypes.ExploreCell{},
	}
	for _, c := range t.Columns {
		out.Columns = append(out.Columns, apitypes.ExploreColumn{
			Name: c.Name, Type: c.Type, Nullable: c.Nullable, Default: c.Default, PrimaryKey: keys[c.Name],
			Sensitive: explore.Sensitive(c.Name), Binary: c.Base == "bytea",
		})
	}
	for _, ix := range t.Indexes {
		cols := ix.Columns
		if cols == nil {
			cols = []string{}
		}
		out.Indexes = append(out.Indexes, apitypes.ExploreIndex{Name: ix.Name, Columns: cols, Unique: ix.Unique, Primary: ix.Primary, Definition: ix.Definition})
	}
	return out
}

// pgIdent quotes a name the catalogue gave as an identifier.
func pgIdent(name string) string { return `"` + strings.ReplaceAll(name, `"`, `""`) + `"` }

// rowsScript is the script that prints the page q asks for, one line per row, and its psql variables. Each row is a JSON
// array with one element per column: null for NULL, 0 for a hidden value (which is never selected), [head, bytes] for a
// value whose text starts with head (at most explore.CellBytes characters) and is bytes long, [null, bytes] for a binary
// one. One row more than the limit is asked for, to tell whether there is a next page.
func rowsScript(q apitypes.ExploreRowsRequest, t pgTable, page apitypes.ExploreRows) (string, []string, error) {
	col, err := explore.Check(q, page.Columns)
	if err != nil {
		return "", nil, err
	}
	cells := make([]string, len(page.Columns))
	for i, c := range page.Columns {
		id := pgIdent(c.Name)
		switch {
		case c.Sensitive && !q.Reveal:
			cells[i] = fmt.Sprintf("CASE WHEN %s IS NULL THEN NULL ELSE '0'::json END", id)
		case c.Binary:
			cells[i] = fmt.Sprintf("CASE WHEN %[1]s IS NULL THEN NULL ELSE json_build_array(NULL, octet_length(%[1]s)) END", id)
		default:
			cells[i] = fmt.Sprintf("CASE WHEN %[1]s IS NULL THEN NULL ELSE json_build_array(left(%[1]s::text, %[2]d), octet_length(%[1]s::text)) END", id, explore.CellBytes)
		}
	}
	var b strings.Builder
	b.WriteString(beginReadOnly)
	// ARRAY[] and not json_build_array: a function takes at most 100 arguments, a table may have more columns.
	fmt.Fprintf(&b, "SELECT array_to_json(ARRAY[%s]::json[])::text FROM %s.%s", strings.Join(cells, ", "), pgIdent(q.Schema), pgIdent(q.Table))
	var vars []string
	if f := q.Filter; f != nil {
		id := pgIdent(f.Column)
		base := ""
		for _, c := range t.Columns {
			if c.Name == col.Name {
				base = c.Base
			}
		}
		value := f.Value
		switch {
		case f.Op == apitypes.FilterContains:
			fmt.Fprintf(&b, " WHERE %s::text ILIKE $1", id)
			value = explore.LikePattern(f.Value)
		default:
			typed, err := explore.TypedValue(base, f.Value)
			if err != nil {
				return "", nil, err
			}
			if typed {
				// base is one of the few type names TypedValue knows, not text from the request.
				fmt.Fprintf(&b, " WHERE %s = $1::%s", id, base)
			} else {
				fmt.Fprintf(&b, " WHERE %s::text = $1", id)
			}
		}
		vars = append(vars, "filter="+value)
	}
	switch {
	case len(page.OrderBy) > 0:
		keys := make([]string, len(page.OrderBy))
		for i, k := range page.OrderBy {
			keys[i] = pgIdent(k)
		}
		b.WriteString(" ORDER BY " + strings.Join(keys, ", "))
	case t.Relkind == "r" || t.Relkind == "m":
		b.WriteString(" ORDER BY ctid")
	case t.Relkind == "p":
		b.WriteString(" ORDER BY tableoid, ctid")
	}
	fmt.Fprintf(&b, " LIMIT %d OFFSET %d", q.Limit+1, q.Offset)
	if vars != nil {
		b.WriteString(" \\bind :filter \\g\n")
	} else {
		b.WriteString(";\n")
	}
	b.WriteString("ROLLBACK;\n")
	return b.String(), vars, nil
}

// parseRows reads the rows rowsScript printed.
func parseRows(lines []string, columns int) ([][]apitypes.ExploreCell, error) {
	rows := [][]apitypes.ExploreCell{}
	for _, l := range lines {
		if !strings.HasPrefix(l, "[") {
			continue
		}
		var raw []json.RawMessage
		if err := json.Unmarshal([]byte(l), &raw); err != nil || len(raw) != columns {
			return nil, errors.New("a row could not be read (is it wider than a line of the container's log?)")
		}
		row := make([]apitypes.ExploreCell, columns)
		for i, r := range raw {
			cell, err := pgCell(r)
			if err != nil {
				return nil, err
			}
			row[i] = cell
		}
		rows = append(rows, row)
	}
	return rows, nil
}

// pgCell reads one cell of a row. Its errors never quote the value: they go to the agent's log.
func pgCell(r json.RawMessage) (apitypes.ExploreCell, error) {
	switch string(r) {
	case "null":
		return apitypes.ExploreCell{Null: true}, nil
	case "0":
		return apitypes.ExploreCell{Hidden: true}, nil
	}
	errCell := errors.New("a cell could not be read")
	var pair []json.RawMessage
	if json.Unmarshal(r, &pair) != nil || len(pair) != 2 {
		return apitypes.ExploreCell{}, errCell
	}
	var size int64
	if json.Unmarshal(pair[1], &size) != nil {
		return apitypes.ExploreCell{}, errCell
	}
	if string(pair[0]) == "null" {
		return explore.Binary(size), nil
	}
	var head string
	if json.Unmarshal(pair[0], &head) != nil {
		return apitypes.ExploreCell{}, errCell
	}
	return explore.TextCell(head, size), nil
}
