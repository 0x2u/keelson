package confmgr

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

// Files is a configuration as text: server.yaml and the project files by name.
type Files struct {
	Server   []byte
	Projects map[string][]byte
}

// Files reads the configuration directory as it is on disk.
func (m *Manager) Files() (Files, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	snap, err := readSnapshot(m.dir)
	if err != nil {
		return Files{}, err
	}
	out := Files{Server: snap.server.content, Projects: make(map[string][]byte, len(snap.projects))}
	for n, f := range snap.projects {
		out.Projects[n] = f.content
	}
	return out, nil
}

// importInto is the directory after an import: the server file replaced, the projects named replaced or added, the others
// as they are. changed lists the scopes whose text differs, "" for the server file.
func (s snapshot) importInto(dir string, f Files) (next snapshot, changed []string, err error) {
	next = s
	if !bytes.Equal(f.Server, s.server.content) {
		next, changed = next.with(dir, "", f.Server, false), append(changed, "")
	}
	names := make([]string, 0, len(f.Projects))
	for n := range f.Projects {
		if !projectName.MatchString(n) {
			return snapshot{}, nil, &InvalidError{Issues: model.Issues{{Severity: model.SeverityError, Path: n, Code: model.CodeBadValue, Message: fmt.Sprintf("%q is not a project name", n)}}}
		}
		names = append(names, n)
	}
	slices.Sort(names)
	for _, n := range names {
		if cur, ok := s.projects[n]; !ok || !bytes.Equal(cur.content, f.Projects[n]) {
			next, changed = next.with(dir, n, f.Projects[n], false), append(changed, n)
		}
	}
	return next, changed, nil
}

// CheckImport says what Import would find wrong with the files, next to the projects that stay. Nothing is written.
func (m *Manager) CheckImport(f Files) (model.Issues, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	snap, err := readSnapshot(m.dir)
	if err != nil {
		return nil, err
	}
	next, _, err := snap.importInto(m.dir, f)
	if err != nil {
		return nil, err
	}
	_, issues, err := next.check()
	return issues, err
}

// Import replaces the server file and the files of the projects it names at once: they are checked together, with the
// projects that stay, and all are applied or none. before runs once the files are known to be valid and before anything
// follows them: it writes the secrets the new configuration needs. It returns the scopes that changed, "" for the server.
func (m *Manager) Import(ctx context.Context, f Files, ch Change, before func() error) ([]string, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	snap, err := readSnapshot(m.dir)
	if err != nil {
		return nil, err
	}
	next, changed, err := snap.importInto(m.dir, f)
	if err != nil {
		return nil, err
	}
	cfg, issues, err := next.check()
	if err != nil {
		return nil, err
	}
	if cfg == nil {
		return nil, &InvalidError{Issues: issues}
	}
	if err := before(); err != nil {
		return nil, err
	}
	if len(changed) == 0 {
		return nil, nil
	}
	commits, err := m.prepare(cfg)
	if err != nil {
		return nil, err
	}
	for i, scope := range changed {
		if err := writeFile(next.pathOf(m.dir, scope), next.contentOf(scope)); err != nil {
			rollback(commits)
			return nil, errors.Join(err, m.putBack(snap, changed[:i]))
		}
	}
	m.install(cfg, commits, next.hashes())
	for _, scope := range changed {
		if _, err := m.record(ctx, scope, next.contentOf(scope), store.SourceRestore, ch); err != nil {
			m.log.Error("could not record the configuration version", "scope", scope, "err", err)
		}
	}
	m.log.Info("configuration applied", "source", store.SourceRestore, "scopes", strings.Join(changed, ","), "actor", ch.Actor)
	return changed, nil
}

// putBack undoes the files an import had written when a later one could not be.
func (m *Manager) putBack(old snapshot, scopes []string) error {
	var errs []error
	for _, scope := range scopes {
		if _, had := old.projects[scope]; scope != "" && !had {
			errs = append(errs, os.Remove(old.pathOf(m.dir, scope)))
			continue
		}
		errs = append(errs, writeFile(old.pathOf(m.dir, scope), old.contentOf(scope)))
	}
	return errors.Join(errs...)
}

// pathOf is where the file of a scope is, or goes when the snapshot does not hold it.
func (s snapshot) pathOf(dir, scope string) string {
	if scope == "" {
		return filepath.Join(dir, model.ServerFileName)
	}
	if f, ok := s.projects[scope]; ok {
		return f.path
	}
	return filepath.Join(dir, model.ProjectsDirName, scope+".yaml")
}

func (s snapshot) contentOf(scope string) []byte {
	if scope == "" {
		return s.server.content
	}
	return s.projects[scope].content
}
