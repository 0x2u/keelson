package deploy

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/notify"
	"github.com/0x2u/keelson/agent/internal/secrets"
	"github.com/0x2u/keelson/agent/internal/store"
)

// observeDoc is webProject with a secret the service declares.
var observeDoc = strings.Replace(strings.Replace(webProject, "project: shop\n", "project: shop\nsecrets: [KEY]\n", 1),
	"    image: ghcr.io/x/web\n", "    image: ghcr.io/x/web\n    secrets: [KEY]\n", 1)

func (r *rig) status(ref model.Ref) ServiceStatus {
	r.t.Helper()
	st, err := r.e.StatusOf(context.Background(), ref)
	if err != nil {
		r.t.Fatal(err)
	}
	return st
}

func (r *rig) wantState(ref model.Ref, state string) ServiceStatus {
	r.t.Helper()
	st := r.status(ref)
	if st.State != state {
		r.t.Fatalf("%s is %s (%s), want %s", ref, st.State, st.Reason, state)
	}
	return st
}

func TestAServiceThatWasNeverDeployedIsUnknown(t *testing.T) {
	r := newRig(t, webProject)
	st := r.wantState(webRef, StateUnknown)
	if st.Reason != "never deployed" || st.LastDeployment != nil {
		t.Errorf("status: %+v", st)
	}
}

// A file, a volume or somebody else's server is never deployed: it must not wait for a deployment for ever.
func TestADatabaseTheAgentDoesNotCreateNeedsNoDeployment(t *testing.T) {
	r := newRig(t, `schema: 2
project: legacy
services:
  outside: {kind: database, engine: postgres, host: 127.0.0.1, database: app, user: app}
  file: {kind: database, engine: sqlite, path: /srv/app.db}
  uploads: {kind: database, engine: volume, volume: data}
  ours: {kind: database, engine: postgres, managed: true}
resources: {volumes: {data: {}}}
`)
	for _, name := range []string{"outside", "file", "uploads"} {
		r.wantState(model.Of("legacy", name, model.EnvProduction), StateLive)
	}
	r.wantState(model.Of("legacy", "ours", model.EnvProduction), StateUnknown)
}

func TestAServingServiceIsLiveAndTheStatesFollowWhatReallyServes(t *testing.T) {
	r := newRig(t, webProject)
	name := r.serve(webRef, webV1)
	r.succeeded(webRef, webV1)
	st := r.wantState(webRef, StateLive)
	if st.Version != webV1 || st.Reason != "" || st.Stale || st.LastDeployment == nil || st.LastDeployment.Status != store.StatusSucceeded {
		t.Errorf("live status: %+v", st)
	}

	r.dk.modify(name, func(c *fakeContainer) { c.health = "unhealthy" })
	r.wantState(webRef, StateDegraded)

	r.dk.modify(name, func(c *fakeContainer) { c.health, c.running, c.exitCode = "", false, 137 })
	if st := r.wantState(webRef, StateDown); !strings.Contains(st.Reason, "137") {
		t.Errorf("reason %q", st.Reason)
	}

	if err := r.dk.Remove(context.Background(), name); err != nil {
		t.Fatal(err)
	}
	if st := r.wantState(webRef, StateDown); !strings.Contains(st.Reason, "gone") {
		t.Errorf("reason %q", st.Reason)
	}
}

func TestAServiceTheFileStopsIsStoppedWhateverItsContainerDoes(t *testing.T) {
	r := newRig(t, strings.Replace(webProject, "    image: ghcr.io/x/web\n", "    image: ghcr.io/x/web\n    enabled: false\n", 1))
	name := r.serve(webRef, webV1)
	r.dk.modify(name, func(c *fakeContainer) { c.running = false })
	st := r.wantState(webRef, StateStopped)
	if !strings.Contains(st.Reason, "enabled: false") {
		t.Errorf("reason %q", st.Reason)
	}
}

func TestADeploymentThatCouldNotStartMakesTheServiceBlocked(t *testing.T) {
	r := newRig(t, webProject)
	r.serve(webRef, webV1)
	ctx := context.Background()
	id := store.NewID()
	if err := r.st.CreateDeployment(ctx, store.Deployment{ID: id, Ref: webRef, Kind: "container", Version: webV2, Trigger: "api", CreatedAt: time.Now()}); err != nil {
		t.Fatal(err)
	}
	if err := r.st.Finish(ctx, id, store.StatusBlocked, "connection telegram/ops is not defined", "", time.Now()); err != nil {
		t.Fatal(err)
	}
	st := r.wantState(webRef, StateBlocked)
	if st.Reason != "connection telegram/ops is not defined" {
		t.Errorf("reason %q", st.Reason)
	}
}

func TestAServiceIsStaleWhenItsSecretsChangedAfterItsDeployment(t *testing.T) {
	r := newRig(t, observeDoc)
	sec := r.e.o.Secrets
	if err := sec.Set(secrets.ProjectScope("shop"), []string{"KEY"}, map[string]string{"KEY": "one"}); err != nil {
		t.Fatal(err)
	}
	wantStatus(t, r.deploy(webRef, Request{Tag: "v1"}), store.StatusSucceeded)
	r.wantState(webRef, StateLive)

	time.Sleep(2 * time.Millisecond) // the secret's change is told by its time
	if err := sec.Set(secrets.ProjectScope("shop"), []string{"KEY"}, map[string]string{"KEY": "two"}); err != nil {
		t.Fatal(err)
	}
	if st := r.wantState(webRef, StateStale); !st.Stale || !strings.Contains(st.Reason, "secrets") {
		t.Errorf("status: %+v", st)
	}

	wantStatus(t, r.deploy(webRef, Request{Tag: "v2"}), store.StatusSucceeded)
	r.wantState(webRef, StateLive)
}

func TestAServiceThatIsDownIsDownEvenWhenStale(t *testing.T) {
	r := newRig(t, observeDoc)
	if err := r.e.o.Secrets.Set(secrets.ProjectScope("shop"), []string{"KEY"}, map[string]string{"KEY": "one"}); err != nil {
		t.Fatal(err)
	}
	wantStatus(t, r.deploy(webRef, Request{Tag: "v1"}), store.StatusSucceeded)
	time.Sleep(2 * time.Millisecond)
	if err := r.e.o.Secrets.Set(secrets.ProjectScope("shop"), []string{"KEY"}, map[string]string{"KEY": "two"}); err != nil {
		t.Fatal(err)
	}
	r.dk.modify(r.state(webRef).Container, func(c *fakeContainer) { c.running = false })
	if st := r.wantState(webRef, StateDown); !st.Stale {
		t.Error("the staleness is still said")
	}
}

func TestStatusListsEveryServiceOfTheServer(t *testing.T) {
	r := newRig(t, webProject)
	r.serve(webRef, webV1)
	list, err := r.e.Status(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 2 || list[0].Ref != webRef || list[1].Ref != stagingRef {
		t.Fatalf("list: %+v", list)
	}
	if list[0].State != StateLive || list[1].State != StateUnknown {
		t.Errorf("states %s and %s", list[0].State, list[1].State)
	}
	if _, err := r.e.StatusOf(context.Background(), model.Of("shop", "nope", "production")); !isUnknown(err) {
		t.Errorf("an unknown service: %v", err)
	}
}

func TestObserveTellsTheWatcherWhatServesAndWhatIsMeantToBeDown(t *testing.T) {
	r := newRig(t, webProject)
	name := r.serve(webRef, webV1)
	r.dk.modify(name, func(c *fakeContainer) { c.health, c.exitCode = "unhealthy", 3 })
	var _ notify.Source = r.e

	observed := func() map[model.Ref]notify.ServiceState {
		list, err := r.e.Observe(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		out := map[model.Ref]notify.ServiceState{}
		for _, s := range list {
			out[s.Ref] = s
		}
		return out
	}
	got := observed()
	web := got[webRef]
	if !web.Present || !web.Running || web.Health != "unhealthy" || web.Busy || web.Stopped {
		t.Errorf("web: %+v", web)
	}
	if staging := got[stagingRef]; staging.Present || staging.Stopped {
		t.Errorf("staging was never deployed: %+v", staging)
	}

	release, ok := r.e.hold(webRef, "test")
	if !ok {
		t.Fatal("held already")
	}
	busy := observed()[webRef].Busy
	release()
	if !busy {
		t.Error("a service under an operation is busy")
	}

	r.e.cfg.Store(loadConfig(t, strings.Replace(webProject, "    image: ghcr.io/x/web\n", "    image: ghcr.io/x/web\n    enabled: false\n", 1)))
	if s := observed()[webRef]; !s.Stopped {
		t.Errorf("a service the file stops is not told as stopped: %+v", s)
	}
}

func TestObserveLeavesOutWhatIsNotAContainer(t *testing.T) {
	doc := webProject + "  site:\n    kind: static\n    from: [\"dist/**\"]\n"
	cfg := loadConfig(t, doc)
	r := newRig(t, webProject)
	r.e.cfg.Store(cfg)
	list, err := r.e.Observe(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	for _, s := range list {
		if s.Ref.Service == "site" {
			t.Errorf("a static service was observed: %+v", s)
		}
	}
}

func TestAServiceIsNotDownWhileItsFirstDeploymentRuns(t *testing.T) {
	r := newRig(t, webProject)
	ctx := context.Background()
	id := store.NewID()
	if err := r.st.CreateDeployment(ctx, store.Deployment{ID: id, Ref: webRef, Kind: "container", Version: webV1, Trigger: "api", CreatedAt: time.Now()}); err != nil {
		t.Fatal(err)
	}
	if st := r.wantState(webRef, StateUnknown); !strings.Contains(st.Reason, "under way") {
		t.Errorf("waiting: reason %q", st.Reason)
	}
	if err := r.st.StartDeployment(ctx, id, time.Now()); err != nil {
		t.Fatal(err)
	}
	r.wantState(webRef, StateUnknown)
	if err := r.st.Finish(ctx, id, store.StatusFailed, "the build failed", "", time.Now()); err != nil {
		t.Fatal(err)
	}
	if st := r.wantState(webRef, StateDown); !strings.Contains(st.Reason, "no deployment succeeded") {
		t.Errorf("failed: reason %q", st.Reason)
	}
}
