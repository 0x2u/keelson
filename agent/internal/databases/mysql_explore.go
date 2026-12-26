package databases

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/explore"
	"github.com/0x2u/keelson/agent/internal/platformdb"
)

// The explorer of a MySQL database: scripts the client reads on its standard input, like those of PostgreSQL. What a
// request decides reaches a statement as hexadecimal digits, as a name the catalogue gave back, or as a number the agent
// checked.

// beginMySQLRead opens the transaction every script runs in, and its bounds.
var beginMySQLRead = fmt.Sprintf("SET SESSION max_execution_time = %d, lock_wait_timeout = 1, information_schema_stats_expiry = 0;\nSTART TRANSACTION READ ONLY;\n",
	explore.StatementTimeout.Milliseconds())

// mysqlText is a value of a request as an expression.
func mysqlText(v string) string {
	if v == "" {
		return "''"
	}
	return "CONVERT(0x" + hex.EncodeToString([]byte(v)) + " USING utf8mb4)"
}

// mysqlFailure is what the server answers to a statement it refuses; a failure to connect says no line.
var mysqlFailure = regexp.MustCompile(`^ERROR \d+ \(\w+\) at line \d+: (.*)`)

// mysqlScript runs a script of the explorer, and returns what it printed. Its errors are those of psqlScript.
func (s *Service) mysqlScript(ctx context.Context, db resolved, script string) ([]string, error) {
	if err := s.ensureImage(ctx, platformdb.MySQLImage, nil); err != nil {
		return nil, classify(ErrServer, err)
	}
	cmd := append([]string{"sh", "-c", `printf '%s\n' "$KEELSON_SQL" | "$@"`, "mysql"}, mysqlClient("mysql", db, "--connect-timeout=15", "-N", "-B", "--raw", db.Database)...)
	lines, err := s.my(ctx, db, nil, cmd, "KEELSON_SQL="+script)
	switch {
	case err == nil:
		return lines, nil
	case ctx.Err() != nil:
		return nil, ctx.Err()
	}
	// What was printed may hold rows: only the client's own complaint is kept.
	for _, l := range lines {
		if m := mysqlFailure.FindStringSubmatch(l); m != nil {
			return nil, &QueryError{Msg: m[1]}
		}
		if strings.HasPrefix(l, "ERROR ") {
			return nil, classify(ErrServer, errors.New(l))
		}
	}
	if len(lines) > 0 {
		err = errors.New("mysql failed")
	}
	return nil, classify(ErrServer, err)
}

// mysqlOverview prints a line of JSON about the server, one per table, biggest first, and how long the server has run. The
// sessions are those its user may see: its own.
var mysqlOverview = beginMySQLRead + `SELECT JSON_OBJECT(
	'kind', 'server',
	'version', VERSION(),
	'database', DATABASE(),
	'size_bytes', (SELECT CAST(COALESCE(SUM(DATA_LENGTH + INDEX_LENGTH), 0) AS UNSIGNED) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()),
	'connections', (SELECT COUNT(*) FROM information_schema.PROCESSLIST WHERE DB = DATABASE() AND ID <> CONNECTION_ID()),
	'max_connections', @@max_connections,
	'long_queries', (SELECT COUNT(*) FROM information_schema.PROCESSLIST WHERE DB = DATABASE() AND ID <> CONNECTION_ID() AND COMMAND <> 'Sleep' AND TIME > 60));
SELECT JSON_OBJECT(
	'kind', 'table',
	'name', t.TABLE_NAME,
	'type', t.TABLE_TYPE,
	'rows', t.TABLE_ROWS,
	'size_bytes', t.DATA_LENGTH + t.INDEX_LENGTH,
	'indexes', (SELECT COUNT(DISTINCT i.INDEX_NAME) FROM information_schema.STATISTICS i WHERE i.TABLE_SCHEMA = t.TABLE_SCHEMA AND i.TABLE_NAME = t.TABLE_NAME))
FROM information_schema.TABLES t WHERE t.TABLE_SCHEMA = DATABASE()
ORDER BY t.DATA_LENGTH + t.INDEX_LENGTH DESC, t.TABLE_NAME
LIMIT ` + strconv.Itoa(explore.MaxTables+1) + `;
SHOW GLOBAL STATUS LIKE 'Uptime';
ROLLBACK;
`

func mysqlKind(tableType string) apitypes.TableKind {
	if strings.Contains(tableType, "VIEW") {
		return apitypes.TableKindView
	}
	return apitypes.TableKindTable
}

// parseMySQLOverview reads what mysqlOverview printed at now.
func parseMySQLOverview(lines []string, now time.Time) (apitypes.DatabaseOverview, error) {
	out := apitypes.DatabaseOverview{Engine: engineMySQL, Tables: []apitypes.ExploreTable{}}
	server := false
	for _, l := range lines {
		if text, ok := strings.CutPrefix(l, "Uptime\t"); ok {
			if seconds, err := strconv.ParseInt(strings.TrimSpace(text), 10, 64); err == nil {
				at := now.Add(-time.Duration(seconds) * time.Second).UTC().Truncate(time.Second)
				out.StartedAt = &at
			}
			continue
		}
		if !strings.HasPrefix(l, "{") {
			continue
		}
		var v struct {
			Kind           string `json:"kind"`
			Version        string `json:"version"`
			Database       string `json:"database"`
			SizeBytes      *int64 `json:"size_bytes"`
			Connections    int    `json:"connections"`
			MaxConnections int    `json:"max_connections"`
			LongQueries    int    `json:"long_queries"`
			Name           string `json:"name"`
			Type           string `json:"type"`
			Rows           *int64 `json:"rows"`
			Indexes        int    `json:"indexes"`
		}
		if err := json.Unmarshal([]byte(l), &v); err != nil {
			return out, fmt.Errorf("read the overview: %w", err)
		}
		switch v.Kind {
		case "server":
			server = true
			out.ServerVersion, out.Database = v.Version, v.Database
			if v.SizeBytes != nil {
				out.SizeBytes = *v.SizeBytes
			}
			out.Connections, out.MaxConnections, out.LongQueries = &v.Connections, &v.MaxConnections, &v.LongQueries
		case "table":
			if len(out.Tables) == explore.MaxTables {
				out.TablesCapped = true
				continue
			}
			t := apitypes.ExploreTable{Schema: mysqlSchema, Name: v.Name, Kind: mysqlKind(v.Type), SizeBytes: v.SizeBytes, Indexes: v.Indexes, RowCount: apitypes.RowsUnknown}
			if v.Rows != nil && t.Kind == apitypes.TableKindTable {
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

// mysqlSchema is what the explorer answers where another engine has a schema: like a SQLite file, a database has one.
const mysqlSchema = "main"

// mysqlTableScript prints a line of JSON about the table, then one per column and one per part of an index; nothing when
// there is no such table.
func mysqlTableScript(table string) string {
	where := " WHERE TABLE_SCHEMA = DATABASE() AND HEX(TABLE_NAME) = '" + strings.ToUpper(hex.EncodeToString([]byte(table))) + "'"
	return beginMySQLRead +
		"SELECT JSON_OBJECT('kind', 'table', 'type', TABLE_TYPE) FROM information_schema.TABLES" + where + ";\n" +
		"SELECT JSON_OBJECT('kind', 'column', 'name', COLUMN_NAME, 'type', COLUMN_TYPE, 'base', DATA_TYPE, 'nullable', IS_NULLABLE, 'default', COLUMN_DEFAULT) FROM information_schema.COLUMNS" + where + " ORDER BY ORDINAL_POSITION;\n" +
		"SELECT JSON_OBJECT('kind', 'index', 'name', INDEX_NAME, 'column', COALESCE(COLUMN_NAME, EXPRESSION), 'non_unique', NON_UNIQUE) FROM information_schema.STATISTICS" + where + " ORDER BY INDEX_NAME, SEQ_IN_INDEX;\n" +
		"ROLLBACK;\n"
}

// parseMySQLTable reads what mysqlTableScript printed: the page of q without its rows, and the types of its columns.
func parseMySQLTable(lines []string, q apitypes.ExploreRowsRequest) (page apitypes.ExploreRows, types map[string]string, err error) {
	page = apitypes.ExploreRows{
		Schema: mysqlSchema, Table: q.Table, Offset: q.Offset, Limit: q.Limit, Revealed: q.Reveal,
		Columns: []apitypes.ExploreColumn{}, Indexes: []apitypes.ExploreIndex{}, OrderBy: []string{}, Rows: [][]apitypes.ExploreCell{},
	}
	types = map[string]string{}
	for _, l := range lines {
		if !strings.HasPrefix(l, "{") {
			continue
		}
		var v struct {
			Kind      string  `json:"kind"`
			Type      string  `json:"type"`
			Name      string  `json:"name"`
			Base      string  `json:"base"`
			Nullable  string  `json:"nullable"`
			Default   *string `json:"default"`
			Column    string  `json:"column"`
			NonUnique int     `json:"non_unique"`
		}
		if err := json.Unmarshal([]byte(l), &v); err != nil {
			return page, nil, classify(ErrServer, fmt.Errorf("read the table: %w", err))
		}
		switch v.Kind {
		case "table":
			page.Kind = mysqlKind(v.Type)
		case "column":
			types[v.Name] = v.Base
			page.Columns = append(page.Columns, apitypes.ExploreColumn{
				Name: v.Name, Type: v.Type, Nullable: v.Nullable == "YES", Default: v.Default, Sensitive: explore.Sensitive(v.Name), Binary: mysqlBinary(v.Base),
			})
		case "index":
			primary := v.Name == "PRIMARY"
			if n := len(page.Indexes); n == 0 || page.Indexes[n-1].Name != v.Name {
				page.Indexes = append(page.Indexes, apitypes.ExploreIndex{Name: v.Name, Columns: []string{}, Unique: v.NonUnique == 0, Primary: primary})
			}
			last := &page.Indexes[len(page.Indexes)-1]
			last.Columns = append(last.Columns, v.Column)
			if primary {
				page.OrderBy = append(page.OrderBy, v.Column)
				for i := range page.Columns {
					page.Columns[i].PrimaryKey = page.Columns[i].PrimaryKey || page.Columns[i].Name == v.Column
				}
			}
		}
	}
	if page.Kind == "" {
		return page, nil, explore.ErrUnknownTable
	}
	return page, types, nil
}

// mysqlBinary says the values of a type are bytes, not text.
func mysqlBinary(base string) bool {
	switch base {
	case "binary", "varbinary", "tinyblob", "blob", "mediumblob", "longblob", "bit", "geometry", "point", "linestring", "polygon",
		"multipoint", "multilinestring", "multipolygon", "geomcollection", "geometrycollection", "vector":
		return true
	}
	return false
}

// mysqlNumber is the type explore.TypedValue knows a number of this type by, "" for what is compared as text.
func mysqlNumber(base string) string {
	switch base {
	case "tinyint", "smallint", "mediumint", "int", "bigint", "year":
		return "int8"
	case "decimal", "float", "double":
		return "numeric"
	}
	return ""
}

// mysqlRowsScript prints the page, a line per row in the form parseRows reads (see rowsScript).
func mysqlRowsScript(q apitypes.ExploreRowsRequest, page apitypes.ExploreRows, types map[string]string) (string, error) {
	col, err := explore.Check(q, page.Columns)
	if err != nil {
		return "", err
	}
	cells := make([]string, len(page.Columns))
	for i, c := range page.Columns {
		id := myIdent(c.Name)
		switch {
		case c.Sensitive && !q.Reveal:
			cells[i] = fmt.Sprintf("IF(%s IS NULL, NULL, 0)", id)
		case c.Binary:
			cells[i] = fmt.Sprintf("IF(%[1]s IS NULL, NULL, JSON_ARRAY(NULL, LENGTH(%[1]s)))", id)
		default:
			cells[i] = fmt.Sprintf("IF(%[1]s IS NULL, NULL, JSON_ARRAY(LEFT(CAST(%[1]s AS CHAR), %[2]d), LENGTH(CAST(%[1]s AS CHAR))))", id, explore.CellBytes)
		}
	}
	var b strings.Builder
	b.WriteString(beginMySQLRead)
	fmt.Fprintf(&b, "SELECT JSON_ARRAY(%s) FROM %s", strings.Join(cells, ", "), myIdent(q.Table))
	if f := q.Filter; f != nil {
		id := myIdent(f.Column)
		if f.Op == apitypes.FilterContains {
			fmt.Fprintf(&b, " WHERE CAST(%s AS CHAR) COLLATE utf8mb4_0900_ai_ci LIKE %s", id, mysqlText(explore.LikePattern(f.Value)))
		} else {
			number, err := explore.TypedValue(mysqlNumber(types[col.Name]), f.Value)
			if err != nil {
				return "", err
			}
			if number { // digits, a sign and a point: TypedValue read them
				fmt.Fprintf(&b, " WHERE %s = %s", id, f.Value)
			} else {
				fmt.Fprintf(&b, " WHERE CAST(%s AS CHAR) COLLATE utf8mb4_bin = %s", id, mysqlText(f.Value))
			}
		}
	}
	if len(page.OrderBy) > 0 {
		keys := make([]string, len(page.OrderBy))
		for i, k := range page.OrderBy {
			keys[i] = myIdent(k)
		}
		b.WriteString(" ORDER BY " + strings.Join(keys, ", "))
	}
	fmt.Fprintf(&b, " LIMIT %d OFFSET %d;\nROLLBACK;\n", q.Limit+1, q.Offset)
	return b.String(), nil
}

func (s *Service) mysqlRows(ctx context.Context, db resolved, q apitypes.ExploreRowsRequest) (apitypes.ExploreRows, error) {
	lines, err := s.mysqlScript(ctx, db, mysqlTableScript(q.Table))
	if err != nil {
		return apitypes.ExploreRows{}, err
	}
	page, types, err := parseMySQLTable(lines, q)
	if err != nil {
		return apitypes.ExploreRows{}, err
	}
	script, err := mysqlRowsScript(q, page, types)
	if err != nil {
		return page, err
	}
	if lines, err = s.mysqlScript(ctx, db, script); err != nil {
		return page, err
	}
	return withRows(page, lines, q.Limit)
}
