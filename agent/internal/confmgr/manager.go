package confmgr

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

// ActorFile is the actor of a change picked up from the files edited by hand.
const ActorFile = "file"

var projectName = regexp.MustCompile(model.NamePattern)

// Change says who makes a change and what it was based on.
type Change struct {
	// BaseHash is the hash of the file the change was made on: when the file is not that one any more the change is
	// refused with a *ChangedError. Empty checks nothing; for a new project file it is empty too.
	BaseHash string
	Comment  string
	// Force bypasses the BaseHash check, and only that: invalid files are refused all the same.
	Force bool
	Actor string
}

// Outcome is the result of a change that was accepted.
type Outcome struct {
	// Scope is the file the change was about: "" for server.yaml, the project's name for its file.
	Scope string
	// Hash is the hash of that file after the change, "" when it was deleted.
	Hash string
	// Version is the id of the recorded version, 0 when nothing changed or the history could not be written.
	Version int64
	// Issues are the warnings that did not block the change.
	Issues model.Issues
}

// FileView is one file of the configuration as it is on disk.
type FileView struct {
	// Scope is "" for server.yaml, the project's name for a project file.
	Scope string `json:"scope"`
	// Path is relative to the configuration directory.
	Path       string    `json:"path"`
	Content    string    `json:"content"`
	Hash       string    `json:"hash"`
	ModifiedAt time.Time `json:"modified_at"`
}

// Manager keeps the files of a server's configuration and the configuration in force in step.
type Manager struct {
	dir      string
	store    *store.Store
	log      *slog.Logger
	appliers []Applier
	now      func() time.Time

	current atomic.Pointer[model.Config]

	mu sync.Mutex
	// applied is the hash of every file of the configuration in force.
	applied map[string]string
	// problem is why the files on disk are not applied, "" when they are.
	problem string
	// seen is the state of the disk already reported (invalid or waiting), so that a poll says it once.
	seen string
}

// Open adopts the configuration in dir (server.yaml and projects.d). It must load and pass the checks: the agent has
// nothing to run otherwise. The files are recorded as the first version of each, or as a "file" version when they were
// edited while the agent was down. The appliers are not called: the configuration is the one the agent starts with.
func Open(dir string, st *store.Store, log *slog.Logger, appliers ...Applier) (*Manager, error) {
	if log == nil {
		log = slog.Default()
	}
	snap, err := readSnapshot(dir)
	if err != nil {
		return nil, err
	}
	cfg, issues, err := snap.check()
	if err != nil {
		return nil, err
	}
	if cfg == nil {
		return nil, &InvalidError{Issues: issues}
	}
	m := &Manager{dir: dir, store: st, log: log, appliers: appliers, now: time.Now, applied: snap.hashes()}
	m.current.Store(cfg)
	ctx := context.Background()
	for scope, f := range allFiles(snap) {
		latest, err := st.LatestConfigVersion(ctx, scope)
		source := store.SourceStartup
		switch {
		case errors.Is(err, store.ErrNotFound):
		case err == nil && latest.Hash != hashOf(f.content):
			source = store.SourceFile
		case err == nil:
			continue
		default:
			return nil, fmt.Errorf("read the configuration history: %w", err)
		}
		if _, err := m.record(ctx, scope, f.content, source, Change{}); err != nil {
			return nil, fmt.Errorf("record the configuration version: %w", err)
		}
	}
	return m, nil
}

func allFiles(s snapshot) map[string]diskFile {
	out := map[string]diskFile{"": s.server}
	for n, f := range s.projects {
		out[n] = f
	}
	return out
}

// Current is the configuration in force. It is never nil and never changes: a change installs a new one.
func (m *Manager) Current() *model.Config { return m.current.Load() }

// Problem says why the files on disk are not the configuration in force (a hand edit that is invalid, or that an
// applier refused), "" when they are.
func (m *Manager) Problem() string {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.problem
}

func (m *Manager) view(scope string, f diskFile) FileView {
	path := model.ServerFileName
	if scope != "" {
		path = filepath.Join(model.ProjectsDirName, filepath.Base(f.path))
	}
	return FileView{Scope: scope, Path: path, Content: string(f.content), Hash: hashOf(f.content), ModifiedAt: f.mod}
}

// Server is server.yaml as it is on disk.
func (m *Manager) Server() (FileView, error) {
	snap, err := readSnapshot(m.dir)
	if err != nil {
		return FileView{}, err
	}
	return m.view("", snap.server), nil
}

// Project is the file of a project as it is on disk, ErrNotFound when there is none.
func (m *Manager) Project(name string) (FileView, error) {
	snap, err := readSnapshot(m.dir)
	if err != nil {
		return FileView{}, err
	}
	f, ok := snap.projects[name]
	if !ok {
		return FileView{}, ErrNotFound
	}
	return m.view(name, f), nil
}

// Projects lists the project files as they are on disk, by name.
func (m *Manager) Projects() ([]FileView, error) {
	snap, err := readSnapshot(m.dir)
	if err != nil {
		return nil, err
	}
	out := make([]FileView, 0, len(snap.projects))
	for _, n := range snap.names() {
		out = append(out, m.view(n, snap.projects[n]))
	}
	return out, nil
}

// ValidateProject checks the text a project file would have, against the other files on disk, without writing anything.
// The issues hold the errors and the warnings the change would carry.
func (m *Manager) ValidateProject(name string, content []byte) (model.Issues, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	snap, err := readSnapshot(m.dir)
	if err != nil {
		return nil, err
	}
	if is := checkProjectContent(name, content); is != nil {
		return is, nil
	}
	_, issues, err := snap.with(m.dir, name, content, false).check()
	return issues, err
}

// ValidateServer checks the text server.yaml would have, with the project files on disk, without writing anything.
func (m *Manager) ValidateServer(content []byte) (model.Issues, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	snap, err := readSnapshot(m.dir)
	if err != nil {
		return nil, err
	}
	_, issues, err := snap.with(m.dir, "", content, false).check()
	return issues, err
}

// checkProjectContent refuses a name that cannot be a file name, and a text that does not define the project.
func checkProjectContent(name string, content []byte) model.Issues {
	if !projectName.MatchString(name) {
		return model.Issues{{Severity: model.SeverityError, Path: name, Code: model.CodeBadValue, Message: fmt.Sprintf("%q is not a project name", name)}}
	}
	ps, is := model.ParseProjects(content, "")
	if is.Errors() > 0 {
		return nil // the full check reports them with their file
	}
	for _, p := range ps {
		if p.Name == name {
			return nil
		}
	}
	return model.Issues{{Severity: model.SeverityError, Path: name, Code: model.CodeRequired, Message: fmt.Sprintf("the file of project %q must define `project: %s`", name, name)}}
}

// PutProject replaces the file of a project with content, or creates it.
func (m *Manager) PutProject(ctx context.Context, name string, content []byte, ch Change) (Outcome, error) {
	return m.change(ctx, name, ch, store.SourceAPI, func(cur *diskFile) ([]byte, bool, error) {
		if is := checkProjectContent(name, content); is != nil {
			return nil, false, &InvalidError{Issues: is}
		}
		return content, false, nil
	})
}

// PutServer replaces server.yaml with content.
func (m *Manager) PutServer(ctx context.Context, content []byte, ch Change) (Outcome, error) {
	return m.change(ctx, "", ch, store.SourceAPI, func(*diskFile) ([]byte, bool, error) { return content, false, nil })
}

// PatchProject applies edit operations to a project's file, keeping its comments and the order of its keys. The file is
// not touched when an operation cannot be applied or the result is invalid.
func (m *Manager) PatchProject(ctx context.Context, name string, ops []model.Op, ch Change) (Outcome, error) {
	return m.change(ctx, name, ch, store.SourceAPI, func(cur *diskFile) ([]byte, bool, error) {
		if cur == nil {
			return nil, false, ErrNotFound
		}
		f, err := model.OpenFile(cur.content)
		if err != nil {
			return nil, false, invalidFrom(err)
		}
		doc := f.Project(name)
		if doc == nil && len(f.Documents()) == 1 {
			doc = f.Documents()[0]
		}
		if doc == nil {
			return nil, false, ErrNotFound
		}
		if err := applyOps(doc, ops); err != nil {
			return nil, false, err
		}
		return f.Render(), false, nil
	})
}

// PatchServer applies edit operations to server.yaml: see PatchProject.
func (m *Manager) PatchServer(ctx context.Context, ops []model.Op, ch Change) (Outcome, error) {
	return m.change(ctx, "", ch, store.SourceAPI, func(cur *diskFile) ([]byte, bool, error) {
		doc, err := model.OpenDocument(cur.content)
		if err != nil {
			return nil, false, invalidFrom(err)
		}
		if err := applyOps(doc, ops); err != nil {
			return nil, false, err
		}
		return doc.Render(), false, nil
	})
}

func applyOps(doc *model.Document, ops []model.Op) error {
	issues, err := doc.Apply(ops)
	var opErr *model.OpError
	switch {
	case err == nil:
		return nil
	case errors.Is(err, model.ErrInvalid):
		return &InvalidError{Issues: issues}
	case errors.As(err, &opErr):
		return &InvalidError{Issues: model.Issues{{Severity: model.SeverityError, Path: fmt.Sprintf("ops[%d]", opErr.Index), Code: model.CodeBadValue, Message: opErr.Error()}}}
	}
	return invalidFrom(err)
}

// invalidFrom turns an error of the editing layer into an *InvalidError.
func invalidFrom(err error) error {
	var is model.Issues
	if errors.As(err, &is) {
		return &InvalidError{Issues: is}
	}
	return &InvalidError{Issues: model.Issues{{Severity: model.SeverityError, Path: "yaml", Code: model.CodeSyntax, Message: err.Error()}}}
}

// DeleteProject removes the file of a project. Its history is kept, and a Restore of one of its versions brings it back.
// The containers of its services are left alone.
func (m *Manager) DeleteProject(ctx context.Context, name string, ch Change) (Outcome, error) {
	return m.change(ctx, name, ch, store.SourceAPI, func(cur *diskFile) ([]byte, bool, error) {
		if cur == nil {
			return nil, false, ErrNotFound
		}
		return nil, true, nil
	})
}

// Versions lists the history of a file, newest first; scope is "" for server.yaml. before, above zero, is the id of the
// last version of the previous page.
func (m *Manager) Versions(ctx context.Context, scope string, limit int, before int64) ([]store.ConfigVersion, error) {
	return m.store.ConfigVersions(ctx, scope, limit, before)
}

// Version returns one version with its content. An empty content means the file did not exist (it was deleted).
func (m *Manager) Version(ctx context.Context, id int64) (store.ConfigVersion, error) {
	return m.store.ConfigVersion(ctx, id)
}

// Restore puts an older version of a file back as a new one. A version recorded when the file was deleted deletes it.
func (m *Manager) Restore(ctx context.Context, id int64, ch Change) (Outcome, error) {
	v, err := m.store.ConfigVersion(ctx, id)
	if err != nil {
		return Outcome{}, err
	}
	if ch.Comment == "" {
		ch.Comment = fmt.Sprintf("restored version %d", id)
	}
	return m.change(ctx, v.Scope, ch, store.SourceRestore, func(cur *diskFile) ([]byte, bool, error) {
		if v.Content == "" {
			if cur == nil {
				return nil, false, nil
			}
			return nil, true, nil
		}
		return []byte(v.Content), false, nil
	})
}

// change is the one path every change takes. Under the lock it reads the directory, checks what the change was based
// on, builds the next text of the file, loads and checks the whole configuration as it would be, asks the appliers,
// writes the file atomically, makes the appliers live and records the version. Any refusal leaves the disk and the
// configuration in force as they were. build gets nil when the file does not exist; it returns the next text, or remove.
func (m *Manager) change(ctx context.Context, scope string, ch Change, source string, build func(cur *diskFile) (content []byte, remove bool, err error)) (Outcome, error) {
	if scope != "" && !projectName.MatchString(scope) {
		return Outcome{}, &InvalidError{Issues: model.Issues{{Severity: model.SeverityError, Path: scope, Code: model.CodeBadValue, Message: fmt.Sprintf("%q is not a project name", scope)}}}
	}
	if err := ctx.Err(); err != nil {
		return Outcome{}, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	snap, err := readSnapshot(m.dir)
	if err != nil {
		return Outcome{}, err
	}
	var cur *diskFile
	curHash := ""
	if scope == "" {
		cur, curHash = &snap.server, hashOf(snap.server.content)
	} else if f, ok := snap.projects[scope]; ok {
		cur, curHash = &f, hashOf(f.content)
	}
	if !ch.Force && ch.BaseHash != "" && ch.BaseHash != curHash {
		return Outcome{}, &ChangedError{Hash: curHash}
	}
	content, remove, err := build(cur)
	if err != nil {
		return Outcome{}, err
	}
	if cur == nil && remove {
		return Outcome{Scope: scope}, nil // restoring the absence of a file that is absent
	}
	next := snap.with(m.dir, scope, content, remove)
	cfg, issues, err := next.check()
	if err != nil {
		return Outcome{}, err
	}
	if cfg == nil {
		return Outcome{}, &InvalidError{Issues: issues}
	}
	newHash := ""
	if !remove {
		newHash = hashOf(content)
	}
	if newHash == curHash && m.applied[scope] == curHash {
		return Outcome{Scope: scope, Hash: newHash, Issues: issues}, nil
	}
	commits, err := m.prepare(cfg)
	if err != nil {
		return Outcome{}, err
	}
	path := filepath.Join(m.dir, model.ServerFileName)
	if scope != "" {
		path = filepath.Join(m.dir, model.ProjectsDirName, scope+".yaml")
		if cur != nil {
			path = cur.path
		}
	}
	if remove {
		err = os.Remove(path)
	} else {
		err = writeFile(path, content)
	}
	if err != nil {
		rollback(commits)
		return Outcome{}, err
	}
	m.install(cfg, commits, next.hashes())

	out := Outcome{Scope: scope, Hash: newHash, Issues: issues}
	if newHash != curHash {
		if out.Version, err = m.record(ctx, scope, content, source, ch); err != nil {
			m.log.Error("could not record the configuration version", "scope", scope, "err", err)
		}
	}
	m.log.Info("configuration applied", "source", source, "scope", scope, "actor", ch.Actor, "hash", short(newHash))
	return out, nil
}

// prepare asks every applier, in order; when one refuses it rolls back the ones before it.
func (m *Manager) prepare(next *model.Config) ([]Commit, error) {
	old := m.current.Load()
	commits := make([]Commit, 0, len(m.appliers))
	for _, a := range m.appliers {
		c, err := a.Prepare(old, next)
		if err != nil {
			rollback(commits)
			return nil, err
		}
		if c != nil {
			commits = append(commits, c)
		}
	}
	return commits, nil
}

func rollback(commits []Commit) {
	for i := len(commits) - 1; i >= 0; i-- {
		commits[i].Rollback()
	}
}

// install makes a prepared configuration the one in force.
func (m *Manager) install(cfg *model.Config, commits []Commit, hashes map[string]string) {
	for _, c := range commits {
		c.Commit()
	}
	m.current.Store(cfg)
	m.applied, m.problem, m.seen = hashes, "", ""
}

// record adds a version of a file; content is empty for a file that no longer exists.
func (m *Manager) record(ctx context.Context, scope string, content []byte, source string, ch Change) (int64, error) {
	hash := ""
	if len(content) > 0 {
		hash = hashOf(content)
	}
	return m.store.AddConfigVersion(ctx, store.ConfigVersion{
		Scope: scope, At: m.now(), Hash: hash, Source: source, Actor: ch.Actor, Comment: ch.Comment, Content: string(content),
	})
}

func short(hash string) string {
	if len(hash) > 12 {
		return hash[:12]
	}
	return hash
}

// Reload applies the files when they were changed under the agent. It reports whether a new configuration was applied.
// A file that is invalid, or that an applier refuses, is reported by Problem and ignored: the agent keeps running the
// configuration in force until the files are valid again. A *BusyError leaves the files to be tried at the next call.
// The new state is recorded as a version of every file that differs, with the actor "file".
func (m *Manager) Reload(ctx context.Context) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	snap, err := readSnapshot(m.dir)
	if err != nil {
		m.problem = err.Error()
		return false, err
	}
	hashes := snap.hashes()
	if mapsEqual(hashes, m.applied) {
		m.problem, m.seen = "", ""
		return false, nil
	}
	state := stateOf(hashes)
	cfg, issues, err := snap.check()
	if err != nil {
		return false, err
	}
	if cfg == nil {
		m.problem = (&InvalidError{Issues: issues}).Error()
		if m.seen != state {
			m.seen = state
			m.log.Error("the configuration on disk is invalid: keeping the running configuration", "problem", m.problem)
		}
		return false, &InvalidError{Issues: issues}
	}
	commits, err := m.prepare(cfg)
	if err != nil {
		var busy *BusyError
		if errors.As(err, &busy) {
			if m.seen != state {
				m.seen = state
				m.log.Warn("a change of the configuration on disk waits until it can be applied", "reason", busy.Reason)
			}
			return false, err
		}
		m.problem = err.Error()
		if m.seen != state {
			m.seen = state
			m.log.Error("the configuration on disk cannot be applied: keeping the running configuration", "err", err)
		}
		return false, err
	}
	for _, is := range issues {
		m.log.Warn("configuration change", "detail", is.Error())
	}
	old := m.applied
	m.install(cfg, commits, hashes)
	ch := Change{Actor: ActorFile}
	for scope, f := range allFiles(snap) {
		if old[scope] != hashes[scope] {
			if _, err := m.record(ctx, scope, f.content, store.SourceFile, ch); err != nil {
				m.log.Error("could not record the configuration version", "scope", scope, "err", err)
			}
		}
	}
	for scope := range old {
		if _, ok := hashes[scope]; !ok {
			if _, err := m.record(ctx, scope, nil, store.SourceFile, ch); err != nil {
				m.log.Error("could not record the configuration version", "scope", scope, "err", err)
			}
		}
	}
	m.log.Info("configuration applied", "source", store.SourceFile, "projects", len(cfg.Projects))
	return true, nil
}

// Watch calls Reload every interval until ctx ends. Reload reports what it refuses; nothing is returned here.
func (m *Manager) Watch(ctx context.Context, every time.Duration) {
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			_, _ = m.Reload(ctx)
		}
	}
}

func mapsEqual(a, b map[string]string) bool {
	if len(a) != len(b) {
		return false
	}
	for k, v := range a {
		if b[k] != v {
			return false
		}
	}
	return true
}

// stateOf names a state of the directory by its hashes, to tell whether a problem was reported already.
func stateOf(hashes map[string]string) string {
	var b strings.Builder
	for _, k := range sortedKeys(hashes) {
		b.WriteString(k + "=" + hashes[k] + ";")
	}
	return hashOf([]byte(b.String()))
}

func sortedKeys(m map[string]string) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}
