package secrets

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

// Limits of a scope.
const (
	MaxKeyLength  = 128
	MaxValueBytes = 32 << 10
	MaxScopeBytes = 256 << 10 // the names and values of a scope together
	MaxKeys       = 200
)

const (
	dirMode  = 0o700
	fileMode = 0o600
	tmpMark  = ".tmp-"

	secretsDir     = "secrets"
	connectionsDir = "connections"
)

var keyPattern = regexp.MustCompile(model.EnvNamePattern)

// ValidKey reports whether s may be the name of a secret or of a variable: the model's pattern for the name of an
// environment variable, within MaxKeyLength.
func ValidKey(s string) bool { return len(s) <= MaxKeyLength && keyPattern.MatchString(s) }

// Reserved names: the container runtime sets them, or the agent owns them.
var builtinReserved = map[string]string{
	"PATH":     "set by the image and the container runtime",
	"HOME":     "set by the image and the container runtime",
	"HOSTNAME": "set by the container runtime",
}

// Store is the directory of secrets. It is safe for concurrent use; readers never see a half-written file.
type Store struct {
	root     string // <data>/secrets
	connRoot string // <data>/connections
	key      []byte // HMAC key of the fingerprints, derived from the deploy secret

	mu  sync.Mutex // serializes the writers: a change reads, edits and replaces one file
	now func() time.Time

	hmu         sync.Mutex
	hashes      map[string]string // the password hashes, by login (see PasswordHashes); nil until read
	hashesDirty bool              // hashes differs from its file

	rmu      sync.RWMutex
	reserved map[string]string
}

// Open prepares <dir>/secrets and <dir>/connections (created 0700) and puts them back in the state the agent expects: a
// directory restored from a backup or copied with another umask is made private again, and the leftovers of an
// interrupted write are removed. deploySecret is the server's deploy secret, the one the dashboard signs its requests
// with: the key of the fingerprints is derived from it (see Fingerprint), so the dashboard can compute them too.
func Open(dir string, deploySecret []byte) (*Store, error) {
	if len(deploySecret) == 0 {
		return nil, errors.New("the deploy secret is empty")
	}
	s := &Store{
		key:      fingerprintKey(deploySecret),
		root:     filepath.Join(dir, secretsDir),
		connRoot: filepath.Join(dir, connectionsDir),
		now:      time.Now,
		reserved: map[string]string{},
	}
	for _, root := range []string{s.root, s.connRoot} {
		if err := os.MkdirAll(root, dirMode); err != nil {
			return nil, err
		}
		if err := tidy(root); err != nil {
			return nil, err
		}
	}
	return s, nil
}

// SetDeploySecret follows a rotation of the deploy secret: fingerprints are made with the new one from now on.
func (s *Store) SetDeploySecret(deploySecret []byte) {
	if len(deploySecret) == 0 {
		return
	}
	s.rmu.Lock()
	defer s.rmu.Unlock()
	s.key = fingerprintKey(deploySecret)
}

// tidy makes every directory under root 0700 and every file 0600, and removes the temporary files of an interrupted
// write.
func tidy(root string) error {
	return filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		switch {
		case d.IsDir():
			return os.Chmod(p, dirMode)
		case strings.Contains(d.Name(), tmpMark):
			return os.Remove(p)
		case d.Type().IsRegular():
			return os.Chmod(p, fileMode)
		}
		return nil
	})
}

// String and Format keep the key of the fingerprints out of any print of a Store.
func (s *Store) String() string { return "secrets.Store" }

// Format prints the same for every verb.
func (s *Store) Format(f fmt.State, _ rune) { _, _ = f.Write([]byte(s.String())) }

// Reserve adds a name the engine sets itself (PORT, the variable of a port.env...) to those no one may store: Set
// refuses it and Effective leaves it out. PATH, HOME, HOSTNAME and the KEELSON_ prefix are always reserved.
func (s *Store) Reserve(name, why string) error {
	if !ValidKey(name) {
		return fmt.Errorf("%q is not a variable name", name)
	}
	s.rmu.Lock()
	defer s.rmu.Unlock()
	s.reserved[name] = why
	return nil
}

// ReservedReason says why name cannot be stored, or "" when it can.
func (s *Store) ReservedReason(name string) string {
	if why, ok := builtinReserved[name]; ok {
		return why
	}
	if strings.HasPrefix(name, "KEELSON_") {
		return "the KEELSON_ prefix is reserved for the agent"
	}
	s.rmu.RLock()
	defer s.rmu.RUnlock()
	return s.reserved[name]
}

// Issue is one reason a change is refused. Name is empty for a problem of the scope as a whole.
type Issue struct {
	Name    string `json:"name"`
	Message string `json:"message"`
}

// InvalidError is a refused change: every problem is listed, nothing was written. It never carries a value.
type InvalidError struct{ Issues []Issue }

func (e *InvalidError) Error() string {
	return fmt.Sprintf("invalid secrets change: %d problem(s)", len(e.Issues))
}

// Change is what Apply does to a scope.
type Change struct {
	// Set creates or replaces values.
	Set map[string]string `json:"set"`
	// Unset removes values; one that is not stored is ignored.
	Unset []string `json:"unset"`
}

// Result is what a Change did. Names only: no value ever leaves the agent.
type Result struct {
	Changed []string `json:"changed"`
	Removed []string `json:"removed"`
}

// Info describes a stored name: never its value.
type Info struct {
	Name      string    `json:"name"`
	Scope     Scope     `json:"scope"`
	UpdatedAt time.Time `json:"updated_at"`
}

func (s *Store) path(scope Scope) (string, error) {
	rel, err := scope.relPath()
	if err != nil {
		return "", err
	}
	return filepath.Join(s.root, rel), nil
}

// Set creates or replaces values in a scope, all or nothing. declared are the names the project declares (`secrets:`):
// a name outside them is refused, except in a build scope, which holds plain variables.
func (s *Store) Set(scope Scope, declared []string, values map[string]string) error {
	_, err := s.Apply(scope, declared, Change{Set: values})
	return err
}

// Unset removes names from a scope. A name that is not stored is ignored.
func (s *Store) Unset(scope Scope, names ...string) error {
	_, err := s.Apply(scope, nil, Change{Unset: names})
	return err
}

// Apply validates a change and applies it atomically: every problem is returned at once (an *InvalidError), and
// nothing is written unless there is none. A value written again unchanged keeps its update time, so it is not a change.
func (s *Store) Apply(scope Scope, declared []string, ch Change) (Result, error) {
	p, err := s.path(scope)
	if err != nil {
		return Result{}, err
	}
	now := s.now().UTC()
	res := Result{Changed: []string{}, Removed: []string{}}
	err = s.modify(p, func(cur map[string]entry) (bool, error) {
		if issues := s.check(scope, declared, ch, cur); len(issues) > 0 {
			return false, &InvalidError{Issues: issues}
		}
		for _, n := range ch.Unset {
			if _, ok := cur[n]; ok {
				delete(cur, n)
				res.Removed = append(res.Removed, n)
			}
		}
		for n, v := range ch.Set {
			if e, ok := cur[n]; !ok || e.value != v {
				cur[n] = entry{value: v, updated: now}
				res.Changed = append(res.Changed, n)
			}
		}
		sort.Strings(res.Changed)
		sort.Strings(res.Removed)
		return len(res.Changed)+len(res.Removed) > 0, nil
	})
	return res, err
}

// check lists everything wrong with a change to the scope as it is now.
func (s *Store) check(scope Scope, declared []string, ch Change, cur map[string]entry) []Issue {
	var issues []Issue
	add := func(name, format string, args ...any) {
		issues = append(issues, Issue{Name: name, Message: fmt.Sprintf(format, args...)})
	}
	const badKey = "not a valid name (upper case letters, digits and underscores, not starting with a digit, up to %d characters)"

	isDeclared := map[string]bool{}
	for _, n := range declared {
		isDeclared[n] = true
	}
	unset := map[string]bool{}
	for _, n := range ch.Unset {
		if !ValidKey(n) {
			add(n, badKey, MaxKeyLength)
		}
		unset[n] = true
	}
	next := map[string]int{} // the names after the change, with the size of their value
	for n, e := range cur {
		if !unset[n] {
			next[n] = len(e.value)
		}
	}
	for n, v := range ch.Set {
		switch {
		case !ValidKey(n):
			add(n, badKey, MaxKeyLength)
			continue
		case unset[n]:
			add(n, "is both set and unset")
			continue
		}
		if scope.kind != KindBuild && !isDeclared[n] {
			add(n, "is not declared: add it to the project's `secrets:`")
		}
		if why := s.ReservedReason(n); why != "" {
			add(n, "is reserved: %s", why)
		}
		if why := valueProblem(v); why != "" {
			add(n, "%s", why)
		}
		next[n] = len(v)
	}
	total := 0
	for n, size := range next {
		total += len(n) + size
	}
	if len(next) > MaxKeys {
		add("", "a scope holds at most %d values (this change would leave %d)", MaxKeys, len(next))
	}
	if total > MaxScopeBytes {
		add("", "a scope holds at most %d KiB of names and values (this change would leave %d KiB)", MaxScopeBytes>>10, (total+1023)>>10)
	}
	sort.SliceStable(issues, func(i, j int) bool { return issues[i].Name < issues[j].Name })
	return issues
}

// valueProblem says what is wrong with a value, "" when nothing is.
func valueProblem(v string) string {
	switch {
	case len(v) > MaxValueBytes:
		return fmt.Sprintf("value is longer than %d KiB", MaxValueBytes>>10)
	case strings.IndexByte(v, 0) >= 0:
		return "value contains a NUL character"
	}
	return ""
}

// List describes the names stored in a scope, sorted: when each last changed, never the value.
func (s *Store) List(scope Scope) ([]Info, error) {
	p, err := s.path(scope)
	if err != nil {
		return nil, err
	}
	entries, _, err := readFile(p)
	if err != nil {
		return nil, fmt.Errorf("read the secrets of %s: %w", scope, err)
	}
	out := make([]Info, 0, len(entries))
	for _, n := range sortedNames(entries) {
		out = append(out, Info{Name: n, Scope: scope, UpdatedAt: entries[n].updated})
	}
	return out, nil
}

// Values reads every value of a scope. They stay a Value until they are handed to their consumer.
func (s *Store) Values(scope Scope) (map[string]Value, error) {
	p, err := s.path(scope)
	if err != nil {
		return nil, err
	}
	entries, _, err := readFile(p)
	if err != nil {
		return nil, fmt.Errorf("read the secrets of %s: %w", scope, err)
	}
	out := make(map[string]Value, len(entries))
	for n, e := range entries {
		out[n] = NewValue(e.value, scope, e.updated)
	}
	return out, nil
}

// Delete removes a whole scope, reporting whether there was anything.
func (s *Store) Delete(scope Scope) (bool, error) {
	p, err := s.path(scope)
	if err != nil {
		return false, err
	}
	return s.remove(p)
}

func (s *Store) remove(path string) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	err := os.Remove(path)
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	return err == nil, err
}

// modify reads the file, lets fn edit a copy and, when fn reports a change, replaces the file atomically with the copy
// (or removes it when nothing is left). If fn fails or reports no change, nothing is written. Changes are serialized,
// and a reader sees the old file or the new one, never a mixture.
func (s *Store) modify(path string, fn func(entries map[string]entry) (changed bool, err error)) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	cur, _, err := readFile(path)
	if err != nil {
		return fmt.Errorf("read the secrets: %w", err)
	}
	changed, err := fn(cur)
	if err != nil || !changed {
		return err
	}
	if len(cur) == 0 {
		if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		return nil
	}
	return replace(path, encode(cur))
}

// replace writes data to path: a temporary file in the same directory (created 0600), flushed, then renamed over the
// target, so a crash leaves the old file or the new one.
func replace(path string, data []byte) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, dirMode); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, filepath.Base(path)+tmpMark+"*")
	if err != nil {
		return err
	}
	name := tmp.Name()
	ok := false
	defer func() {
		if !ok {
			tmp.Close()
			_ = os.Remove(name)
		}
	}()
	if err := tmp.Chmod(fileMode); err != nil {
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		return err
	}
	if err := tmp.Sync(); err != nil {
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(name, path); err != nil {
		return err
	}
	ok = true
	if d, err := os.Open(dir); err == nil { // make the rename itself durable
		_ = d.Sync()
		d.Close()
	}
	return nil
}
