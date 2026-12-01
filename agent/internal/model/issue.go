package model

import "fmt"

// Issue severities.
const (
	SeverityError   = "error"
	SeverityWarning = "warning"
)

// Issue is one problem found in a document: where, and what. A document with an error issue is refused whole.
type Issue struct {
	Severity string `json:"severity"`
	// Path says where, in the identifiers of the model: "shop", "shop/web", "shop/web@staging", then the key path:
	// "shop/web.run.health.path". For a problem in the YAML itself it starts with the document's own name.
	Path string `json:"path"`
	// Line is the 1-based line in the file, 0 when it is not known.
	Line    int    `json:"line,omitempty"`
	Message string `json:"message"`
	// Code is a stable name for a kind of problem: "unknown_key", "reserved", "unknown_capability", "bad_value"...
	// Tools (the dashboard's editor, tests) key on it instead of on the message.
	Code string `json:"code,omitempty"`
	// File is the file the issue is in, filled by the loader of a directory.
	File string `json:"file,omitempty"`
}

func (i Issue) Error() string {
	where := i.Path
	if i.Line > 0 {
		where = fmt.Sprintf("%s (line %d)", where, i.Line)
	}
	return where + ": " + i.Message
}

// Issues is what a loader returns when the document is refused.
type Issues []Issue

// Errors counts the error issues.
func (is Issues) Errors() int {
	n := 0
	for _, i := range is {
		if i.Severity == SeverityError {
			n++
		}
	}
	return n
}

func (is Issues) Error() string {
	msg := ""
	for k, i := range is {
		if k > 0 {
			msg += "; "
		}
		msg += i.Error()
	}
	return msg
}

// issue codes
const (
	CodeSyntax     = "syntax"
	CodeSchema     = "schema"
	CodeUnknownKey = "unknown_key"
	CodeReserved   = "reserved"
	CodeUnknown    = "unknown_capability"
	CodeBadValue   = "bad_value"
	CodeRequired   = "required"
	CodeReference  = "reference"
	CodeConflict   = "conflict"
	CodeDuplicate  = "duplicate"
	CodePrivilege  = "privilege"
	CodeBlocked    = "blocked"
)
