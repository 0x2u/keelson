package databases

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"filippo.io/age"

	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
	"github.com/0x2u/keelson/agent/internal/volumesnap"
)

// Replacing the files of a volume or of a sqlite database that an application may have open goes in this order: the backup
// is fetched, decrypted and read back; a safety backup of what is there is taken; the services that mount the files are
// held, so that no deployment moves them; what was running of them is recorded on disk, then stopped; the files are swapped
// by a container (`keelson-agent volume-restore` or `sqlite-restore`, which puts the old ones back when it fails); and the
// containers are started again, whatever happened. The record on disk is what RecoverRestores works from when the agent
// stopped in between.

const (
	// restoresDir, under the data directory, holds one file for each restore that has stopped containers.
	restoresDir = "restores"
	// startTimeout bounds starting the containers again, and settleTimeout putting the files of a failed swap in order.
	startTimeout  = 2 * time.Minute
	settleTimeout = 10 * time.Minute
)

// heldContainer is a container a restore stops and starts again.
type heldContainer struct {
	Name    string    `json:"name"`
	Service model.Ref `json:"service"`
	Timeout int       `json:"stop_timeout_seconds"`
}

// interrupted is what a restore records before it stops anything: enough to settle it without the configuration.
type interrupted struct {
	Run        string          `json:"run"`
	Database   model.Ref       `json:"database"`
	Engine     string          `json:"engine"`
	Mount      string          `json:"mount"`
	File       string          `json:"file,omitempty"`
	Containers []heldContainer `json:"containers"`
}

// restoreContainer names the container that swaps the files of a run.
func restoreContainer(run string) string { return toolPrefix + "restore-" + run }

// filesKey names what holds the files of a sqlite or volume database, "" for anything else.
func (st *state) filesKey(ref model.Ref) string {
	in, ok := st.byRef[ref]
	if !ok {
		return ""
	}
	spec := in.Service.Spec.(*model.Database)
	if !fileEngine(spec.Engine) {
		return ""
	}
	mount, _ := filesOf(ref, spec)
	return mount
}

// sharesFiles says another database than ref, among those of busy, keeps its files where ref does. Called with mu held.
func sharesFiles[T any](st *state, ref model.Ref, busy map[model.Ref]T) bool {
	key := st.filesKey(ref)
	if key == "" {
		return false
	}
	for other := range busy {
		if other != ref && st.filesKey(other) == key {
			return true
		}
	}
	return false
}

// restoringFilesOf says a restore of another database is replacing the files of ref. Called with mu held.
func (s *Service) restoringFilesOf(ref model.Ref) bool {
	return sharesFiles(s.current(), ref, s.restoring)
}

// lockTarget marks a database as being overwritten, by a restore or a clone. It refuses while a restore, a test, a backup
// or a clone uses it, or anything uses the files it lives in. unlock gives it back.
func (s *Service) lockTarget(ref model.Ref) (unlock func(), err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	st := s.current()
	switch {
	case s.closed:
		return nil, ErrShuttingDown
	case s.restoring[ref] || s.restoringFilesOf(ref):
		return nil, ErrRestoreBusy
	case s.testing[ref] || sharesFiles(st, ref, s.testing):
		return nil, ErrTestBusy
	case s.backups[ref] > 0 || s.reading[ref] > 0 || sharesFiles(st, ref, s.backups) || sharesFiles(st, ref, s.reading):
		return nil, fmt.Errorf("restore of %s refused: %w", ref, ErrBackupBusy)
	}
	s.restoring[ref] = true
	return func() { s.endRestore(ref) }, nil
}

// background starts a restore or a clone over the database ref and records it as a run of it. It is not cancelled by a
// configuration reload: it works with the definitions it started with. It is cancelled when the agent shuts down. The run is
// not pruned here: the runs of a database's backups share its reference and the scheduler prunes them all. done gives back
// what the run holds, also when it could not be started.
func (s *Service) background(ctx context.Context, ref model.Ref, trigger string, done func(),
	run func(ctx context.Context, runID string, out func(string)) error, attrs ...any) (string, error) {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		done()
		return "", ErrShuttingDown
	}
	s.wg.Add(1)
	s.mu.Unlock()

	runID := store.NewID()
	if err := s.store.CreateJobRun(ctx, store.JobRun{ID: runID, Ref: ref, Trigger: trigger, Status: store.JobRunning, StartedAt: s.now()}); err != nil {
		done()
		s.wg.Done()
		return "", err
	}
	go func() {
		defer s.wg.Done()
		defer done()
		ctx, cancel := context.WithTimeout(s.ctx, restoreTimeout)
		defer cancel()

		var out output
		err := run(ctx, runID, out.add)
		status, detail := store.JobSucceeded, ""
		if err != nil {
			status, detail = store.JobFailed, err.Error()
			if errors.Is(ctx.Err(), context.DeadlineExceeded) {
				detail = fmt.Sprintf("timed out after %s", restoreTimeout)
			} else if s.ctx.Err() != nil {
				detail = "cancelled: the agent is shutting down"
			}
		}
		if ferr := s.store.FinishJobRun(context.Background(), runID, status, detail, out.String(), s.now()); ferr != nil {
			s.log.Error("record "+trigger+" run", "database", ref, "run", runID, "err", ferr)
		}
		s.log.Info(trigger+" finished", append([]any{"database", ref, "run", runID, "status", status, "detail", detail}, attrs...)...)
	}()
	return runID, nil
}

// touches says a mount gives access to the files of db. name is the volume's name, "" for a bind; source the path on the
// server.
func touches(db resolved, name, source string) bool {
	if !path.IsAbs(db.mount) { // a volume, mounted by name or by the directory the engine keeps it in
		return name == db.mount || strings.Contains(source+"/", "/volumes/"+db.mount+"/_data/")
	}
	file := path.Join(db.mount, db.file)
	return source != "" && (file == source || strings.HasPrefix(file, strings.TrimSuffix(source, "/")+"/"))
}

// containerServices are the container services of the database's project and environment.
func (s *Service) containerServices(db resolved) map[model.Ref]*model.Container {
	services := map[model.Ref]*model.Container{}
	for _, in := range s.current().all {
		if ct, ok := in.Service.Spec.(*model.Container); ok && in.Ref.Project == db.Ref.Project && in.Ref.Env == db.Ref.Env {
			services[in.Ref] = ct
		}
	}
	return services
}

// mounters are the container services of the database's project and environment whose file mounts its files, by name.
func (s *Service) mounters(db resolved) []model.Ref {
	var refs []model.Ref
	for ref, ct := range s.containerServices(db) {
		if ct.Run == nil {
			continue
		}
		if slices.ContainsFunc(ct.Run.Volumes, func(v string) bool {
			source, _, _ := strings.Cut(v, ":")
			if path.IsAbs(source) {
				return touches(db, "", path.Clean(source))
			}
			return touches(db, ref.Volume(source), "")
		}) {
			refs = append(refs, ref)
		}
	}
	slices.SortFunc(refs, func(a, b model.Ref) int { return strings.Compare(a.Service, b.Service) })
	return refs
}

// mounting lists the running containers that have the files of db mounted. Those of the services of the database's project
// and environment are what a restore stops; one of anything else that can write to them refuses it (ErrInUse).
func (s *Service) mounting(ctx context.Context, db resolved) ([]heldContainer, error) {
	list, err := s.eng.ListContainers(ctx, false)
	if err != nil {
		return nil, classify(ErrServer, err)
	}
	services := s.containerServices(db)
	// An adopted container carries no label of the agent: its service is known by the name it serves under.
	adopted := map[string]model.Ref{}
	for ref := range services {
		st, err := s.store.GetServiceState(ctx, ref)
		if err != nil && !errors.Is(err, store.ErrNotFound) {
			return nil, err
		}
		if st.Container != "" {
			adopted[st.Container] = ref
		}
	}
	var held []heldContainer
	for _, c := range list {
		if c.Labels[jobLabel] == "true" && strings.HasPrefix(c.Name, toolPrefix) {
			continue // a container of this package: backups and tests of these files are locked out
		}
		detail, err := s.eng.Inspect(ctx, c.ID)
		if docker.IsNotFound(err) {
			continue
		}
		if err != nil {
			return nil, classify(ErrServer, err)
		}
		uses, writes := false, false
		for _, m := range detail.Mounts {
			if touches(db, m.Name, m.Source) {
				uses, writes = true, writes || !m.ReadOnly
			}
		}
		if !uses {
			continue
		}
		ref, ours := adopted[c.Name]
		if !ours && c.Labels[model.LabelManaged] == "true" && c.Labels[model.LabelRole] != model.RoleStep &&
			c.Labels[model.LabelProject] == db.Ref.Project && c.Labels[model.LabelEnv] == db.Ref.Env {
			ref, ours = model.Of(db.Ref.Project, c.Labels[model.LabelService], db.Ref.Env), true
		}
		if !ours {
			if writes {
				return nil, fmt.Errorf("%w: the container %s can write to %s and is not a running service of %s (%s): wait for it to end or stop it first",
					ErrInUse, c.Name, describeFiles(db), db.Ref.Project, db.Ref.Env)
			}
			continue
		}
		timeout := (&model.Run{}).Stop()
		if ct := services[ref]; ct != nil {
			timeout = ct.Run.Stop()
		}
		held = append(held, heldContainer{Name: c.Name, Service: ref, Timeout: int(timeout.Seconds())})
	}
	return held, nil
}

// holdServices holds every service that mounts the files of db, so that no deployment runs beside the swap. It refuses at
// once what a restore cannot go through: a service that is being deployed, or a writer it would not stop.
func (s *Service) holdServices(ctx context.Context, db resolved) (release func(), err error) {
	containers, err := s.mounting(ctx, db)
	if err != nil {
		return nil, err
	}
	refs := s.mounters(db)
	for _, c := range containers {
		if !slices.Contains(refs, c.Service) {
			refs = append(refs, c.Service)
		}
	}
	return s.services.HoldServices(refs)
}

// stageFiles brings the backup of a sqlite or volume database to the point where it can be put in place: fetched from the
// first destination that has it, decrypted into dir/dump and read to its end. Nothing on the server is touched.
func (s *Service) stageFiles(ctx context.Context, db resolved, key string, identity age.Identity, dir string, out func(string)) error {
	dests, err := s.newDests(db.Backups)
	if err != nil {
		return err
	}
	if err := fetch(ctx, dests, key, identity, dir); err != nil {
		return err
	}
	out("the backup is fetched and decrypted")
	if db.Engine == engineVolume {
		sum, err := volumesnap.Check(ctx, filepath.Join(dir, "dump"))
		if err != nil {
			return fmt.Errorf("verify the backup: %w", err)
		}
		out("the archive is verified: " + describeContent(sum))
		return nil
	}
	sum, err := s.sqliteCmd(ctx, db, []string{dir + ":" + outMount}, "sqlite-check", outMount+"/dump")
	if err != nil {
		return fmt.Errorf("verify the backup: %w", err)
	}
	out(fmt.Sprintf("the database is verified: %d tables, integrity ok", sum.Tables))
	return nil
}

// safetyBackup saves what is about to be replaced: without it nothing is overwritten. Files that do not exist yet need none.
func (s *Service) safetyBackup(ctx context.Context, db resolved, out func(string)) error {
	if db.Engine == engineVolume {
		exists, err := s.eng.VolumeExists(ctx, db.mount)
		if err != nil {
			return classify(ErrServer, err)
		}
		if !exists {
			out("the volume does not exist yet: there is nothing to save first")
			return nil
		}
	}
	out("taking a safety backup of what is there before it is overwritten")
	err := s.doBackup(ctx, db, KindPreRestore, out)
	switch {
	case err == nil:
		return nil
	case db.Engine == engineSQLite && strings.Contains(err.Error(), "stat "+liveFile(db)+": no such file or directory"):
		out("there is no database file yet: there is nothing to save first")
		return nil
	}
	return fmt.Errorf("the safety backup failed, so nothing was overwritten: %w", err)
}

// overwriteFiles replaces the files of db with the staged, verified backup dir/dump. The services that mount them are held
// by the caller.
func (s *Service) overwriteFiles(ctx context.Context, db resolved, runID, dir string, out func(string)) error {
	if err := s.safetyBackup(ctx, db, out); err != nil {
		return err
	}
	containers, err := s.mounting(ctx, db)
	if err != nil {
		return fmt.Errorf("%w: nothing was overwritten", err)
	}
	record := interrupted{Run: runID, Database: db.Ref, Engine: db.Engine, Mount: db.mount, File: db.file, Containers: containers}
	if err := s.writeRecord(record); err != nil {
		return fmt.Errorf("record the restore: %w: nothing was overwritten", err)
	}
	for _, c := range containers {
		out("stopping " + c.Name)
		if err := s.eng.Stop(ctx, c.Name, c.Timeout); err != nil && !docker.IsNotFound(err) {
			return errors.Join(fmt.Errorf("stop %s: %w: nothing was overwritten", c.Name, err), s.resume(record, out))
		}
	}
	if err := s.swapFiles(ctx, db, runID, dir, out); err != nil {
		settle, cancel := context.WithTimeout(context.WithoutCancel(ctx), settleTimeout)
		defer cancel()
		if serr := s.settleFiles(settle, db, runID); serr != nil {
			return fmt.Errorf("%w; what it left could not be settled (%v): the containers that use these files are left stopped, restart the agent to try again", err, serr)
		}
		return errors.Join(err, s.resume(record, out))
	}
	return s.resume(record, out)
}

// swapFiles runs the container that puts dir/dump in the place of the files of db.
func (s *Service) swapFiles(ctx context.Context, db resolved, runID, dir string, out func(string)) error {
	binds := []string{db.mount + ":" + dataMount, dir + ":" + outMount + ":ro"}
	if db.Engine == engineSQLite {
		lines, err := s.agentRun(ctx, db, restoreContainer(runID), binds, "sqlite-restore", outMount+"/dump", liveFile(db))
		if err != nil {
			return fmt.Errorf("restore: %w", err)
		}
		sum, err := sqliteSummary(lines, "sqlite-restore")
		if err != nil {
			return err
		}
		out(fmt.Sprintf("the database file is replaced: %d tables", sum.Tables))
		return nil
	}
	lines, err := s.agentRun(ctx, db, restoreContainer(runID), binds, "volume-restore", outMount+"/dump", dataMount)
	if err != nil {
		return fmt.Errorf("restore: %w", err)
	}
	sum, err := volumeSummary(lines, "volume-restore")
	if err != nil {
		return err
	}
	for _, note := range sum.Notes {
		out(note)
	}
	out("the volume now holds " + describeContent(sum))
	return nil
}

// settleFiles makes the files whole after a swap that did not end well: the previous ones, or the restored ones when the
// swap had completed. It removes the container of the swap first, should it still run.
func (s *Service) settleFiles(ctx context.Context, db resolved, runID string) error {
	name := restoreContainer(runID)
	if err := s.eng.RemoveThrowaway(ctx, name); err != nil && !docker.IsNotFound(err) {
		return err
	}
	if err := s.ensureImage(ctx, agentImage, nil); err != nil {
		return err
	}
	args := []string{"volume-restore", "--recover", dataMount}
	if db.Engine == engineSQLite {
		args = []string{"sqlite-restore", "--recover", liveFile(db)}
	}
	_, err := s.agentRun(ctx, db, name, []string{db.mount + ":" + dataMount}, args...)
	return err
}

// resume starts again what a restore stopped, whatever stopped it, and forgets its record. A container that cannot be
// started keeps the record: the next start of the agent tries again.
func (s *Service) resume(record interrupted, out func(string)) error {
	ctx, cancel := context.WithTimeout(context.Background(), startTimeout)
	defer cancel()
	var failed []error
	for _, c := range record.Containers {
		out("starting " + c.Name)
		switch err := s.eng.Start(ctx, c.Name); {
		case docker.IsNotFound(err):
			out(c.Name + " no longer exists: not started")
		case err != nil:
			failed = append(failed, fmt.Errorf("start %s: %w", c.Name, err))
		}
	}
	if len(failed) > 0 {
		return errors.Join(failed...)
	}
	return os.Remove(s.recordFile(record.Run))
}

func (s *Service) recordFile(run string) string {
	return filepath.Join(s.dir, restoresDir, run+".json")
}

// writeRecord writes the record of a restore so that it is there whole, or not at all, after a crash.
func (s *Service) writeRecord(record interrupted) error {
	b, err := json.Marshal(record)
	if err != nil {
		return err
	}
	file := s.recordFile(record.Run)
	if err := os.MkdirAll(filepath.Dir(file), 0o700); err != nil {
		return err
	}
	f, err := os.OpenFile(file+".tmp", os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	_, err = f.Write(b)
	if err == nil {
		err = f.Sync()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return err
	}
	return os.Rename(file+".tmp", file)
}

// RecoverRestores settles what a stop of the agent left of restores over a volume or a sqlite file: the files are made
// whole and the containers that were stopped are started again, in the background. It runs once at start, after Reload and
// before deployments resume: the services are held when it returns.
func (s *Service) RecoverRestores() error {
	entries, err := os.ReadDir(filepath.Join(s.dir, restoresDir))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	for _, e := range entries {
		file := filepath.Join(s.dir, restoresDir, e.Name())
		if !strings.HasSuffix(file, ".json") { // a record that was being written: nothing had been stopped
			if err := os.Remove(file); err != nil {
				return err
			}
			continue
		}
		b, err := os.ReadFile(file)
		if err != nil {
			return err
		}
		var record interrupted
		if err := json.Unmarshal(b, &record); err != nil {
			s.log.Error("the record of an interrupted restore cannot be read: start the containers it stopped by hand, then remove it", "file", file, "err", err)
			continue
		}
		db := resolved{Ref: record.Database, Name: record.Database.Service, Engine: record.Engine, mount: record.Mount, file: record.File}
		refs := s.mounters(db)
		for _, c := range record.Containers {
			if !slices.Contains(refs, c.Service) {
				refs = append(refs, c.Service)
			}
		}
		release, err := s.services.HoldServices(refs)
		if err != nil {
			s.log.Warn("could not hold the services of an interrupted restore", "database", db.Ref, "err", err)
			release = func() {}
		}
		s.mu.Lock()
		s.restoring[db.Ref] = true
		s.wg.Add(1)
		s.mu.Unlock()
		go s.recoverRestore(db, record, release)
	}
	return nil
}

func (s *Service) recoverRestore(db resolved, record interrupted, release func()) {
	defer s.wg.Done()
	defer s.endRestore(db.Ref)
	defer release()
	ctx, cancel := context.WithTimeout(s.ctx, restoreTimeout)
	defer cancel()

	// The container that was swapping the files runs without the agent: it is let finish.
	if _, err := s.eng.Wait(ctx, restoreContainer(record.Run)); err != nil && !docker.IsNotFound(err) {
		s.log.Warn("could not wait for the container of an interrupted restore", "database", db.Ref, "err", err)
	}
	var err error
	for attempt := range sweepAttempts {
		if attempt > 0 {
			select {
			case <-ctx.Done():
			case <-time.After(s.sweepWait):
			}
		}
		if ctx.Err() != nil {
			return // the agent is stopping: at the next start
		}
		if err = s.settleFiles(ctx, db, record.Run); err == nil {
			break
		}
	}
	if err == nil {
		err = s.resume(record, func(string) {})
	}
	if err != nil {
		s.log.Error("could not settle an interrupted restore: it is tried again at the next start", "database", db.Ref, "run", record.Run, "err", err)
		return
	}
	s.log.Info("settled an interrupted restore and started what it had stopped", "database", db.Ref, "run", record.Run, "containers", len(record.Containers))
}
