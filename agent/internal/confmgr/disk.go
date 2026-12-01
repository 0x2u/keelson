package confmgr

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

// diskFile is one file of the directory as it was read.
type diskFile struct {
	path    string
	content []byte
	mod     time.Time
}

// snapshot is the configuration directory as text: the server file and the project files by name (the file name without
// its extension).
type snapshot struct {
	server   diskFile
	projects map[string]diskFile
}

func hashOf(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

func readFile(path string) (diskFile, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return diskFile{}, err
	}
	st, err := os.Stat(path)
	if err != nil {
		return diskFile{}, err
	}
	return diskFile{path: path, content: b, mod: st.ModTime().UTC()}, nil
}

// readSnapshot reads the directory. A missing server file is an error, a missing projects.d is an empty list.
func readSnapshot(dir string) (snapshot, error) {
	srv, err := readFile(filepath.Join(dir, model.ServerFileName))
	if err != nil {
		return snapshot{}, err
	}
	s := snapshot{server: srv, projects: map[string]diskFile{}}
	entries, err := os.ReadDir(filepath.Join(dir, model.ProjectsDirName))
	if errors.Is(err, os.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return snapshot{}, err
	}
	for _, e := range entries {
		ext := filepath.Ext(e.Name())
		if e.IsDir() || (ext != ".yaml" && ext != ".yml") {
			continue
		}
		f, err := readFile(filepath.Join(dir, model.ProjectsDirName, e.Name()))
		if err != nil {
			return snapshot{}, err
		}
		s.projects[strings.TrimSuffix(e.Name(), ext)] = f
	}
	return s, nil
}

// hashes maps every scope present to the hash of its file: "" for the server file.
func (s snapshot) hashes() map[string]string {
	out := map[string]string{"": hashOf(s.server.content)}
	for n, f := range s.projects {
		out[n] = hashOf(f.content)
	}
	return out
}

// names lists the project files, sorted.
func (s snapshot) names() []string {
	out := make([]string, 0, len(s.projects))
	for n := range s.projects {
		out = append(out, n)
	}
	sort.Strings(out)
	return out
}

// with returns the snapshot after a change of one file: content replaces it, or removes it when remove is set.
func (s snapshot) with(dir, scope string, content []byte, remove bool) snapshot {
	out := snapshot{server: s.server, projects: make(map[string]diskFile, len(s.projects)+1)}
	for n, f := range s.projects {
		out.projects[n] = f
	}
	switch {
	case scope == "":
		out.server.content = content
	case remove:
		delete(out.projects, scope)
	default:
		f := out.projects[scope]
		if f.path == "" {
			f.path = filepath.Join(dir, model.ProjectsDirName, scope+".yaml")
		}
		f.content = content
		out.projects[scope] = f
	}
	return out
}

// check loads the snapshot as a configuration and runs the checks across files. It stages the files in a temporary
// directory so that the loader is the one used for the real directory; the issues name the files relative to it.
func (s snapshot) check() (*model.Config, model.Issues, error) {
	tmp, err := os.MkdirTemp("", "keelson-conf-")
	if err != nil {
		return nil, nil, err
	}
	defer os.RemoveAll(tmp)
	if err := os.WriteFile(filepath.Join(tmp, model.ServerFileName), s.server.content, 0o600); err != nil {
		return nil, nil, err
	}
	if len(s.projects) > 0 {
		if err := os.Mkdir(filepath.Join(tmp, model.ProjectsDirName), 0o700); err != nil {
			return nil, nil, err
		}
	}
	for n, f := range s.projects {
		if err := os.WriteFile(filepath.Join(tmp, model.ProjectsDirName, n+".yaml"), f.content, 0o600); err != nil {
			return nil, nil, err
		}
	}
	cfg, issues := model.LoadDir(tmp)
	if cfg != nil {
		issues = append(issues, cfg.Check()...)
		if issues.Errors() > 0 {
			cfg = nil
		}
	}
	prefix := tmp + string(os.PathSeparator)
	for i := range issues {
		issues[i].File = strings.TrimPrefix(issues[i].File, prefix)
		issues[i].Message = strings.ReplaceAll(issues[i].Message, prefix, "")
	}
	return cfg, issues, nil
}

// writeFile replaces a file atomically: the new text is written and synced next to it, then renamed over it, so a crash
// leaves the old file or the new one, never a mix.
func writeFile(path string, data []byte) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	mode := os.FileMode(0o640)
	if st, err := os.Stat(path); err == nil {
		mode = st.Mode().Perm()
	}
	tmp, err := os.CreateTemp(dir, ".keelson-*.tmp")
	if err != nil {
		return err
	}
	name := tmp.Name()
	fail := func(err error) error {
		tmp.Close()
		os.Remove(name)
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		return fail(err)
	}
	if err := tmp.Chmod(mode); err != nil {
		return fail(err)
	}
	if err := tmp.Sync(); err != nil {
		return fail(err)
	}
	if err := tmp.Close(); err != nil {
		os.Remove(name)
		return err
	}
	if err := os.Rename(name, path); err != nil {
		os.Remove(name)
		return err
	}
	return syncDir(dir)
}

func syncDir(dir string) error {
	d, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer d.Close()
	if err := d.Sync(); err != nil {
		return fmt.Errorf("sync %s: %w", dir, err)
	}
	return nil
}
