// Package secrets keeps the secret values of a server: the secrets a project declares, written by scope, and the secret
// half of the connections (telegram/ops, s3/backups...).
//
// Values live only in files under the agent's data directory, never in its database, logs, audit log, events or errors:
// one file per scope under <data>/secrets, one per connection under <data>/connections, each mode 0600 in 0700
// directories and replaced atomically. The metadata the API reports (when a name last changed) sits beside each name in
// the same file, in comment lines, so a write is one atomic rename and the two can never disagree.
//
// A value is a Value: it prints as "[redacted]" with every fmt verb, as text and as JSON, so that a log line or an error
// that carries one by mistake does not leak it. Reveal is the only way to read it, and it is called where the value is
// handed to its consumer (a container, a build argument, an HTTP header).
package secrets

import (
	"fmt"
	"time"
)

// redacted is what a Value prints as.
const redacted = "[redacted]"

// Value is a secret value with where it came from. Its text forms never show the value.
type Value struct {
	value   string
	scope   Scope
	updated time.Time
}

// NewValue builds a Value. scope is the scope that holds it (the zero Scope for a connection's field), updated when it
// last changed.
func NewValue(value string, scope Scope, updated time.Time) Value {
	return Value{value: value, scope: scope, updated: updated}
}

// Reveal returns the value itself.
func (v Value) Reveal() string { return v.value }

// Scope is the scope that holds the value: for the result of Effective, the most precise one that has it.
func (v Value) Scope() Scope { return v.scope }

// Updated is when the value last changed.
func (v Value) Updated() time.Time { return v.updated }

// String is "[redacted]".
func (v Value) String() string { return redacted }

// GoString is "[redacted]".
func (v Value) GoString() string { return redacted }

// Format prints "[redacted]" for every verb: a plain String method would not stop %d, and %+v and %#v would print the
// fields.
func (v Value) Format(f fmt.State, _ rune) { _, _ = f.Write([]byte(redacted)) }

// MarshalText is "[redacted]".
func (v Value) MarshalText() ([]byte, error) { return []byte(redacted), nil }

// MarshalJSON is the string "[redacted]".
func (v Value) MarshalJSON() ([]byte, error) { return []byte(`"` + redacted + `"`), nil }
