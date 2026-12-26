package apitypes

import "time"

// DatabaseOverview is GET /v2/services/{ref}/explore: what a database server says of itself and of its tables, read in
// a read-only session. It holds names, sizes and counts, never a row.
type DatabaseOverview struct {
	// Engine is the database service's: "postgres", "mysql" or "sqlite".
	Engine string `json:"engine"`
	// ServerVersion is the version of the server, or the version of SQLite that read the file.
	ServerVersion string `json:"server_version"`
	// Database is the name of the database on its server, or the file's name.
	Database  string `json:"database"`
	SizeBytes int64  `json:"size_bytes"`
	// Connections are the sessions open on the database now, the explorer's own left out; MaxConnections is the server's
	// limit. Absent for a file.
	Connections    *int `json:"connections,omitempty"`
	MaxConnections *int `json:"max_connections,omitempty"`
	// StartedAt is when the server started.
	StartedAt *time.Time `json:"started_at,omitempty"`
	// LongQueries are the queries running for more than a minute that the role can see (its own, unless it may read every
	// session's statistics). Absent for a file.
	LongQueries *int `json:"long_queries,omitempty"`
	// PageSize, PageCount and JournalMode describe a SQLite file.
	PageSize    int64  `json:"page_size,omitempty"`
	PageCount   int64  `json:"page_count,omitempty"`
	JournalMode string `json:"journal_mode,omitempty"`
	// Tables are the tables and views the role may read, biggest first; TablesCapped says there were more than were listed.
	Tables       []ExploreTable `json:"tables"`
	TablesCapped bool           `json:"tables_capped"`
}

// TableKind is what a relation of the explorer is.
type TableKind string

// The kinds of relation the explorer lists.
const (
	TableKindTable TableKind = "table"
	// TableKindPartitioned is a PostgreSQL table whose rows are in its partitions.
	TableKindPartitioned TableKind = "partitioned"
	TableKindView        TableKind = "view"
	// TableKindMaterialized is a PostgreSQL materialized view.
	TableKindMaterialized TableKind = "materialized"
	// TableKindForeign is a PostgreSQL foreign table.
	TableKindForeign TableKind = "foreign"
)

// RowCount says how a number of rows was found.
type RowCount string

// The ways a number of rows is known.
const (
	// RowsExact is a count of every row.
	RowsExact RowCount = "exact"
	// RowsEstimated is the server's estimate, from its statistics: no row was counted.
	RowsEstimated RowCount = "estimated"
	// RowsAtLeast is a count that stopped at a bound: there are at least that many rows.
	RowsAtLeast RowCount = "at_least"
	// RowsUnknown is a table nothing could be said of: never analysed, or a view.
	RowsUnknown RowCount = "unknown"
)

// ExploreTable is one table or view of a database.
type ExploreTable struct {
	// Schema is the PostgreSQL schema; "main" for the engines without any.
	Schema string    `json:"schema"`
	Name   string    `json:"name"`
	Kind   TableKind `json:"kind"`
	// Rows is the number of rows, as RowCount says it was found; 0 when unknown.
	Rows     int64    `json:"rows"`
	RowCount RowCount `json:"row_count"`
	// SizeBytes is the table with its indexes (and, for PostgreSQL, its TOAST); absent when the engine cannot tell.
	SizeBytes *int64 `json:"size_bytes,omitempty"`
	Indexes   int    `json:"indexes"`
}

// FilterOp is how a filter compares a column with its value.
type FilterOp string

// The comparisons of a filter.
const (
	// FilterEquals keeps the rows whose column is the value (compared as the column's type when it is a number, a
	// boolean or a UUID, else as text).
	FilterEquals FilterOp = "equals"
	// FilterContains keeps the rows whose column, as text, contains the value, ignoring case.
	FilterContains FilterOp = "contains"
)

// ExploreFilter narrows the rows of a table to those whose column matches a value. The value is sent to the database as
// a parameter, never as part of the statement.
type ExploreFilter struct {
	Column string   `json:"column"`
	Op     FilterOp `json:"op"`
	// Value is at most 1024 bytes.
	Value string `json:"value"`
}

// ExploreRowsRequest is the body of POST /v2/services/{ref}/explore/rows: one page of the rows of a table, read in a
// read-only transaction with a statement timeout. Every request is in the agent's audit log, with the table and the
// filter.
type ExploreRowsRequest struct {
	// Schema is the PostgreSQL schema, "public" when empty; the other engines ignore it.
	Schema string `json:"schema,omitempty"`
	Table  string `json:"table"`
	// Limit is the number of rows, 1 to 200; 50 when 0.
	Limit int `json:"limit,omitempty"`
	// Offset is the number of rows skipped, at most 100000.
	Offset int            `json:"offset,omitempty"`
	Filter *ExploreFilter `json:"filter,omitempty"`
	// Reveal shows the values of the columns whose name looks secret (password, token, key...); they are hidden otherwise,
	// and cannot be filtered on.
	Reveal bool `json:"reveal,omitempty"`
}

// ExploreColumn is one column of a table.
type ExploreColumn struct {
	Name string `json:"name"`
	// Type is the column's type as the engine writes it ("character varying(255)", "INTEGER").
	Type     string `json:"type"`
	Nullable bool   `json:"nullable"`
	// Default is the expression of the column's default, absent when it has none.
	Default    *string `json:"default,omitempty"`
	PrimaryKey bool    `json:"primary_key"`
	// Sensitive is a column whose name looks secret: its values are hidden unless the request reveals them.
	Sensitive bool `json:"sensitive"`
	// Binary is a bytea or blob column: its cells say only their size.
	Binary bool `json:"binary"`
}

// ExploreIndex is one index of a table.
type ExploreIndex struct {
	Name    string   `json:"name"`
	Columns []string `json:"columns"`
	Unique  bool     `json:"unique"`
	Primary bool     `json:"primary"`
	// Definition is the statement that would create the index, when the engine keeps it.
	Definition string `json:"definition,omitempty"`
}

// ExploreCell is one value of a row. Only one of Value, Null and Hidden says what it is; a binary value has neither and
// only its size.
type ExploreCell struct {
	// Value is the value as text, cut to its first 2048 bytes when Truncated.
	Value     *string `json:"value,omitempty"`
	Null      bool    `json:"null,omitempty"`
	Truncated bool    `json:"truncated,omitempty"`
	// SizeBytes is the size of a binary value, or of the whole text of a truncated one.
	SizeBytes *int64 `json:"size_bytes,omitempty"`
	// Hidden is the value of a sensitive column that was not revealed.
	Hidden bool `json:"hidden,omitempty"`
}

// ExploreRows is one page of the rows of a table, with what the table is made of.
type ExploreRows struct {
	Schema  string          `json:"schema"`
	Table   string          `json:"table"`
	Kind    TableKind       `json:"kind"`
	Columns []ExploreColumn `json:"columns"`
	Indexes []ExploreIndex  `json:"indexes"`
	// OrderBy are the columns the rows are ordered by: the primary key. Empty when the table has none: the rows are then in
	// the order they are stored (PostgreSQL's ctid, SQLite's rowid), or in none for a view.
	OrderBy []string `json:"order_by"`
	// Rows are the cells of each row, in the order of Columns.
	Rows   [][]ExploreCell `json:"rows"`
	Offset int             `json:"offset"`
	Limit  int             `json:"limit"`
	// More says there is at least one row after this page.
	More bool `json:"more"`
	// Revealed says the sensitive columns are shown.
	Revealed bool `json:"revealed"`
}
