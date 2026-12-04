package deploy

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

// legacyProject declares the service an adoption of the container "legacy" wrote: its fixed port makes the next version
// replace it in place. The service's own name (shop-legacy) is not the container's.
const legacyProject = `schema: 2
project: shop
services:
  legacy:
    kind: container
    image: ghcr.io/o/legacy
    run:
      publish: ["127.0.0.1:8080:80"]
      strategy: replace
      order: stop_first
      health: {none: true, stable_after: 0s, timeout: 5s, interval: 1ms}
`

var legacyRef = model.Of("shop", "legacy", model.EnvProduction)

const legacyV1 = "ghcr.io/o/legacy:1.2"

// inPlaceRig is a server that observes the container "legacy", which runs on 127.0.0.1:8080, and whose project file
// declares the service doc describes.
func inPlaceRig(t *testing.T, doc string) *rig {
	t.Helper()
	r := newRig(t, doc)
	srv, is := model.ParseServer([]byte("schema: 2\nserver: node-a\nobserved: [{container: legacy}]\n"), "server.yaml")
	if srv == nil {
		t.Fatalf("server: %v", is)
	}
	r.e.cfg.Store(&model.Config{Server: srv, Projects: r.cfg.Projects})
	r.dk.seed("legacy", legacyV1, nil, 0)
	r.dk.modify("legacy", func(c *fakeContainer) {
		c.ports = []docker.Port{{IP: "127.0.0.1", PrivatePort: 80, PublicPort: 8080, Type: "tcp"}}
	})
	return r
}

// adoptInPlace adopts the container "legacy" as the service legacyRef.
func (r *rig) adoptInPlace() {
	r.t.Helper()
	if err := r.e.AdoptInPlace(context.Background(), "legacy", legacyRef); err != nil {
		r.t.Fatal(err)
	}
}

func TestAdoptInPlaceManagesTheRunningContainerAsItIs(t *testing.T) {
	r := inPlaceRig(t, legacyProject)
	ctx := context.Background()
	id := r.dk.container("legacy").id
	r.adoptInPlace()

	for _, op := range []string{"stop", "start", "remove", "create", "rename"} {
		if r.dk.called(op) != 0 {
			t.Errorf("the container was touched: %v", r.dk.calls)
		}
	}
	if !r.isUp("legacy") {
		t.Error("the adopted container does not run any more")
	}
	st := r.state(legacyRef)
	if st.Container != "legacy" || st.Version != legacyV1 || st.Kind != "container" {
		t.Errorf("state %+v", st)
	}
	var det stateDetail
	if err := json.Unmarshal(st.Detail, &det); err != nil || !det.Adopted || det.ID != id {
		t.Errorf("detail %s: %v", st.Detail, err)
	}
	status, err := r.e.StatusOf(ctx, legacyRef)
	if err != nil || status.State != StateLive || status.Version != legacyV1 {
		t.Errorf("status %+v: %v", status, err)
	}
	if page, _ := r.st.ListDeployments(ctx, store.DeploymentFilter{Project: "shop"}, "", 10); len(page.Items) != 0 {
		t.Errorf("an adoption is not a deployment: %+v", page.Items)
	}

	// It is a service now: no longer observed, and not adopted twice.
	if list, err := r.e.Observed(ctx); err != nil || len(list) != 0 {
		t.Errorf("observed: %+v %v", list, err)
	}
	if _, err := r.e.Adopt(ctx, "legacy", "shop", "again"); !errors.Is(err, ErrManaged) {
		t.Errorf("adopt again: %v", err)
	}
	if err := r.e.AdoptInPlace(ctx, "legacy", legacyRef); !errors.Is(err, ErrManaged) {
		t.Errorf("adopt in place again: %v", err)
	}

	// The service's controls act on it.
	if err := r.e.StopService(ctx, legacyRef); err != nil || r.isUp("legacy") {
		t.Errorf("stop: %v", err)
	}
	if err := r.e.StartService(ctx, legacyRef); err != nil || !r.isUp("legacy") {
		t.Errorf("start: %v", err)
	}
}

func TestAdoptInPlaceRefusesWhatItCannotTakeOver(t *testing.T) {
	r := inPlaceRig(t, legacyProject)
	ctx := context.Background()
	if err := r.e.AdoptInPlace(ctx, "ghost", legacyRef); !errors.Is(err, ErrNoContainer) {
		t.Errorf("a container that is not there: %v", err)
	}
	r.dk.seed("made", "x:1", legacyRef.Labels(model.RoleService), 0)
	if err := r.e.AdoptInPlace(ctx, "made", legacyRef); !errors.Is(err, ErrManaged) {
		t.Errorf("a container keelson made: %v", err)
	}
	if err := r.e.AdoptInPlace(ctx, "legacy", model.Of("shop", "nope", model.EnvProduction)); !errors.Is(err, ErrUnknownService) {
		t.Errorf("a service the file does not declare: %v", err)
	}
	release, _ := r.e.hold(legacyRef, "test")
	if err := r.e.AdoptInPlace(ctx, "legacy", legacyRef); !errors.Is(err, ErrBusy) {
		t.Errorf("a service whose turn is taken: %v", err)
	}
	release()
	if st := r.state(legacyRef); st.Container != "" {
		t.Errorf("a refused adoption recorded %+v", st)
	}
}

func TestSweepKeepsTheStateOfAnAdoptedContainer(t *testing.T) {
	r := inPlaceRig(t, legacyProject)
	r.adoptInPlace()
	// What a deployment cut short left behind: a labelled container of the service.
	r.dk.seed("shop-legacy-0123456789abcdef", "ghcr.io/o/legacy:2", legacyRef.Labels(model.RoleService), 0)

	r.recover()
	if st := r.state(legacyRef); st.Container != "legacy" || st.Version != legacyV1 {
		t.Errorf("the state was taken by a leftover: %+v", st)
	}
	if !r.isUp("legacy") {
		t.Error("the adopted container was stopped")
	}
}

func TestEnforceStoppedStopsAnAdoptedContainer(t *testing.T) {
	r := inPlaceRig(t, legacyProject)
	r.adoptInPlace()
	stopped := loadConfig(t, strings.Replace(legacyProject, "    kind: container\n", "    kind: container\n    enabled: false\n", 1))
	r.e.cfg.Store(&model.Config{Server: r.e.config().Server, Projects: stopped.Projects})

	if err := r.e.EnforceStopped(context.Background()); err != nil {
		t.Fatal(err)
	}
	if c := r.dk.container("legacy"); c == nil || c.running {
		t.Errorf("the adopted container of a stopped service: %+v", c)
	}
	if r.dk.called("remove") != 0 {
		t.Errorf("a container was removed: %v", r.dk.calls)
	}
}

func TestTheFirstDeploymentReplacesAnAdoptedContainerOnItsPort(t *testing.T) {
	r := inPlaceRig(t, legacyProject)
	r.adoptInPlace()

	d := r.deploy(legacyRef, Request{Tag: "2"})
	wantStatus(t, d, store.StatusSucceeded)
	if got := r.dk.names(); len(got) != 1 || got[0] != "shop-legacy" {
		t.Fatalf("containers: %v (the adopted one goes once the new one is final)", got)
	}
	c := r.dk.container("shop-legacy")
	if c.image != "ghcr.io/o/legacy:2" || !c.running || len(c.ports) != 1 || c.ports[0].PublicPort != 8080 {
		t.Errorf("the new container: %+v", c)
	}
	if st := r.state(legacyRef); st.Container != "shop-legacy" || st.Version != "ghcr.io/o/legacy:2" {
		t.Errorf("state %+v", st)
	}
	if d.PreviousVersion != legacyV1 || r.dk.called("stop legacy") != 1 || r.dk.called("rename legacy shop-legacy.prev") != 1 {
		t.Errorf("previous %q, calls %v", d.PreviousVersion, r.dk.calls)
	}
}

func TestAFailedFirstDeploymentPutsTheAdoptedContainerBackUnderItsName(t *testing.T) {
	r := inPlaceRig(t, legacyProject)
	r.adoptInPlace()
	r.dk.onStart = func(c *fakeContainer) {
		if c.image == "ghcr.io/o/legacy:2" {
			c.running, c.exitCode = false, 1
		}
	}

	d := r.deploy(legacyRef, Request{Tag: "2"})
	wantStatus(t, d, store.StatusRolledBack)
	if got := r.dk.names(); len(got) != 1 || got[0] != "legacy" {
		t.Fatalf("containers: %v", got)
	}
	if c := r.dk.container("legacy"); c.image != legacyV1 || !c.running || c.ports[0].PublicPort != 8080 {
		t.Errorf("the adopted container: %+v", c)
	}
	if st := r.state(legacyRef); st.Container != "legacy" || st.Version != legacyV1 {
		t.Errorf("state %+v", st)
	}
}

func TestASwitchReplacesAnAdoptedContainerOnceTheNewOneServes(t *testing.T) {
	doc := strings.Replace(legacyProject, "      publish: [\"127.0.0.1:8080:80\"]\n      strategy: replace\n      order: stop_first\n", "      port: 80\n      strategy: switch\n      soak: 30ms\n      drain: 0s\n", 1)
	r := inPlaceRig(t, doc)
	r.adoptInPlace()
	if st := r.state(legacyRef); st.HostPort != 8080 {
		t.Errorf("the port of the adopted container: %+v", st)
	}

	d := r.deploy(legacyRef, Request{Tag: "2"})
	wantStatus(t, d, store.StatusSucceeded)
	name := "shop-legacy-" + d.ID
	if got := r.dk.names(); len(got) != 1 || got[0] != name {
		t.Fatalf("containers: %v", got)
	}
	if st := r.state(legacyRef); st.Container != name || st.Version != "ghcr.io/o/legacy:2" {
		t.Errorf("state %+v", st)
	}

	// A version that fails leaves the adopted container serving, untouched.
	r2 := inPlaceRig(t, doc)
	r2.adoptInPlace()
	r2.dk.onStart = func(c *fakeContainer) {
		if c.image == "ghcr.io/o/legacy:2" {
			c.running, c.exitCode = false, 1
		}
	}
	d = r2.deploy(legacyRef, Request{Tag: "2"})
	if d.Status != store.StatusFailed && d.Status != store.StatusRolledBack {
		t.Errorf("status %s", d.Status)
	}
	if got := r2.dk.names(); len(got) != 1 || got[0] != "legacy" || !r2.isUp("legacy") || r2.dk.called("stop legacy") != 0 {
		t.Errorf("containers %v, calls %v", got, r2.dk.calls)
	}
	if st := r2.state(legacyRef); st.Container != "legacy" {
		t.Errorf("state %+v", st)
	}
}
