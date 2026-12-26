package databases

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"filippo.io/age"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

const (
	// drillFile remembers the last drill, under the data directory.
	drillFile = "recovery-drill.json"
	// drillPatience is how long a drill waits for a database that is being backed up or restored, looking every drillLook.
	drillPatience = 15 * time.Minute
)

// drillLook is the wait between two looks at a busy database; tests shorten it.
var drillLook = 5 * time.Second

// ErrDrillBusy is a second recovery drill while one runs.
var ErrDrillBusy = errors.New("a recovery drill is running: wait for it to end")

// SetImageCheck sets how a drill asks a registry whether it still has an image. It is set before anything runs.
func (s *Service) SetImageCheck(check func(ctx context.Context, image string) error) {
	s.imageCheck = check
}

// StartRecoveryDrill tries, in the background, to bring back what this machine holds as if it was gone: only the copies
// that are not on it count. The backup of the server is opened and its configuration checked, every database and volume
// that matters is restored into a throwaway place, and the registry is asked for the images that run. Nothing in place is
// touched. RecoveryDrill says how it goes.
func (s *Service) StartRecoveryDrill(identity string) (apitypes.RecoveryDrill, error) {
	id, err := parseIdentity(identity)
	if err != nil {
		return apitypes.RecoveryDrill{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	switch {
	case s.closed:
		return apitypes.RecoveryDrill{}, ErrShuttingDown
	case s.drill != nil:
		return apitypes.RecoveryDrill{}, ErrDrillBusy
	}
	now := s.now().UTC()
	s.drill = &apitypes.RecoveryDrill{Running: true, StartedAt: &now, Lines: []apitypes.RecoveryLine{}}
	s.wg.Add(1)
	go s.runDrill(id, identity)
	return *s.drill, nil
}

// RecoveryDrill is the drill that runs, else the last one. One that a stop of the agent cut short left no trace.
func (s *Service) RecoveryDrill() apitypes.RecoveryDrill {
	s.mu.Lock()
	defer s.mu.Unlock()
	if d := cmp.Or(s.drill, s.lastDrill); d != nil {
		out := *d
		out.Lines = slices.Clone(out.Lines)
		return out
	}
	out := apitypes.RecoveryDrill{}
	if b, err := os.ReadFile(s.drillPath()); err == nil {
		if err := json.Unmarshal(b, &out); err != nil {
			s.log.Warn("the last recovery drill cannot be read", "err", err)
			out = apitypes.RecoveryDrill{}
		}
	}
	if out.Lines == nil {
		out.Lines = []apitypes.RecoveryLine{}
	}
	return out
}

func (s *Service) drillPath() string { return filepath.Join(s.dir, drillFile) }

func (s *Service) runDrill(id age.Identity, identity string) {
	defer s.wg.Done()
	add := func(l apitypes.RecoveryLine) {
		s.mu.Lock()
		s.drill.Lines = append(s.drill.Lines, l)
		s.mu.Unlock()
	}
	add(s.drillServer(s.ctx, identity))
	insts := s.keptInstances()
	for _, in := range insts {
		if _, ok := in.Service.Spec.(*model.Database); ok && s.ctx.Err() == nil {
			add(s.drillData(s.ctx, in.Ref, id))
		}
	}
	for _, l := range unsavedVolumes(insts) {
		add(l)
	}
	for _, l := range s.drillImages(s.ctx, insts) {
		add(l)
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	done, now := *s.drill, s.now().UTC()
	s.drill = nil
	if s.ctx.Err() != nil {
		return // a stop of the agent says nothing of the copies
	}
	done.Running, done.EndedAt = false, &now
	done.Ready = !slices.ContainsFunc(done.Lines, func(l apitypes.RecoveryLine) bool { return l.State == apitypes.RecoveryLost })
	s.lastDrill = &done
	b, err := json.Marshal(done)
	if err == nil {
		err = os.MkdirAll(s.dir, 0o700)
	}
	if err == nil {
		err = os.WriteFile(s.drillPath(), b, 0o600)
	}
	if err != nil {
		s.log.Error("could not remember the recovery drill", "err", err)
	}
	s.log.Info("recovery drill finished", "ready", done.Ready, "tried", len(done.Lines))
}

// keptInstances are the services whose loss counts: those of production, or of every environment of a project that has
// none of that name. Previews never do, nor what is turned off.
func (s *Service) keptInstances() []model.Instance {
	return slices.DeleteFunc(slices.Clone(s.current().all), func(in model.Instance) bool {
		if !in.Enabled() || in.BuildOnly || in.Env.Generated {
			return true
		}
		return in.Ref.Env != model.EnvProduction && slices.Contains(in.Project.EnvNames(), model.EnvProduction)
	})
}

// away keeps the destinations that are not on this machine.
func (s *Service) away(b *model.Backups) *model.Backups {
	out := *b
	out.Destinations = slices.DeleteFunc(slices.Clone(s.destinations(b)), func(d model.Destination) bool { return d.Connection == "" })
	return &out
}

// drillServer opens the newest backup of this server and checks that its files make a configuration the agent takes.
func (s *Service) drillServer(ctx context.Context, identity string) apitypes.RecoveryLine {
	line := apitypes.RecoveryLine{Kind: apitypes.RecoveryServer, State: apitypes.RecoveryLost}
	ctx, cancel := context.WithTimeout(ctx, serverBackupTimeout)
	defer cancel()
	srv, plan := s.serverPlan()
	plan.Destinations = s.away(&model.Backups{Destinations: plan.Destinations}).Destinations
	if len(plan.Destinations) == 0 {
		line.Detail = "The configuration, the projects and their secrets have no copy outside this machine."
		return line
	}
	dests, err := s.serverDests(plan)
	if err != nil {
		line.Detail = err.Error()
		return line
	}
	var mine []apitypes.ServerBackup
	for _, d := range dests {
		var objects []Object
		if objects, err = d.dest.List(ctx, serverPrefix); err == nil {
			mine = append(mine, serverBackupsOf(objects)...)
		} else {
			line.Detail = d.name + " cannot be read: " + err.Error()
		}
	}
	mine = slices.DeleteFunc(mine, func(b apitypes.ServerBackup) bool { return b.Server != serverName(srv) })
	if len(mine) == 0 {
		if line.Detail == "" {
			line.Detail = "The configuration, the projects and their secrets were never backed up: turn on the backup of this server."
		}
		return line
	}
	newest := slices.MaxFunc(mine, func(a, b apitypes.ServerBackup) int { return a.CreatedAt.Compare(b.CreatedAt) })
	line.BackupAt, line.Detail = &newest.CreatedAt, ""
	started := s.now()
	a, err := s.openServerBackupFrom(ctx, dests, newest.Key, identity)
	line.Seconds = s.now().Sub(started).Seconds()
	if err != nil {
		line.Detail = err.Error()
		return line
	}
	issues, err := s.serverFiles.CheckImport(a.conf)
	switch {
	case err != nil:
		line.Detail = err.Error()
		return line
	case issues.Errors() > 0:
		line.Detail = "The agent refuses the configuration it holds: " + issues.Error()
		return line
	}
	line.State = apitypes.RecoveryReady
	line.Detail = fmt.Sprintf("Projects: %d, secrets: %d.", len(a.conf.Projects), a.values)
	var absent []string
	for _, in := range s.keptInstances() {
		if _, ok := a.conf.Projects[in.Ref.Project]; !ok && !slices.Contains(absent, in.Ref.Project) {
			absent = append(absent, in.Ref.Project)
		}
	}
	if len(absent) > 0 {
		line.State = apitypes.RecoveryDoubt
		line.Detail += " Not in it yet: " + strings.Join(absent, ", ") + "."
	}
	return line
}

// drillData restores the newest scheduled backup of a database into a throwaway place and compares it with what is live:
// a restore test, from the copies that are away.
func (s *Service) drillData(ctx context.Context, ref model.Ref, id age.Identity) apitypes.RecoveryLine {
	line := apitypes.RecoveryLine{Kind: apitypes.RecoveryData, Service: &ref, State: apitypes.RecoveryLost}
	db, err := s.database(ref)
	switch {
	case err != nil:
		line.Detail = err.Error()
		return line
	case db.Backups == nil:
		line.Detail = "It has no backup."
		return line
	}
	db.Backups = s.away(db.Backups)
	if len(db.Backups.Destinations) == 0 {
		line.Detail = "Its backups stay on this machine."
		return line
	}
	if db, err = s.connect(db); err != nil {
		line.Detail = err.Error()
		return line
	}
	t, err := s.beginTest(ctx, db, "")
	for waited := time.Duration(0); isBusy(err) && waited < drillPatience && ctx.Err() == nil; waited += drillLook {
		select {
		case <-ctx.Done():
		case <-time.After(drillLook):
		}
		t, err = s.beginTest(ctx, db, "")
	}
	if err != nil {
		line.Detail = err.Error()
		return line
	}
	status, detail := s.runRestoreTest(db, t, id)
	line.BackupAt, line.Seconds, line.Detail = &t.BackupTime, s.now().Sub(t.StartedAt).Seconds(), detail
	if status == store.TestPassed {
		line.State, line.Detail = apitypes.RecoveryReady, "Restored and compared with what is live."
	}
	return line
}

func isBusy(err error) bool {
	return errors.Is(err, ErrBackupBusy) || errors.Is(err, ErrRestoreBusy) || errors.Is(err, ErrTestBusy)
}

// unsavedVolumes are the volumes services write in and no database service saves. Some only hold a cache.
func unsavedVolumes(insts []model.Instance) []apitypes.RecoveryLine {
	type volume struct{ project, name string }
	seen := map[volume]bool{}
	for _, in := range insts {
		if db, _ := in.Service.Spec.(*model.Database); db != nil && db.Volume != "" {
			seen[volume{in.Ref.Project, db.Volume}] = true // told of as a database
		}
	}
	var out []apitypes.RecoveryLine
	for _, in := range insts {
		ct, _ := in.Service.Spec.(*model.Container)
		if ct == nil || ct.Run == nil {
			continue
		}
		for _, v := range ct.Run.Volumes {
			src, _, _ := strings.Cut(v, ":")
			key := volume{in.Ref.Project, src}
			if !model.ValidName(src) || seen[key] {
				continue
			}
			seen[key] = true
			out = append(out, apitypes.RecoveryLine{Kind: apitypes.RecoveryData, Service: &in.Ref, State: apitypes.RecoveryDoubt,
				Detail: fmt.Sprintf("Nothing saves the volume %s: fine for a cache, lost otherwise.", src)})
		}
	}
	return out
}

// drillImages asks the registries for the versions that run. An image built here is built again from its repository.
func (s *Service) drillImages(ctx context.Context, insts []model.Instance) []apitypes.RecoveryLine {
	states, err := s.store.ServiceStates(ctx, "")
	if err != nil || s.imageCheck == nil {
		return nil
	}
	var out []apitypes.RecoveryLine
	for _, in := range insts {
		ct, _ := in.Service.Spec.(*model.Container)
		i := slices.IndexFunc(states, func(st store.ServiceState) bool { return st.Ref == in.Ref })
		if ct == nil || i < 0 || states[i].Version == "" || ctx.Err() != nil {
			continue
		}
		line := apitypes.RecoveryLine{Kind: apitypes.RecoveryImage, Service: &in.Ref, State: apitypes.RecoveryReady}
		switch err := error(nil); {
		case ct.Build != nil:
			line.Detail = "Built again from its repository."
		default:
			if err = s.imageCheck(ctx, states[i].Version); err == nil {
				line.Detail = "The registry has " + states[i].Version + "."
			} else {
				line.State, line.Detail = apitypes.RecoveryDoubt, fmt.Sprintf("Its version %s may be gone: %v.", states[i].Version, err)
			}
		}
		out = append(out, line)
	}
	return out
}
