// Package explore holds what the database explorer's two engines share: the bounds of a request, which columns are
// sensitive, how a value is cut, and how a refusal travels out of the container that reads a SQLite file. The statements
// themselves are the engines' own: PostgreSQL's are built by the databases package and run through psql, SQLite's run in
// the agent's hidden `sqlite-explore` command (package sqlitesnap).
//
// Every read is bounded: a page has at most MaxLimit rows, a cell at most CellBytes bytes, a statement runs for at most
// StatementTimeout, in a read-only transaction (or on a file opened read-only). The values of a sensitive column are not
// even selected unless the request reveals them.
package explore

import (
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/0x2u/keelson/agent/internal/apitypes"
)

const (
	// DefaultLimit and MaxLimit bound the rows of a page.
	DefaultLimit = 50
	MaxLimit     = 200
	// MaxOffset bounds how far a page may skip: deeper than that, a filter finds the rows faster.
	MaxOffset = 100_000
	// CellBytes is how much of a value a cell shows.
	CellBytes = 2048
	// MaxFilterBytes bounds the value of a filter.
	MaxFilterBytes = 1024
	// MaxNameBytes bounds a table, schema or column name (PostgreSQL's are 63 bytes; SQLite's have no limit).
	MaxNameBytes = 256
	// StatementTimeout bounds every statement the explorer runs.
	StatementTimeout = 5 * time.Second
	// MaxTables bounds the tables an overview lists.
	MaxTables = 1000
	// CountBound is where SQLite's count of the rows of a table stops: it reads every row it counts.
	CountBound = 1_000_000
)

// RequestError is a request the explorer refuses before it reads anything.
type RequestError struct{ Msg string }

func (e *RequestError) Error() string { return e.Msg }

// ErrUnknownTable answers a table that does not exist, or that the role may not read.
var ErrUnknownTable = errors.New("no such table")

// Refusal is the line the `sqlite-explore` command prints instead of an answer when the request names something the file
// does not have: the agent turns it back into ErrUnknownTable or a RequestError.
type Refusal struct {
	Refused string `json:"refused"`
	// Missing says the table does not exist.
	Missing bool `json:"missing,omitempty"`
}

// RefusalOf is the line for err, and false when err is not a refusal (a failure to read the file).
func RefusalOf(err error) (Refusal, bool) {
	var req *RequestError
	switch {
	case errors.Is(err, ErrUnknownTable):
		return Refusal{Refused: ErrUnknownTable.Error(), Missing: true}, true
	case errors.As(err, &req):
		return Refusal{Refused: req.Msg}, true
	}
	return Refusal{}, false
}

// Err is the error a refusal stands for.
func (r Refusal) Err() error {
	if r.Missing {
		return ErrUnknownTable
	}
	return &RequestError{Msg: r.Refused}
}

// Normalize fills the defaults of a request and refuses one out of bounds. It does not know the table: whether the filter's
// column exists, and may be filtered on, is Check's.
func Normalize(q *apitypes.ExploreRowsRequest) error {
	if q.Table == "" {
		return &RequestError{"table is required"}
	}
	for _, name := range []string{q.Schema, q.Table} {
		if len(name) > MaxNameBytes || !utf8.ValidString(name) || strings.ContainsRune(name, 0) {
			return &RequestError{"a table or schema name is at most 256 bytes of text"}
		}
	}
	switch {
	case q.Limit == 0:
		q.Limit = DefaultLimit
	case q.Limit < 1 || q.Limit > MaxLimit:
		return &RequestError{fmt.Sprintf("limit is 1 to %d", MaxLimit)}
	}
	if q.Offset < 0 || q.Offset > MaxOffset {
		return &RequestError{fmt.Sprintf("offset is 0 to %d: filter to reach rows further in", MaxOffset)}
	}
	if f := q.Filter; f != nil {
		if f.Op != apitypes.FilterEquals && f.Op != apitypes.FilterContains {
			return &RequestError{`filter.op is "equals" or "contains"`}
		}
		if f.Column == "" || len(f.Column) > MaxNameBytes {
			return &RequestError{"filter.column is required"}
		}
		if len(f.Value) > MaxFilterBytes || !utf8.ValidString(f.Value) || strings.ContainsRune(f.Value, 0) {
			return &RequestError{fmt.Sprintf("filter.value is at most %d bytes of text", MaxFilterBytes)}
		}
	}
	return nil
}

// Check refuses a filter on a column the table does not have, on a binary column, or on a sensitive one that is not
// revealed: an equality on a password hash would tell whether a guess is right. It returns the filtered column.
func Check(q apitypes.ExploreRowsRequest, cols []apitypes.ExploreColumn) (apitypes.ExploreColumn, error) {
	if q.Filter == nil {
		return apitypes.ExploreColumn{}, nil
	}
	for _, c := range cols {
		if c.Name != q.Filter.Column {
			continue
		}
		switch {
		case c.Binary:
			return c, &RequestError{fmt.Sprintf("%s is binary: it cannot be filtered on", c.Name)}
		case c.Sensitive && !q.Reveal:
			return c, &RequestError{fmt.Sprintf("%s is hidden: reveal it to filter on it", c.Name)}
		}
		return c, nil
	}
	return apitypes.ExploreColumn{}, &RequestError{fmt.Sprintf("the table has no column %q", q.Filter.Column)}
}

// sensitiveWords are the words of a column name that make it sensitive. A word is a run of letters and digits, split at
// underscores, punctuation and camelCase: "api_key" and "resetToken" are sensitive, "monkey" and "cardinality" are not.
var sensitiveWords = map[string]bool{
	"password": true, "passwd": true, "pass": true, "pwd": true, "hash": true, "hashed": true, "token": true, "secret": true,
	"key": true, "apikey": true, "salt": true, "otp": true, "totp": true, "iban": true, "card": true, "cvv": true, "cvc": true,
	"pin": true, "credential": true, "credentials": true, "ssn": true,
}

// sensitiveParts make a word sensitive wherever they are in it: "passwordhash", "accesstoken", "clientsecret".
var sensitiveParts = []string{"password", "passwd", "secret", "token"}

// Sensitive says a column's name looks like it holds a secret.
func Sensitive(column string) bool {
	for _, w := range words(column) {
		if sensitiveWords[w] {
			return true
		}
		for _, p := range sensitiveParts {
			if strings.Contains(w, p) {
				return true
			}
		}
	}
	return false
}

// words splits a name into its lower-case words.
func words(name string) []string {
	var (
		out  []string
		cur  []rune
		prev rune
	)
	flush := func() {
		if len(cur) > 0 {
			out = append(out, strings.ToLower(string(cur)))
			cur = cur[:0]
		}
	}
	for _, r := range name {
		switch {
		case !unicode.IsLetter(r) && !unicode.IsDigit(r):
			flush()
		case unicode.IsUpper(r) && prev != 0 && (unicode.IsLower(prev) || unicode.IsDigit(prev)):
			flush()
			cur = append(cur, r)
		default:
			cur = append(cur, r)
		}
		prev = r
	}
	flush()
	return out
}

// Cut is the cell of a text value: its first CellBytes bytes, cut between two characters, and its whole size when it was
// cut.
func Cut(s string) apitypes.ExploreCell {
	if len(s) <= CellBytes {
		return apitypes.ExploreCell{Value: &s}
	}
	n := CellBytes
	for n > 0 && !utf8.RuneStart(s[n]) {
		n--
	}
	head, size := s[:n], int64(len(s))
	return apitypes.ExploreCell{Value: &head, Truncated: true, SizeBytes: &size}
}

// Binary is the cell of a binary value: its size only.
func Binary(size int64) apitypes.ExploreCell { return apitypes.ExploreCell{SizeBytes: &size} }

// TextCell is the cell of a value of which the engine read the head (at most CellBytes characters) and measured the whole
// in bytes: cut when the whole is longer than what the cell shows.
func TextCell(head string, size int64) apitypes.ExploreCell {
	c := Cut(head)
	if size > int64(len(*c.Value)) {
		c.Truncated, c.SizeBytes = true, &size
	}
	return c
}

// LikePattern is the pattern of a "contains" filter: the value between two %, its own % _ and \ escaped with \.
func LikePattern(value string) string {
	return "%" + likeEscaper.Replace(value) + "%"
}

var likeEscaper = strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)

// Typed values: an equality on a column of these types compares as the type (an index can serve it), once the value is
// known to be one; any other column compares as text.
var (
	integerValue = regexp.MustCompile(`^-?[0-9]{1,19}$`)
	numericValue = regexp.MustCompile(`^-?[0-9]{1,100}(\.[0-9]{1,100})?$`)
	uuidValue    = regexp.MustCompile(`^(?i)[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$`)
	boolValue    = regexp.MustCompile(`^(?i)(true|false|t|f)$`)
)

// TypedValue says whether a value is one of a PostgreSQL base type the equality compares as itself, and refuses a value
// that cannot be one. ok is false for a type compared as text.
func TypedValue(baseType, value string) (ok bool, err error) {
	var re *regexp.Regexp
	var what string
	switch baseType {
	case "int2", "int4", "int8":
		re, what = integerValue, "an integer"
	case "numeric", "float4", "float8":
		re, what = numericValue, "a number"
	case "uuid":
		re, what = uuidValue, "a UUID"
	case "bool":
		re, what = boolValue, "true or false"
	default:
		return false, nil
	}
	if !re.MatchString(value) {
		return false, &RequestError{fmt.Sprintf("the column holds %s: %q is not one", what, value)}
	}
	return true, nil
}
