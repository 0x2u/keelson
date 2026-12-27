package platformdb

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"

	"github.com/0x2u/keelson/agent/internal/model"
)

const tag16 = "postgres:16-alpine"

// updateNow updates and waits for the end.
func updateNow(t *testing.T, m *Manager) *Update {
	t.Helper()
	if err := m.StartUpdate(t.Context()); err != nil {
		t.Fatal(err)
	}
	m.wg.Wait()
	st, err := m.Status(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if st.Update == nil || st.Update.EndedAt.IsZero() {
		t.Fatalf("the update has no end: %+v", st.Update)
	}
	return st.Update
}

// deployed brings the instance up with the database of the shop in it.
func deployed(t *testing.T, m *Manager) {
	t.Helper()
	if _, err := m.Ensure(t.Context(), shopDB); err != nil {
		t.Fatal(err)
	}
}

func TestAnUpdateReplacesTheContainerOnTheSameData(t *testing.T) {
	h := newHost(t)
	dir := t.TempDir()
	m := upgradeManager(t, h, dir, nil)
	deployed(t, m)
	h.registry = map[string]string{tag16: "16.16"}

	// The file asks for another memory and another port since: the first applies, and nobody would follow the second.
	memory, port := model.Size(1<<30), 6000
	// The second database was never deployed: there is nothing to back up.
	spec := &model.Database{Engine: "postgres", Managed: true}
	m.Reload([]model.Instance{databaseInstance(shopDB, spec), databaseInstance(model.Of("shop", "later", "production"), spec)},
		&model.Server{Platform: &model.Platform{Postgres: &model.PostgresPlatform{Memory: &memory, Port: &port}}})
	var saved []model.Ref
	m.backup = func(_ context.Context, ref model.Ref) error {
		if h.served() != before {
			t.Error("the backup runs while the databases are away")
		}
		saved = append(saved, ref)
		return nil
	}

	u := updateNow(t, m)
	if u.Phase != UpdateDone || u.From != "16.4" || u.To != "16.16" {
		t.Errorf("update: %+v", u)
	}
	if !slices.Equal(saved, []model.Ref{shopDB}) {
		t.Errorf("backed up %v", saved)
	}
	containers, volumes := h.names()
	if h.served() != before || !slices.Equal(containers, []string{Container}) || !slices.Equal(volumes, []string{Volume}) {
		t.Errorf("runs %q with %v and %v", h.served(), containers, volumes)
	}
	st, err := m.Status(t.Context())
	if err != nil || st.MemoryBytes != 1<<30 || st.Port != 5442 || st.ServerVersion != "16.16" {
		t.Errorf("status %+v, %v", st, err)
	}

	// With nothing newer, nothing stops and nothing is backed up.
	h.log, saved = nil, nil
	if u := updateNow(t, m); u.Phase != UpdateDone || u.From != "16.16" || u.To != "16.16" || u.AwaySeconds != 0 {
		t.Errorf("a second update: %+v", u)
	}
	if len(h.log)+len(saved) != 0 {
		t.Errorf("a second update did %v and backed up %v", h.log, saved)
	}
	// An agent that starts later still knows how it went.
	if u := upgradeManager(t, h, dir, nil).recorded().Update; u == nil || u.To != "16.16" {
		t.Errorf("recorded %+v", u)
	}
}

func TestAnImageThatDoesNotStartGivesWayToTheOldContainer(t *testing.T) {
	h := newHost(t)
	m := upgradeManager(t, h, t.TempDir(), nil)
	m.Reconcile(t.Context())
	h.registry, h.sick = map[string]string{tag16: "16.16"}, map[string]bool{"16.16": true}

	u := updateNow(t, m)
	if u.Phase != UpdateFailed || !strings.Contains(u.Error, "exited") {
		t.Errorf("update: %+v", u)
	}
	containers, _ := h.names()
	if h.served() != before || h.containers[Container].version != "16.4" || !slices.Equal(containers, []string{Container}) {
		t.Errorf("runs %q with %v", h.served(), containers)
	}
	// It is not taken again by the reconciler.
	m.Reconcile(t.Context())
	if h.containers[Container].version != "16.4" {
		t.Error("the reconciler replaced the old container")
	}
}

func TestAnUpdateWhoseBackupFailsInterruptsNothing(t *testing.T) {
	h := newHost(t)
	m := upgradeManager(t, h, t.TempDir(), nil)
	deployed(t, m)
	h.registry, h.log = map[string]string{tag16: "16.16"}, nil
	m.backup = func(context.Context, model.Ref) error { return errors.New("the bucket is full") }

	if u := updateNow(t, m); u.Phase != UpdateFailed || !strings.Contains(u.Error, "the bucket is full") {
		t.Errorf("update: %+v", u)
	}
	if len(h.log) != 0 || h.served() != before {
		t.Errorf("did %v, runs %q", h.log, h.served())
	}
}

// A deployment that starts while the image is fetched and the databases are saved goes on, and the swap waits for it.
func TestAnUpdateHoldsNoDeploymentUp(t *testing.T) {
	h := newHost(t)
	m := upgradeManager(t, h, t.TempDir(), nil)
	deployed(t, m)
	h.registry = map[string]string{tag16: "16.16"}
	saving, saved := make(chan struct{}), make(chan struct{})
	m.backup = func(context.Context, model.Ref) error { close(saving); <-saved; return nil }
	looks := 0
	m.deploying = func(context.Context) bool { looks++; return looks < 3 }

	if err := m.StartUpdate(t.Context()); err != nil {
		t.Fatal(err)
	}
	<-saving
	if _, err := m.Ensure(t.Context(), shopDB); err != nil {
		t.Errorf("a deployment that needs its database: %v", err)
	}
	if err := m.StartUpdate(t.Context()); !errors.Is(err, ErrBusy) {
		t.Errorf("a second update: %v", err)
	}
	close(saved)
	m.wg.Wait()
	if u := m.recorded().Update; u.Phase != UpdateDone || looks < 3 {
		t.Errorf("update %+v after %d looks", u, looks)
	}
}

func TestAnAgentThatStartsAfterACutUpdateGoesForward(t *testing.T) {
	for name, cut := range map[string]struct {
		do   func(h *host)
		want UpdatePhase
	}{
		"before the old container was set aside": {func(h *host) { h.containers[Container].running = false }, UpdateFailed},
		"with no container under the name": {func(h *host) {
			h.containers[Container].running = false
			_ = h.Rename(t.Context(), Container, Container+asideSuffix)
		}, UpdateDone},
		"with both containers": {func(h *host) {
			old := h.containers[Container]
			old.running = false
			_ = h.Rename(t.Context(), Container, Container+asideSuffix)
			h.containers[Container] = &box{spec: old.spec, running: true, version: "16.16"}
		}, UpdateDone},
	} {
		t.Run(name, func(t *testing.T) {
			h, dir := newHost(t), t.TempDir()
			m := upgradeManager(t, h, dir, nil)
			m.Reconcile(t.Context())
			h.images[tag16] = "16.16"
			if err := m.saveRecord(func(r *record) { r.Update = &Update{From: "16.4", Phase: UpdateRestarting, StartedAt: m.now()} }); err != nil {
				t.Fatal(err)
			}
			cut.do(h)

			m = upgradeManager(t, h, dir, nil)
			m.Reconcile(t.Context())
			containers, _ := h.names()
			if u := m.recorded().Update; u.Phase != cut.want || u.EndedAt.IsZero() {
				t.Errorf("update %+v", u)
			}
			if h.served() != before || !slices.Equal(containers, []string{Container}) {
				t.Errorf("runs %q with %v", h.served(), containers)
			}
		})
	}
}
