package secrets

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"regexp"
	"sort"
	"strings"
	"time"
)

// The file format is a dotenv file with a strict form: a header line, then for each name a "#@ NAME time" line (when it
// last changed) and the assignment NAME="value", the value being a JSON string so that a multi-line or special value is
// one physical line and round-trips. Nothing else is accepted, so a hand edit that breaks the format is an error and not
// a silently different value.
const (
	header   = "# keelson-secrets v1"
	metaMark = "#@ "

	// maxFileBytes bounds what is read of a file: the limits of a scope (MaxScopeBytes) plus the quoting and the
	// metadata lines, with room to spare.
	maxFileBytes = 4 << 20
)

// nameInFile is what a name of a file may be: the names of the variables of a scope, the fields of a connection.
var nameInFile = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]{0,127}$`)

// entry is one stored value.
type entry struct {
	value   string
	updated time.Time
}

// quote writes v as a JSON string.
func quote(v string) string {
	var b strings.Builder
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(v) // a string always encodes
	return strings.TrimSuffix(b.String(), "\n")
}

func sortedNames(entries map[string]entry) []string {
	names := make([]string, 0, len(entries))
	for n := range entries {
		names = append(names, n)
	}
	sort.Strings(names)
	return names
}

// encode writes entries in the file format.
func encode(entries map[string]entry) []byte {
	var b bytes.Buffer
	b.WriteString(header + "\n")
	b.WriteString("# Written by keelson-agent from its API: change it there, not here. Values are JSON strings.\n")
	for _, n := range sortedNames(entries) {
		e := entries[n]
		b.WriteString(metaMark + n + " " + e.updated.UTC().Format(time.RFC3339Nano) + "\n")
		b.WriteString(n + "=" + quote(e.value) + "\n")
	}
	return b.Bytes()
}

// parse reads a file. A name without a metadata line takes the file's modification time. Errors name the line, never
// quote it.
func parse(data []byte, mod time.Time, file string) (map[string]entry, error) {
	sc := bufio.NewScanner(bytes.NewReader(data))
	sc.Buffer(make([]byte, 64<<10), maxFileBytes)
	entries := map[string]entry{}
	meta := map[string]time.Time{}
	for n := 1; sc.Scan(); n++ {
		line := strings.TrimSpace(sc.Text())
		switch {
		case n == 1:
			if line != header {
				return nil, fmt.Errorf("%s: not a keelson secrets file", file)
			}
		case line == "":
		case strings.HasPrefix(line, metaMark):
			f := strings.Fields(line[len(metaMark):])
			if len(f) != 2 {
				continue
			}
			if t, err := time.Parse(time.RFC3339Nano, f[1]); err == nil {
				meta[f[0]] = t.UTC()
			}
		case strings.HasPrefix(line, "#"):
		default:
			name, raw, ok := strings.Cut(line, "=")
			name = strings.TrimSpace(name)
			if !ok || !nameInFile.MatchString(name) {
				return nil, fmt.Errorf("%s:%d: expected NAME=\"value\"", file, n)
			}
			var v string
			if err := json.Unmarshal([]byte(strings.TrimSpace(raw)), &v); err != nil {
				return nil, fmt.Errorf("%s:%d: the value of %s is not a JSON string", file, n, name)
			}
			entries[name] = entry{value: v} // a duplicate name: the last one wins
		}
	}
	if err := sc.Err(); err != nil {
		return nil, fmt.Errorf("%s: %w", file, err)
	}
	for name, e := range entries {
		e.updated = mod.UTC()
		if t, ok := meta[name]; ok {
			e.updated = t
		}
		entries[name] = e
	}
	return entries, nil
}

// readFile reads a file; one that was never written is empty (exists is false), not an error. A file copied in with
// open permissions is made private again.
func readFile(path string) (entries map[string]entry, exists bool, err error) {
	f, err := os.Open(path)
	if errors.Is(err, os.ErrNotExist) {
		return map[string]entry{}, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil {
		return nil, false, err
	}
	if fi.Mode().Perm() != fileMode {
		_ = f.Chmod(fileMode)
	}
	data, err := io.ReadAll(io.LimitReader(f, maxFileBytes))
	if err != nil {
		return nil, false, err
	}
	entries, err = parse(data, fi.ModTime(), path)
	return entries, true, err
}
