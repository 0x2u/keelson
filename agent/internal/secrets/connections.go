package secrets

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

// ErrNotFound is returned for a connection that has no secrets on this server.
var ErrNotFound = errors.New("connection not found")

// TokenField is the one field of a connection of type token.
const TokenField = "value"

// ConnectionInfo describes a stored connection: which of its secret fields have a value, never the values.
type ConnectionInfo struct {
	// Name is "<type>/<name>", such as telegram/ops.
	Name string `json:"name"`
	Type string `json:"type"`
	// Set lists the secret fields that have a value, sorted. For a variables connection, its keys.
	Set       []string  `json:"set"`
	UpdatedAt time.Time `json:"updated_at"`
}

func (s *Store) connectionPath(name string) (path, typ string, err error) {
	typ, n, err := model.SplitConnection(name)
	if err != nil {
		return "", "", fmt.Errorf("%w: %v", ErrBadName, err)
	}
	return filepath.Join(s.connRoot, typ, n), typ, nil
}

// requiredFields are the secret fields a stored connection of the type must have.
func requiredFields(ct model.ConnectionType) []string {
	if ct.Name == "token" {
		return []string{TokenField}
	}
	var out []string
	for _, f := range ct.Fields {
		if f.Secret && f.Required {
			out = append(out, f.Name)
		}
	}
	return out
}

// PutConnection writes secret fields of a connection, all or nothing, merging with what is stored: the first write must
// give every required secret field, a later one may rotate a single field. name is "<type>/<name>". Only the secret
// fields of the type are accepted (the others belong to server.yaml); a variables connection takes any variable names,
// a token connection the one field "value". A problem is an *InvalidError that never carries a value.
func (s *Store) PutConnection(name string, secrets map[string]string) error {
	return s.editConnection(name, secrets, nil)
}

// UnsetConnection removes secret fields of a connection, such as keys of a variables connection. A field the type
// requires cannot be removed: delete the connection instead.
func (s *Store) UnsetConnection(name string, fields ...string) error {
	return s.editConnection(name, nil, fields)
}

func (s *Store) editConnection(name string, set map[string]string, unset []string) error {
	path, typ, err := s.connectionPath(name)
	if err != nil {
		return err
	}
	refuse := func(format string, args ...any) error {
		return &InvalidError{Issues: []Issue{{Message: fmt.Sprintf(format, args...)}}}
	}
	ct, ok := model.ConnectionTypeByName(typ)
	switch {
	case !ok:
		return refuse("unknown connection type %q", typ)
	case ct.Scope != model.ScopeAgent:
		return refuse("a %s connection is used by the dashboard and is never stored on a server", typ)
	}
	now := s.now().UTC()
	return s.modify(path, func(cur map[string]entry) (bool, error) {
		if issues := s.checkConnection(ct, cur, set, unset); len(issues) > 0 {
			return false, &InvalidError{Issues: issues}
		}
		changed := false
		for _, f := range unset {
			if _, ok := cur[f]; ok {
				delete(cur, f)
				changed = true
			}
		}
		for f, v := range set {
			if e, ok := cur[f]; !ok || e.value != v {
				cur[f] = entry{value: v, updated: now}
				changed = true
			}
		}
		return changed, nil
	})
}

// checkConnection lists everything wrong with a change to the stored fields of a connection.
func (s *Store) checkConnection(ct model.ConnectionType, cur map[string]entry, set map[string]string, unset []string) []Issue {
	var issues []Issue
	add := func(name, format string, args ...any) {
		issues = append(issues, Issue{Name: name, Message: fmt.Sprintf(format, args...)})
	}
	// field says whether name may be stored in a connection of the type.
	field := func(name string) (model.ConnField, bool) {
		switch {
		case ct.Name == "token":
			if name != TokenField {
				add(name, "a token connection holds one value, in the field %q", TokenField)
				return model.ConnField{}, false
			}
		case ct.Free:
			if !ValidKey(name) {
				add(name, "not a valid variable name (upper case letters, digits and underscores, not starting with a digit)")
				return model.ConnField{}, false
			}
			if why := s.ReservedReason(name); why != "" {
				add(name, "is reserved: %s", why)
				return model.ConnField{}, false
			}
		default:
			f, ok := ct.Field(name)
			switch {
			case !ok:
				add(name, "is not a field of a %s connection", ct.Name)
				return f, false
			case !f.Secret:
				add(name, "is not secret: it belongs to server.yaml")
				return f, false
			}
			return f, true
		}
		return model.ConnField{}, true
	}

	next := map[string]int{}
	for n, e := range cur {
		next[n] = len(e.value)
	}
	for _, n := range unset {
		if _, ok := field(n); ok {
			delete(next, n)
		}
	}
	for n, v := range set {
		f, ok := field(n)
		if !ok {
			continue
		}
		switch {
		case v == "":
			add(n, "must not be empty")
		case valueProblem(v) != "":
			add(n, "%s", valueProblem(v))
		case f.Pattern != "":
			if m, err := regexp.MatchString(f.Pattern, v); err != nil || !m {
				add(n, "does not have the expected format")
			}
		}
		next[n] = len(v)
	}
	for _, n := range requiredFields(ct) {
		if _, ok := next[n]; !ok {
			add(n, "is required")
		}
	}
	if len(next) == 0 && len(unset) == 0 {
		add("", "there is nothing to store")
	}
	total := 0
	for n, size := range next {
		total += len(n) + size
	}
	if len(next) > MaxKeys || total > MaxScopeBytes {
		add("", "a connection holds at most %d values and %d KiB", MaxKeys, MaxScopeBytes>>10)
	}
	sort.SliceStable(issues, func(i, j int) bool { return issues[i].Name < issues[j].Name })
	return issues
}

// Connection returns the stored secret fields of a connection (ErrNotFound when there are none). The values stay Values
// until they are handed to their consumer; Fields turns them into the variables of a service.
func (s *Store) Connection(name string) (map[string]Value, error) {
	path, _, err := s.connectionPath(name)
	if err != nil {
		return nil, err
	}
	entries, exists, err := readFile(path)
	if err != nil {
		return nil, fmt.Errorf("read the secrets of %s: %w", name, err)
	}
	if !exists {
		return nil, fmt.Errorf("%w: %s", ErrNotFound, name)
	}
	out := make(map[string]Value, len(entries))
	for n, e := range entries {
		out[n] = NewValue(e.value, Scope{}, e.updated)
	}
	return out, nil
}

// HasConnection reports whether the connection has all the secret fields its type requires. One that is absent, or
// that cannot be read, has not.
func (s *Store) HasConnection(name string) bool {
	path, typ, err := s.connectionPath(name)
	if err != nil {
		return false
	}
	ct, ok := model.ConnectionTypeByName(typ)
	if !ok {
		return false
	}
	entries, exists, err := readFile(path)
	if err != nil || !exists {
		return false
	}
	for _, f := range requiredFields(ct) {
		if _, ok := entries[f]; !ok {
			return false
		}
	}
	return true
}

// DeleteConnection removes the secrets of a connection, reporting whether there were any.
func (s *Store) DeleteConnection(name string) (bool, error) {
	path, _, err := s.connectionPath(name)
	if err != nil {
		return false, err
	}
	return s.remove(path)
}

// ListConnections describes every stored connection, sorted by name: which secret fields are set and when they last
// changed, never a value.
func (s *Store) ListConnections() ([]ConnectionInfo, error) {
	types, err := os.ReadDir(s.connRoot)
	if err != nil {
		return nil, err
	}
	out := []ConnectionInfo{}
	for _, t := range types {
		if !t.IsDir() {
			continue
		}
		files, err := os.ReadDir(filepath.Join(s.connRoot, t.Name()))
		if err != nil {
			return nil, err
		}
		for _, f := range files {
			name := t.Name() + "/" + f.Name()
			if _, _, err := model.SplitConnection(name); err != nil || !f.Type().IsRegular() || strings.Contains(f.Name(), tmpMark) {
				continue
			}
			entries, exists, err := readFile(filepath.Join(s.connRoot, t.Name(), f.Name()))
			if err != nil {
				return nil, fmt.Errorf("read the secrets of %s: %w", name, err)
			}
			if !exists {
				continue
			}
			out = append(out, ConnectionInfo{Name: name, Type: t.Name(), Set: sortedNames(entries), UpdatedAt: latest(entries)})
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

// latest is the most recent update time of a set of values, zero for none.
func latest(entries map[string]entry) time.Time {
	var t time.Time
	for _, e := range entries {
		if e.updated.After(t) {
			t = e.updated
		}
	}
	return t
}

// fingerprintVersion is the context the fingerprint key is derived with.
const fingerprintVersion = "keelson/fingerprint/v1"

func fingerprintKey(deploySecret []byte) []byte {
	mac := hmac.New(sha256.New, deploySecret)
	_, _ = mac.Write([]byte(fingerprintVersion))
	return mac.Sum(nil)
}

// ExpectedFingerprint is what Fingerprint returns on a server whose deploy secret is deploySecret and that holds secrets
// for the connection name ("telegram/ops"). It is a pure function, so the dashboard, which knows both, can compute what
// a server should hold and compare. The canonical form, to port as it is:
//
//	key     = HMAC-SHA256(key = deploySecret, message = the UTF-8 bytes of "keelson/fingerprint/v1")
//	message = frame("connection", name) || frame(f1, v1) || frame(f2, v2) || ...
//	          with the fields f1 < f2 < ... sorted by their UTF-8 bytes, each field being a secret field name of the
//	          connection and v its value
//	frame(p1, ..., pn) = for each pi: the byte length of pi (UTF-8) in ASCII decimal, ":", the bytes of pi; then one
//	          "\n" byte after the last part
//	result  = lowercase hex of HMAC-SHA256(key, message)
//
// For example frame("connection", "telegram/ops") is the bytes `10:connection12:telegram/ops` followed by a newline.
func ExpectedFingerprint(deploySecret []byte, name string, secrets map[string]string) string {
	return fingerprintOf(fingerprintKey(deploySecret), name, secrets)
}

func fingerprintOf(key []byte, name string, secrets map[string]string) string {
	mac := hmac.New(sha256.New, key)
	frame(mac, "connection", name)
	for _, f := range slices.Sorted(maps.Keys(secrets)) {
		frame(mac, f, secrets[f])
	}
	return hex.EncodeToString(mac.Sum(nil))
}

// Fingerprint identifies the secret half of a connection without revealing it: see ExpectedFingerprint for how it is
// made. It changes when a secret is rotated and not otherwise (the time of a write is not part of it), so the dashboard
// can tell that a connection changed, or that a server holds what it pushed, by comparing hex strings. The key is derived
// from the server's deploy secret, so two servers with different deploy secrets give different fingerprints for the same
// secret.
func (s *Store) Fingerprint(name string) (string, error) {
	path, _, err := s.connectionPath(name)
	if err != nil {
		return "", err
	}
	entries, exists, err := readFile(path)
	if err != nil {
		return "", fmt.Errorf("read the secrets of %s: %w", name, err)
	}
	if !exists {
		return "", fmt.Errorf("%w: %s", ErrNotFound, name)
	}
	values := make(map[string]string, len(entries))
	for n, e := range entries {
		values[n] = e.value
	}
	s.rmu.RLock()
	defer s.rmu.RUnlock()
	return fingerprintOf(s.key, name, values), nil
}

// Fields turns a connection a service uses into the variables the service receives: name to value. nonSecret are the
// non-secret fields of the connection as server.yaml defines them (for a variables connection, its `values`), secrets
// its stored secret fields (Store.Connection).
//
// A field of a typed connection becomes the variable the type says, unless the use renames it in `env:`; a field the type
// gives no variable is exposed only when the use names one. A variables connection hands over all its keys and values
// under their own names, renamed by `env:` where it says so. A token connection has no default name: `env: {value: NAME}`
// says which variable receives it. A required field that is exposed but has no value is an error.
func Fields(use model.Use, nonSecret map[string]string, secrets map[string]Value) (map[string]Value, error) {
	typ, _, err := model.SplitConnection(use.Connection)
	if err != nil {
		return nil, err
	}
	ct, ok := model.ConnectionTypeByName(typ)
	if !ok {
		return nil, fmt.Errorf("unknown connection type %q", typ)
	}
	out := map[string]Value{}
	put := func(name string, v Value) error {
		if _, dup := out[name]; dup {
			return fmt.Errorf("%s: two fields become the variable %s", use.Connection, name)
		}
		out[name] = v
		return nil
	}
	plain := func(v string) Value { return NewValue(v, Scope{}, time.Time{}) }
	rename := func(field, byDefault string) string {
		if n := use.Env.Map[field]; n != "" {
			return n
		}
		return byDefault
	}

	switch {
	case ct.Name == "token":
		name := use.Env.Map[TokenField]
		if name == "" {
			return nil, fmt.Errorf("%s: a token use needs `env: {%s: NAME}`", use.Connection, TokenField)
		}
		v, ok := secrets[TokenField]
		if !ok {
			return nil, fmt.Errorf("%s has no value", use.Connection)
		}
		if err := put(name, v); err != nil {
			return nil, err
		}
		return out, nil
	case ct.Free:
		for field := range use.Env.Map {
			if _, inSecrets := secrets[field]; !inSecrets {
				if _, inPlain := nonSecret[field]; !inPlain {
					return nil, fmt.Errorf("%s has no key %q to rename", use.Connection, field)
				}
			}
		}
		for _, k := range slices.Sorted(maps.Keys(secrets)) {
			if err := put(rename(k, k), secrets[k]); err != nil {
				return nil, err
			}
		}
		for _, k := range slices.Sorted(maps.Keys(nonSecret)) {
			if err := put(rename(k, k), plain(nonSecret[k])); err != nil {
				return nil, err
			}
		}
		return out, nil
	}
	for field := range use.Env.Map {
		if _, ok := ct.Field(field); !ok {
			return nil, fmt.Errorf("a %s connection has no field %q", ct.Name, field)
		}
	}
	for _, f := range ct.Fields {
		name := rename(f.Name, f.Env)
		if name == "" {
			continue
		}
		var (
			v     Value
			found bool
		)
		if f.Secret {
			v, found = secrets[f.Name]
		} else {
			var text string
			text, found = nonSecret[f.Name]
			v = plain(text)
		}
		if !found {
			if f.Required {
				return nil, fmt.Errorf("%s has no value for %s", use.Connection, f.Name)
			}
			continue
		}
		if err := put(name, v); err != nil {
			return nil, err
		}
	}
	return out, nil
}
