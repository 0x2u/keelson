package databases

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/confmgr"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/notify"
	"github.com/0x2u/keelson/agent/internal/schedule"
	"github.com/0x2u/keelson/agent/internal/secrets"
)

// The backup of the server itself: what is needed to put it back on another machine, and that lives nowhere else. It is a
// tar.gz of server.yaml, the project files and the files of the secrets and connections, with a manifest, encrypted to the
// keys of platform.backups and stored in its destinations. What identifies the machine to a dashboard (its token, its
// certificates) is not in it: a new machine has its own.
const (
	// serverPrefix holds the backups of servers in a destination. No database can be named so: names start with a letter or
	// a digit.
	serverPrefix = "_server/"
	// serverStateFile remembers the last runs, under the data directory.
	serverStateFile = "server-backup.json"
	// serverFormat is the version of the archive's layout.
	serverFormat = 1
	// maxServerArchive bounds what is read of an archive, once unpacked: a scope of secrets is at most 256 KiB.
	maxServerArchive = 64 << 20
	// serverBackupTimeout bounds one backup or one restore: the files are small, the destination may be slow.
	serverBackupTimeout = 10 * time.Minute
	// serverRetry is how long after a failed run the next one is made, whatever the schedule.
	serverRetry = time.Hour
	// serverRealert is how long a failure streak that goes on waits before it is told again.
	serverRealert = 24 * time.Hour
	// serverListed is how many backups an answer lists.
	serverListed = 200

	manifestName = "manifest.json"
	configPrefix = "config/"
)

// ErrServerBackupBusy is a second backup or restore of the server while one runs.
var ErrServerBackupBusy = errors.New("a backup or a restore of the server is running: wait for it to end")

// ServerFiles is the configuration of the server as files: *confmgr.Manager.
type ServerFiles interface {
	Files() (confmgr.Files, error)
	CheckImport(confmgr.Files) (model.Issues, error)
	Import(ctx context.Context, f confmgr.Files, ch confmgr.Change, before func() error) ([]string, error)
}

// SecretFiles is the secrets of the server as files: *secrets.Store.
type SecretFiles interface {
	Export() (map[string][]byte, error)
	Import(map[string][]byte) error
}

// manifest is the first file of an archive.
type manifest struct {
	Format       int                      `json:"format"`
	Server       string                   `json:"server"`
	TakenAt      time.Time                `json:"taken_at"`
	AgentVersion string                   `json:"agent_version"`
	Serving      []apitypes.ServedVersion `json:"serving"`
}

// serverState is what is remembered of the runs.
type serverState struct {
	LastRun     *apitypes.ServerBackupRun `json:"last_run,omitempty"`
	LastSuccess *apitypes.ServerBackupRun `json:"last_success,omitempty"`
	// AlertedAt is when the failure streak that goes on was last told; zero when none is.
	AlertedAt time.Time `json:"alerted_at,omitzero"`
}

// serverKey is where the backup of a server taken at t is stored: "_server/<name>-<YYYYMMDDTHHMMSSZ>.tar.gz.age".
func serverKey(server string, t time.Time) string {
	return serverPrefix + server + "-" + t.UTC().Format(keyTimeLayout) + volumeKeySuffix
}

// parseServerKey reads the server and the time back from a key; ok is false for any other object.
func parseServerKey(key string) (server string, t time.Time, ok bool) {
	rest, ok := strings.CutPrefix(key, serverPrefix)
	if !ok {
		return "", time.Time{}, false
	}
	if rest, ok = strings.CutSuffix(rest, volumeKeySuffix); !ok {
		return "", time.Time{}, false
	}
	i := strings.LastIndexByte(rest, '-')
	if i < 0 || !model.ValidName(rest[:i]) {
		return "", time.Time{}, false
	}
	t, err := time.ParseInLocation(keyTimeLayout, rest[i+1:], time.UTC)
	return rest[:i], t, err == nil
}

// serverName is the name of the server in keys.
func serverName(srv *model.Server) string {
	if srv == nil || srv.Name == "" {
		return "server"
	}
	return srv.Name
}

func (s *Service) serverPlan() (*model.Server, model.BackupDefaults) {
	srv := s.current().server
	return srv, srv.BackupPlan()
}

// serverDests builds the destinations of the backups of the server.
func (s *Service) serverDests(plan model.BackupDefaults) ([]namedDest, error) {
	return s.newDests(&model.Backups{Destinations: plan.Destinations})
}

// beginServer takes the one turn there is for a backup or a restore of the server.
func (s *Service) beginServer() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	switch {
	case s.closed:
		return ErrShuttingDown
	case s.serverBusy:
		return ErrServerBackupBusy
	}
	s.serverBusy = true
	s.wg.Add(1)
	return nil
}

func (s *Service) endServer() {
	s.mu.Lock()
	s.serverBusy = false
	s.mu.Unlock()
	s.wg.Done()
}

// BackupServer makes a backup of the server now. How it went is remembered, told in the notifications when it fails, and
// returned: the error is only for a run that could not start.
func (s *Service) BackupServer(ctx context.Context) (apitypes.ServerBackupRun, error) {
	if err := s.beginServer(); err != nil {
		return apitypes.ServerBackupRun{}, err
	}
	defer s.endServer()
	ctx, cancel := context.WithTimeout(ctx, serverBackupTimeout)
	defer cancel()
	defer context.AfterFunc(s.ctx, cancel)()
	run := apitypes.ServerBackupRun{StartedAt: s.now().UTC()}
	err := s.backupServer(ctx, &run)
	run.EndedAt, run.OK = s.now().UTC(), err == nil
	if err != nil {
		run.Error = err.Error()
		s.log.Warn("the backup of the server failed", "err", err)
	} else {
		s.log.Info("backed the server up", "key", run.Key, "bytes", run.SizeBytes, "projects", run.Projects)
	}
	s.finishServerRun(run)
	return run, nil
}

func (s *Service) backupServer(ctx context.Context, run *apitypes.ServerBackupRun) error {
	srv, plan := s.serverPlan()
	if len(plan.Recipients) == 0 {
		return errors.New("the backups of the server hold its secrets and are only kept encrypted: add an age public key to platform.backups.recipients")
	}
	dests, err := s.serverDests(plan)
	if err != nil {
		return err
	}
	conf, err := s.serverFiles.Files()
	if err != nil {
		return fmt.Errorf("read the configuration: %w", err)
	}
	files, err := s.secretFiles.Export()
	if err != nil {
		return fmt.Errorf("read the secrets: %w", err)
	}
	m := manifest{Format: serverFormat, Server: serverName(srv), TakenAt: run.StartedAt, AgentVersion: s.version, Serving: []apitypes.ServedVersion{}}
	states, err := s.store.ServiceStates(ctx, "")
	if err != nil {
		return err
	}
	for _, st := range states {
		m.Serving = append(m.Serving, apitypes.ServedVersion{Ref: st.Ref, Kind: st.Kind, Version: st.Version})
	}
	files[configPrefix+model.ServerFileName] = conf.Server
	for name, content := range conf.Projects {
		files[configPrefix+model.ProjectsDirName+"/"+name+".yaml"] = content
	}
	run.Projects = len(conf.Projects)

	dir, cleanup, err := s.stage()
	if err != nil {
		return err
	}
	defer cleanup()
	plain, encrypted := filepath.Join(dir, "server"), filepath.Join(dir, "server.age")
	if err := writeServerArchive(plain, m, files); err != nil {
		return fmt.Errorf("write the archive: %w", err)
	}
	if run.SizeBytes, err = encryptFile(plain, encrypted, plan.Recipients); err != nil {
		return fmt.Errorf("encrypt: %w", err)
	}
	if err := os.Remove(plain); err != nil {
		return err
	}
	key, err := putNew(ctx, dests, func(t time.Time) string { return serverKey(m.Server, t) }, run.StartedAt, encrypted, func(string) {})
	if err != nil {
		return fmt.Errorf("store %s: %w", key, err)
	}
	run.Key = key
	keep := model.DefaultBackupKeep
	if plan.Server != nil {
		keep = plan.Server.KeepCount()
	}
	for _, d := range dests {
		s.pruneServerBackups(ctx, d, m.Server, key, keep)
	}
	return nil
}

// pruneServerBackups deletes the oldest backups of this server beyond keep. Those of other servers in the same destination
// are theirs, and the one just made stays whatever the clock says. A failure is logged: the backup is good.
func (s *Service) pruneServerBackups(ctx context.Context, d namedDest, server, fresh string, keep int) {
	objects, err := d.dest.List(ctx, serverPrefix)
	if err != nil {
		s.log.Warn("could not list the backups of the server to delete the old ones", "destination", d.name, "err", err)
		return
	}
	var mine []apitypes.ServerBackup
	for _, b := range serverBackupsOf(objects) {
		if b.Server == server {
			mine = append(mine, b)
		}
	}
	for i, b := range mine {
		if i < keep || b.Key == fresh {
			continue
		}
		if err := d.dest.Delete(ctx, b.Key); err != nil {
			s.log.Warn("could not delete an old backup of the server", "destination", d.name, "key", b.Key, "err", err)
		}
	}
}

// serverBackupsOf keeps the objects that are backups of servers, newest first.
func serverBackupsOf(objects []Object) []apitypes.ServerBackup {
	out := []apitypes.ServerBackup{}
	for _, o := range objects {
		if server, t, ok := parseServerKey(o.Key); ok {
			out = append(out, apitypes.ServerBackup{Key: o.Key, Server: server, CreatedAt: t, SizeBytes: o.Size})
		}
	}
	slices.SortFunc(out, func(a, b apitypes.ServerBackup) int {
		if c := b.CreatedAt.Compare(a.CreatedAt); c != 0 {
			return c
		}
		return strings.Compare(a.Key, b.Key)
	})
	return out
}

// writeServerArchive writes the manifest, then the files in the order of their paths.
func writeServerArchive(path string, m manifest, files map[string][]byte) error {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	defer f.Close()
	gz := gzip.NewWriter(f)
	tw := tar.NewWriter(gz)
	add := func(name string, content []byte) error {
		if err := tw.WriteHeader(&tar.Header{Name: name, Mode: 0o600, Size: int64(len(content)), ModTime: m.TakenAt, Typeflag: tar.TypeReg}); err != nil {
			return err
		}
		_, err := tw.Write(content)
		return err
	}
	head, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return err
	}
	if err := add(manifestName, head); err != nil {
		return err
	}
	for _, name := range slices.Sorted(maps.Keys(files)) {
		if err := add(name, files[name]); err != nil {
			return err
		}
	}
	return errors.Join(tw.Close(), gz.Close(), f.Close())
}

// serverArchive is an archive that was read and found to be what this agent writes.
type serverArchive struct {
	manifest
	conf        confmgr.Files
	secrets     map[string][]byte
	values      int
	connections []string
}

// readServerArchive reads an archive whole. Every path is checked: an unknown one refuses the archive, since the files are
// written where their path says.
func readServerArchive(path string) (serverArchive, error) {
	bad := func(format string, args ...any) (serverArchive, error) {
		return serverArchive{}, &RequestError{"this is not a backup of a server: " + fmt.Sprintf(format, args...)}
	}
	f, err := os.Open(path)
	if err != nil {
		return serverArchive{}, err
	}
	defer f.Close()
	gz, err := gzip.NewReader(f)
	if err != nil {
		return bad("it is not a compressed archive")
	}
	a := serverArchive{conf: confmgr.Files{Projects: map[string][]byte{}}, secrets: map[string][]byte{}, connections: []string{}}
	limited := &io.LimitedReader{R: gz, N: maxServerArchive + 1}
	tr := tar.NewReader(limited)
	for {
		h, err := tr.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return bad("the archive cannot be read to its end")
		}
		if h.Typeflag != tar.TypeReg {
			return bad("%q is not a file", h.Name)
		}
		var buf bytes.Buffer
		if _, err := io.Copy(&buf, tr); err != nil {
			return bad("the archive cannot be read to its end")
		}
		content := buf.Bytes()
		project, isProject := strings.CutPrefix(h.Name, configPrefix+model.ProjectsDirName+"/")
		project, isYAML := strings.CutSuffix(project, ".yaml")
		switch {
		case h.Name == manifestName:
			if err := json.Unmarshal(content, &a.manifest); err != nil || a.Format < 1 {
				return bad("its manifest cannot be read")
			}
			if a.Format > serverFormat {
				return serverArchive{}, &RequestError{fmt.Sprintf("this backup was made by a newer agent (%s): update this one first", a.AgentVersion)}
			}
		case h.Name == configPrefix+model.ServerFileName:
			a.conf.Server = content
		case isProject && isYAML && model.ValidName(project):
			a.conf.Projects[project] = content
		default:
			n, err := secrets.CheckExported(h.Name, content)
			if err != nil {
				return bad("%v", err)
			}
			a.secrets[h.Name] = content
			if name, ok := strings.CutPrefix(h.Name, "connections/"); ok {
				a.connections = append(a.connections, name)
			} else {
				a.values += n
			}
		}
	}
	switch {
	case limited.N <= 0:
		return bad("it is larger than %s", size(maxServerArchive))
	case a.Format == 0:
		return bad("it has no manifest")
	case len(a.conf.Server) == 0:
		return bad("it has no server file")
	}
	if a.Serving == nil {
		a.Serving = []apitypes.ServedVersion{}
	}
	slices.Sort(a.connections)
	return a, nil
}

// openServerBackup fetches a backup from the first destination that has it, decrypts it and reads it.
func (s *Service) openServerBackup(ctx context.Context, key, identity string) (serverArchive, error) {
	if _, _, ok := parseServerKey(key); !ok {
		return serverArchive{}, &RequestError{"backup is not the key of a backup of a server"}
	}
	_, plan := s.serverPlan()
	dests, err := s.serverDests(plan)
	if err != nil {
		return serverArchive{}, err
	}
	return s.openServerBackupFrom(ctx, dests, key, identity)
}

func (s *Service) openServerBackupFrom(ctx context.Context, dests []namedDest, key, identity string) (serverArchive, error) {
	id, err := parseIdentity(identity)
	if err != nil {
		return serverArchive{}, err
	}
	dir, cleanup, err := s.stage()
	if err != nil {
		return serverArchive{}, err
	}
	defer cleanup()
	encrypted, plain := filepath.Join(dir, "server.age"), filepath.Join(dir, "server")
	for i, d := range dests {
		if err = d.dest.Get(ctx, key, encrypted); err == nil {
			break
		}
		s.log.Warn("could not fetch a backup of a server", "destination", d.name, "key", key, "err", err)
		if i == len(dests)-1 {
			return serverArchive{}, classify(ErrDestination, err)
		}
	}
	if err := decryptFile(encrypted, plain, id); errors.Is(err, ErrWrongKey) {
		return serverArchive{}, &RequestError{"this key does not open the backup: it was encrypted to another one"}
	} else if err != nil {
		return serverArchive{}, &RequestError{err.Error()}
	}
	return readServerArchive(plain)
}

// RestoreServer reads a backup of a server and says what restoring it here changes; with Apply it does it, after a
// backup of what is here: the server file is replaced, the projects of the backup are replaced or added, the others stay, and the secrets it holds are written. The
// files are checked together first, and refused whole. Nothing is deployed and no data is touched.
func (s *Service) RestoreServer(ctx context.Context, req apitypes.ServerRestoreRequest, actor string) (apitypes.ServerRestore, []string, error) {
	fail := func(err error) (apitypes.ServerRestore, []string, error) { return apitypes.ServerRestore{}, nil, err }
	if err := s.beginServer(); err != nil {
		return fail(err)
	}
	defer s.endServer()
	ctx, cancel := context.WithTimeout(ctx, serverBackupTimeout)
	defer cancel()
	defer context.AfterFunc(s.ctx, cancel)()
	a, err := s.openServerBackup(ctx, req.Backup, req.Identity)
	if err != nil {
		return fail(err)
	}
	here, err := s.serverFiles.Files()
	if err != nil {
		return fail(err)
	}
	issues, err := s.serverFiles.CheckImport(a.conf)
	if err != nil {
		return fail(err)
	}
	out := apitypes.ServerRestore{
		Server: a.Server, TakenAt: a.TakenAt, AgentVersion: a.AgentVersion, ServerFileChanges: !bytes.Equal(a.conf.Server, here.Server),
		Projects: []apitypes.RestoredProject{}, Kept: []string{}, Secrets: a.values, Connections: a.connections, Serving: a.Serving, Issues: append([]model.Issue{}, issues...),
	}
	for _, name := range slices.Sorted(maps.Keys(a.conf.Projects)) {
		state := apitypes.RestoredNew
		if cur, ok := here.Projects[name]; ok {
			state = apitypes.RestoredReplaced
			if bytes.Equal(cur, a.conf.Projects[name]) {
				state = apitypes.RestoredSame
			}
		}
		out.Projects = append(out.Projects, apitypes.RestoredProject{Name: name, State: state})
	}
	for _, name := range slices.Sorted(maps.Keys(here.Projects)) {
		if _, ok := a.conf.Projects[name]; !ok {
			out.Kept = append(out.Kept, name)
		}
	}
	if !req.Apply {
		return out, nil, nil
	}
	// What is replaced here is kept first, as before the restore of a database: the versions of the files are in the history,
	// the values of the secrets are nowhere else.
	if _, plan := s.serverPlan(); len(here.Projects) > 0 && len(plan.Recipients) > 0 {
		run := apitypes.ServerBackupRun{StartedAt: s.now().UTC()}
		if err := s.backupServer(ctx, &run); err != nil {
			s.log.Error("the backup before a restore of the server failed: nothing was restored", "err", err)
			return fail(classify(ErrDestination, fmt.Errorf("back this server up before replacing it: %w", err)))
		}
		out.SafetyBackup = run.Key
	}
	ch := confmgr.Change{Actor: actor, Comment: "restored from the backup of " + a.Server + " of " + a.TakenAt.UTC().Format(time.RFC3339)}
	changed, err := s.serverFiles.Import(ctx, a.conf, ch, func() error { return s.secretFiles.Import(a.secrets) })
	if err != nil {
		return fail(err)
	}
	out.Applied = true
	return out, changed, nil
}

// ServerBackupState is how the backups of the server go, without asking the destinations.
func (s *Service) ServerBackupState() apitypes.ServerBackups {
	_, plan := s.serverPlan()
	out := apitypes.ServerBackups{Keep: model.DefaultBackupKeep, Recipients: len(plan.Recipients), Destinations: []string{}, Items: []apitypes.ServerBackup{}}
	for _, d := range s.destinations(&model.Backups{Destinations: plan.Destinations}) {
		out.Destinations = append(out.Destinations, describe(d))
		out.OffServer = out.OffServer || d.Connection != ""
	}
	st := s.serverRuns()
	out.LastRun, out.LastSuccess = st.LastRun, st.LastSuccess
	s.mu.Lock()
	out.Running = s.serverBusy
	s.mu.Unlock()
	if b := plan.Server; b != nil {
		out.Scheduled, out.Schedule, out.Timezone, out.Keep = true, b.Schedule, b.Timezone, b.KeepCount()
		if next := nextServerBackup(b, st, s.now()); !next.IsZero() {
			next = next.UTC()
			out.NextRun = &next
		}
	}
	return out
}

// ServerBackups is ServerBackupState with the backups the destinations hold.
func (s *Service) ServerBackups(ctx context.Context) (apitypes.ServerBackups, error) {
	out := s.ServerBackupState()
	_, plan := s.serverPlan()
	seen := map[string]bool{}
	var all []Object
	for _, d := range s.destinations(&model.Backups{Destinations: plan.Destinations}) {
		dest, err := s.newDest(d)
		var objects []Object
		if err == nil {
			objects, err = dest.List(ctx, serverPrefix)
		}
		if err != nil {
			s.log.Warn("could not list the backups of the server", "destination", describe(d), "err", err)
			out.Unreachable = append(out.Unreachable, describe(d))
			continue
		}
		for _, o := range objects {
			if !seen[o.Key] {
				seen[o.Key] = true
				all = append(all, o)
			}
		}
	}
	out.Items = serverBackupsOf(all)
	out.Items = out.Items[:min(len(out.Items), serverListed)]
	return out, nil
}

// nextServerBackup is when the next backup is due: at once when none was ever made (it proves the keys and the destination
// work), an hour after a failure, else at the first time of the schedule after the last run. A time that passed while the
// agent was down is due at once.
func nextServerBackup(b *model.ServerBackups, st serverState, now time.Time) time.Time {
	if st.LastRun == nil {
		return now
	}
	sched, err := schedule.Parse(b.Schedule, b.Location())
	if err != nil {
		return time.Time{} // the loader refuses it
	}
	next := sched.Next(st.LastRun.StartedAt)
	if !st.LastRun.OK {
		if retry := st.LastRun.StartedAt.Add(serverRetry); next.IsZero() || retry.Before(next) {
			next = retry
		}
	}
	if !next.IsZero() && next.Before(now) {
		return now
	}
	return next
}

// RunServerBackups makes the scheduled backups of the server until ctx ends. The server file is read at every look, so a
// change of it is followed.
func (s *Service) RunServerBackups(ctx context.Context, look time.Duration) {
	for {
		if _, plan := s.serverPlan(); plan.Server != nil {
			now := s.now()
			if next := nextServerBackup(plan.Server, s.serverRuns(), now); !next.IsZero() && !next.After(now) {
				if _, err := s.BackupServer(ctx); err != nil && !errors.Is(err, ErrServerBackupBusy) {
					s.log.Warn("could not start the backup of the server", "err", err)
				}
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(look):
		}
	}
}

func (s *Service) serverStatePath() string { return filepath.Join(s.dir, serverStateFile) }

// serverRuns reads what is remembered of the runs; a file that cannot be read is no memory.
func (s *Service) serverRuns() serverState {
	s.serverMu.Lock()
	defer s.serverMu.Unlock()
	if s.serverLoaded {
		return s.serverState
	}
	s.serverLoaded = true
	if b, err := os.ReadFile(s.serverStatePath()); err == nil {
		if err := json.Unmarshal(b, &s.serverState); err != nil {
			s.log.Warn("the memory of the server's backups cannot be read: it starts again", "err", err)
			s.serverState = serverState{}
		}
	}
	return s.serverState
}

// finishServerRun remembers a run and tells of it: a failure when the streak starts and every day it goes on, and the first
// success after one that was told.
func (s *Service) finishServerRun(run apitypes.ServerBackupRun) {
	st := s.serverRuns()
	st.LastRun = &run
	var ev *notify.Event
	switch {
	case run.OK:
		st.LastSuccess = &run
		if !st.AlertedAt.IsZero() {
			ev = &notify.Event{Type: notify.EventJobRecovered, Severity: notify.SeverityInfo, Title: "the backup of the server is working again"}
		}
		st.AlertedAt = time.Time{}
	case st.AlertedAt.IsZero() || run.EndedAt.Sub(st.AlertedAt) >= serverRealert:
		msg := run.Error
		if st.LastSuccess == nil {
			msg += "\nNo backup of this server was ever made."
		} else {
			msg += "\nThe last good one is of " + st.LastSuccess.StartedAt.Format("2006-01-02 15:04") + " UTC."
		}
		ev = &notify.Event{Type: notify.EventJobFailed, Severity: notify.SeverityWarning, Title: "the backup of the server failed", Message: msg}
		st.AlertedAt = run.EndedAt
	}
	s.serverMu.Lock()
	s.serverState = st
	b, err := json.Marshal(st)
	if err == nil {
		tmp := s.serverStatePath() + ".tmp"
		if err = os.WriteFile(tmp, b, 0o600); err == nil {
			err = os.Rename(tmp, s.serverStatePath())
		}
	}
	s.serverMu.Unlock()
	if err != nil {
		s.log.Warn("could not remember the backup of the server", "err", err)
	}
	if ev != nil && s.emit != nil {
		s.emit.Emit(*ev)
	}
}
