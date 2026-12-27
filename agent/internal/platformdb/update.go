package platformdb

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
)

// An update puts the instance on the image its tag names now: the next minor version, or a new build of the same one. The
// data are of the same major version and stay where they are, so only the container is replaced:
//
//  1. the image is pulled and the databases are backed up, while they serve;
//  2. once nothing runs that needs them, the container is stopped and set aside, and a new one starts on the same volume;
//  3. the old container goes once the new one answers. If it does not, the old one takes its place again.
//
// Only step 2 takes the turn of an operation: a deployment that starts during step 1 is not held up. A crash during step 2
// goes forward, since ensureInstance removes the container that was set aside before it makes one of the new image.

// UpdatePhase is where an update is.
type UpdatePhase string

const (
	UpdateDownloading UpdatePhase = "downloading"
	UpdateSaving      UpdatePhase = "saving"
	UpdateWaiting     UpdatePhase = "waiting"
	UpdateRestarting  UpdatePhase = "restarting"
	UpdateDone        UpdatePhase = "done"
	UpdateFailed      UpdatePhase = "failed"
)

const updateTimeout = 4 * time.Hour

// Update is how an update of the instance goes, or how the last one went.
type Update struct {
	// From and To are the versions the server gave of itself, empty while one is not known. They are the same when there was
	// nothing newer, or only a new build.
	From  string      `json:"from,omitempty"`
	To    string      `json:"to,omitempty"`
	Phase UpdatePhase `json:"phase"`
	// Error is why it failed. The instance then runs as before.
	Error     string    `json:"error,omitempty"`
	StartedAt time.Time `json:"started_at"`
	// EndedAt is zero while it runs.
	EndedAt time.Time `json:"ended_at,omitzero"`
	// AwaySeconds is how long the databases did not answer; zero when nothing was newer.
	AwaySeconds int `json:"away_seconds,omitempty"`
}

// StartUpdate starts an update, and returns once it runs: Status says how it goes.
func (m *Manager) StartUpdate(caller context.Context) error {
	// Nothing starts beside another operation; the turn is given back at once (see above).
	end, err := m.begin()
	if err != nil {
		return err
	}
	defer end()
	ctx, cancel := context.WithTimeout(caller, sqlTimeout)
	defer cancel()
	if m.recErr != nil {
		return m.recErr
	}
	d, err := m.inspect(ctx)
	if err != nil {
		return err
	}
	if d == nil || !d.State.Running {
		return &ConflictError{Msg: "the " + m.title() + " does not run: it can be updated once it does"}
	}
	password, err := readSecret(m.superFile())
	if err != nil {
		return fmt.Errorf("read the superuser password: %w", err)
	}
	from, _, err := m.kind.serverInfo(m, ctx, d.Image, password)
	if err != nil {
		return m.fail("read the version of the "+m.title(), err, password)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.updating != nil {
		return ErrBusy
	}
	m.updating = &Update{From: from, Phase: UpdateDownloading, StartedAt: m.now().UTC()}
	m.wg.Add(1)
	m.log.Info("updating the "+m.title(), "from", from, "image", d.Image)
	go func() {
		defer m.wg.Done()
		m.update(d.Image, password)
	}()
	return nil
}

func (m *Manager) update(image, password string) {
	ctx, cancel := context.WithTimeout(m.ctx, updateTimeout)
	defer cancel()
	end, err := m.prepareUpdate(ctx, image)
	if end != nil {
		err = m.swap(ctx, image, password)
	} else if end, _ = m.beginWhenFree(m.ctx); end == nil {
		// The agent stops, and nothing was changed.
		m.changeUpdate(nil)
		return
	}
	defer end()
	m.forgetProbe()
	u := *m.currentUpdate()
	u.EndedAt = m.now().UTC()
	if u.Phase = UpdateDone; err != nil {
		u.Phase, u.Error = UpdateFailed, m.scrub(err.Error(), password)
		if m.ctx.Err() != nil {
			u.Error = interrupted
		}
		m.log.Warn("the "+m.title()+" was not updated and runs as before", "err", u.Error)
	} else {
		m.log.Info("the update of the "+m.title()+" ended", "from", u.From, "to", u.To, "away_seconds", u.AwaySeconds)
	}
	if err := m.saveRecord(func(r *record) { r.Update = &u }); err != nil {
		m.log.Error("could not record how the update of the "+m.title()+" ended", "err", err)
	}
	m.changeUpdate(nil)
}

// currentUpdate is the update that runs, or the last one; the caller does not change it.
func (m *Manager) currentUpdate() *Update {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.updating != nil {
		return m.updating
	}
	return m.rec.Update
}

// changeUpdate changes a copy of the update that runs, since Status hands the pointer out; nil ends it.
func (m *Manager) changeUpdate(change func(*Update)) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if change == nil {
		m.updating = nil
		return
	}
	u := *m.updating
	change(&u)
	m.updating = &u
}

func (m *Manager) setUpdatePhase(p UpdatePhase) {
	m.log.Info("update of the "+m.title(), "phase", string(p))
	m.changeUpdate(func(u *Update) { u.Phase = p })
}

// prepareUpdate does what interrupts nothing, and returns with the turn of an operation once nothing uses the databases. It
// returns no turn when it fails, or when the instance runs the latest image already.
func (m *Manager) prepareUpdate(ctx context.Context, image string) (func(), error) {
	if err := m.pull(ctx, image); err != nil {
		return nil, err
	}
	latest, err := m.eng.ImageID(ctx, image)
	if err != nil {
		return nil, err
	}
	d, err := m.inspect(ctx)
	if err != nil {
		return nil, err
	}
	if d != nil && d.ImageID == latest {
		m.changeUpdate(func(u *Update) { u.To = u.From })
		return nil, nil
	}
	m.setUpdatePhase(UpdateSaving)
	for _, ref := range m.current().managed {
		if !m.Holds(ref) {
			continue // declared, and not deployed yet: there is no database
		}
		if err := m.backup(ctx, ref); err != nil {
			return nil, fmt.Errorf("the backup of %s failed, nothing was interrupted: %w", ref, err)
		}
	}
	m.setUpdatePhase(UpdateWaiting)
	for {
		if err := m.waitQuiet(ctx); err != nil {
			return nil, err
		}
		end, err := m.beginWhenFree(ctx)
		if err != nil {
			return nil, err
		}
		if m.occupied(ctx) == "" {
			return end, nil
		}
		end()
	}
}

// swap replaces the container of the instance by one of the image its tag names now. When it fails, the old one runs again.
func (m *Manager) swap(ctx context.Context, image, password string) (err error) {
	d, err := m.inspect(ctx)
	if err != nil {
		return err
	}
	if d == nil || !d.State.Running || d.Image != image {
		return &ConflictError{Msg: "the " + m.title() + " was changed meanwhile: update it again"}
	}
	set, err := m.settingsOf(ctx, d)
	if err != nil {
		return err
	}
	// The memory of the server file applies to the new container. The port stays: services on the host network were given it.
	if port := m.instanceOf(d).hostPort; port != 0 {
		set.Port = port
	}
	name, aside := m.kind.Container, m.kind.aside()
	if err := m.eng.RemoveThrowaway(ctx, aside); err != nil && !docker.IsNotFound(err) {
		return m.wrapInstance("remove %s: %v", aside, err)
	}
	m.setUpdatePhase(UpdateRestarting)
	if err := m.saveRecord(func(r *record) { r.Update = m.currentUpdate() }); err != nil {
		return err
	}
	away := m.now()
	renamed := false
	defer func() {
		if err == nil {
			return
		}
		undo, cancel := context.WithTimeout(context.WithoutCancel(ctx), undoTimeout)
		defer cancel()
		if renamed {
			err = m.whyStopped(undo, name, err)
			if rmErr := m.eng.RemoveThrowaway(undo, name); rmErr != nil && !docker.IsNotFound(rmErr) {
				err = errors.Join(err, m.wrapInstance("remove %s: %v", name, rmErr))
				return
			}
			if backErr := m.eng.Rename(undo, aside, name); backErr != nil {
				err = errors.Join(err, m.wrapInstance("rename %s: %v", aside, backErr))
			}
		}
		if _, startErr := m.ensureInstance(undo); startErr != nil {
			err = errors.Join(err, fmt.Errorf("the instance did not start again: %w", startErr))
		}
	}()

	if err := m.eng.Stop(ctx, name, stopSeconds); err != nil {
		return m.wrapInstance("stop %s: %v", name, err)
	}
	if err := m.eng.Rename(ctx, name, aside); err != nil {
		return m.wrapInstance("rename %s: %v", name, err)
	}
	renamed = true
	if d, err = m.createInstance(ctx, set); err != nil {
		return err
	}
	m.attachAll(ctx, d.Networks)
	if err := m.waitHealthy(ctx, name); err != nil {
		return err
	}
	took := seconds(m.now().Sub(away))
	to, _, err := m.kind.serverInfo(m, ctx, image, password)
	if err != nil {
		return m.fail("the new version does not answer", err, password)
	}
	m.changeUpdate(func(u *Update) { u.To, u.AwaySeconds = to, took })
	if err := m.eng.RemoveThrowaway(ctx, aside); err != nil {
		// It is stopped, and goes before the next container is made.
		m.log.Warn("could not remove the container from before the update", "container", aside, "err", err)
	}
	return nil
}

// whyStopped adds to the failure of a server what it printed last: its container, and its log, are about to go.
func (m *Manager) whyStopped(ctx context.Context, name string, err error) error {
	var lines []string
	if logErr := m.eng.Logs(ctx, name, docker.LogOptions{Tail: "20"}, func(l docker.LogLine) error { lines = append(lines, l.Line); return nil }); logErr != nil || len(lines) == 0 {
		return err
	}
	return m.wrapInstance("the new version does not run: %s", failureLine(lines))
}

// settleUpdate ends the record of an update the agent stopped in the middle of: d is the instance that answers now.
func (m *Manager) settleUpdate(ctx context.Context, d *docker.Detail) error {
	u := m.recorded().Update
	if u == nil || !u.EndedAt.IsZero() || m.currentUpdate() != u {
		return nil
	}
	latest, err := m.eng.ImageID(ctx, d.Image)
	if err != nil {
		return err
	}
	// The container it was replacing is of no use any more.
	if err := m.discard(ctx); err != nil {
		return err
	}
	done := *u
	done.EndedAt = m.now().UTC()
	if done.Phase = UpdateDone; d.ImageID != latest {
		done.Phase, done.Error = UpdateFailed, interrupted
	} else if password, err := readSecret(m.superFile()); err == nil {
		done.To, _, _ = m.kind.serverInfo(m, ctx, d.Image, password)
	}
	return m.saveRecord(func(r *record) { r.Update = &done })
}

// Images are the names of the images the instance follows: none while no project declares a managed database.
func (m *Manager) Images() []string {
	if st := m.current(); len(st.managed)+len(st.previews) == 0 {
		return nil
	}
	set := m.settings()
	set.Version = m.Major()
	return []string{m.kind.imageOf(set)}
}

// pull fetches what a tag names now, with the credentials the server's registry connections give its registry (the same rule
// as a service's image: Docker Hub is "docker.io").
func (m *Manager) pull(ctx context.Context, image string) error {
	repo, tag, _ := strings.Cut(image, ":")
	auth, err := m.registryAuth(repo)
	if err != nil {
		return m.wrapInstance("%v", err)
	}
	m.log.Info("pulling the image of the "+m.title(), "image", image)
	if err := m.eng.Pull(ctx, repo, tag, auth, nil); err != nil {
		return m.wrapInstance("pull %s: %v", image, err)
	}
	return nil
}

func noBackup(context.Context, model.Ref) error { return nil }
