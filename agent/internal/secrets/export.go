package secrets

import (
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

// exportedPath is what the path of an exported file may be: those of Scope.relPath and of connectionPath. Nothing it matches
// leaves the data directory.
var exportedPath = func() *regexp.Regexp {
	name := strings.Trim(model.NamePattern, "^$")
	return regexp.MustCompile(`^(?:` + secretsDir + `/(?:server\.env|projects/` + name + `/(?:project\.env|(?:env|preview)/` + name + `\.env|(?:service|build)/` + name + `@` + name + `\.env))|` +
		connectionsDir + `/[a-z][a-z0-9_]*/` + name + `)$`)
}()

// Export reads every scope and connection as it is stored, for a backup of the server: the content of each file by its path
// under the data directory. The password hashes are left out: they are made again from the passwords.
func (s *Store) Export() (map[string][]byte, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := map[string][]byte{}
	base := filepath.Dir(s.root)
	for _, root := range []string{s.root, s.connRoot} {
		err := filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
			if err != nil || d.IsDir() || !d.Type().IsRegular() || strings.Contains(d.Name(), tmpMark) || p == filepath.Join(s.root, hashesFile) {
				return err
			}
			data, err := os.ReadFile(p)
			if err != nil {
				return err
			}
			rel, err := filepath.Rel(base, p)
			if err != nil {
				return err
			}
			out[filepath.ToSlash(rel)] = data
			return nil
		})
		if err != nil {
			return nil, err
		}
	}
	return out, nil
}

// CheckExported says how many values an exported file holds, and refuses one that Import would not write. The error never
// quotes the content.
func CheckExported(path string, content []byte) (values int, err error) {
	if !exportedPath.MatchString(path) {
		return 0, fmt.Errorf("%q is not a file of secrets", path)
	}
	entries, err := parse(content, time.Time{}, path)
	return len(entries), err
}

// Import writes files Export gave: each replaces the scope or the connection it names, and what they do not name stays. All
// of them are checked before the first is written.
func (s *Store) Import(files map[string][]byte) error {
	for path, content := range files {
		if _, err := CheckExported(path, content); err != nil {
			return err
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	base := filepath.Dir(s.root)
	for path, content := range files {
		if err := replace(filepath.Join(base, filepath.FromSlash(path)), content); err != nil {
			return err
		}
	}
	return nil
}
