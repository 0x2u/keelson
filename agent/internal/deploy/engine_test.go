package deploy

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/build"
	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/proxy"
	"github.com/0x2u/keelson/agent/internal/store"
)

const (
	webV1 = "ghcr.io/x/web:v1"
	webV2 = "ghcr.io/x/web:v2"
	webV3 = "ghcr.io/x/web:v3"

	workerV1 = "ghcr.io/x/worker:v1"
	workerV2 = "ghcr.io/x/worker:v2"
)

var (
	stagingRef = model.Of("shop", "web", "staging")
	workerRef  = model.Of("shop", "worker", model.EnvProduction)
)

// shopOpts are the lines a test adds to the project document: each is raw YAML at the indentation of its place.
type shopOpts struct {
	webRun       string // under web.run (6 spaces)
	webSvc       string // under web (4 spaces)
	stagingExtra string // under environments.staging (4 spaces)
	workerRun    string // under worker.run (6 spaces); the default is order: stop_first
}

// shopYAML is a project with a routed service (blue/green) and a worker that is replaced in place.
func shopYAML(o shopOpts) string {
	if o.workerRun == "" {
		o.workerRun = "      order: stop_first\n"
	}
	return `schema: 2
project: shop
source: {repo: x/web}
environments:
  production: {server: node-a}
  staging:
    server: node-a
    routes: [{host: staging.shop.example.com, to: web}]
` + o.stagingExtra + `routes: [{host: shop.example.com, to: web}]
services:
  web:
    kind: container
    image: ghcr.io/x/web
` + o.webSvc + `    run:
      port: 3000
      health: {none: true, stable_after: 0s, timeout: 5s, interval: 1ms}
      soak: 30ms
      drain: 0s
` + o.webRun + `  worker:
    kind: container
    image: ghcr.io/x/worker
    run:
      strategy: replace
      health: {none: true, stable_after: 0s, timeout: 5s, interval: 1ms}
` + o.workerRun
}

// upstreams lists the upstreams of the last description the proxy was given.
func (p *fakeProxy) upstreams() []proxy.Upstream {
	p.mu.Lock()
	defer p.mu.Unlock()
	if len(p.applied) == 0 {
		return nil
	}
	return upstreamsOf(p.applied[len(p.applied)-1])
}

// canaryPercents lists every canary share the proxy was ever given.
func (p *fakeProxy) canaryPercents() []int {
	p.mu.Lock()
	defer p.mu.Unlock()
	var out []int
	for _, d := range p.applied {
		for _, u := range upstreamsOf(d) {
			if u.Canary != nil && !slices.Contains(out, u.Canary.Percent) {
				out = append(out, u.Canary.Percent)
			}
		}
	}
	return out
}

func upstreamsOf(d proxy.Desired) []proxy.Upstream {
	var out []proxy.Upstream
	for _, v := range d.Vhosts {
		for _, rule := range v.Rules {
			switch h := rule.Handler.(type) {
			case proxy.Upstream:
				out = append(out, h)
			case *proxy.Upstream:
				out = append(out, *h)
			}
		}
	}
	return out
}

// wantSteps checks the status of every step of a deployment.
func wantSteps(t *testing.T, d store.Deployment, want map[string]string) {
	t.Helper()
	got := stepStatuses(d)
	for name, status := range want {
		if got[name] != status {
			t.Errorf("step %s is %q, want %q (steps: %v)", name, got[name], status, got)
		}
	}
}

func wantStatus(t *testing.T, d store.Deployment, status string) {
	t.Helper()
	if d.Status != status {
		t.Fatalf("status is %q (%s), want %q", d.Status, d.Error, status)
	}
}

func TestSwitchDeploymentSucceeds(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{}))
	old := r.serve(webRef, webV1)

	d := r.deploy(webRef, Request{Tag: "v2"})
	wantStatus(t, d, store.StatusSucceeded)
	wantSteps(t, d, map[string]string{
		store.StepSource: store.StepSkipped, store.StepBeforeBuild: store.StepSkipped, store.StepBuild: store.StepDone,
		store.StepBeforeActivate: store.StepSkipped, store.StepActivate: store.StepDone, store.StepVerify: store.StepDone,
		store.StepAfterActivate: store.StepSkipped, store.StepLive: store.StepDone,
	})
	if d.PreviousVersion != webV1 || d.ServingVersion != webV2 || d.Version != webV2 {
		t.Errorf("versions: previous %q, serving %q, version %q", d.PreviousVersion, d.ServingVersion, d.Version)
	}
	st := r.state(webRef)
	if st.Version != webV2 || st.Container != "shop-web-"+d.ID {
		t.Fatalf("state %+v", st)
	}
	if r.dk.container(old) != nil {
		t.Error("the previous container is still there")
	}
	if c := r.dk.container(st.Container); c == nil || !c.running || c.labels[model.LabelDeployment] != d.ID || c.labels[model.LabelService] != "web" {
		t.Errorf("the new container: %+v", c)
	}
	ups := r.px.upstreams()
	if len(ups) != 1 || ups[0].Address != fmt.Sprintf("127.0.0.1:%d", st.HostPort) {
		t.Errorf("the proxy serves %+v, state port %d", ups, st.HostPort)
	}
	if !slices.Contains(r.em.types(), "deployment.succeeded") {
		t.Errorf("events sent: %v", r.em.types())
	}
	if r.e.SwapOpen(webRef) {
		t.Error("the swap window is still open")
	}
}

func TestTheVersionBeforeAnswersForItsFilesUntilItStops(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{}))
	r.serve(webRef, webV1)
	before := r.state(webRef).HostPort
	wantStatus(t, r.deploy(webRef, Request{Tag: "v2"}), store.StatusSucceeded)

	var switched []proxy.Upstream // every description that sends the visitors to the new version, in order
	for _, d := range r.px.applied {
		for _, u := range upstreamsOf(d) {
			if u.Address == fmt.Sprintf("127.0.0.1:%d", r.state(webRef).HostPort) {
				switched = append(switched, u)
			}
		}
	}
	if len(switched) != 2 || switched[0].Previous != fmt.Sprintf("127.0.0.1:%d", before) || switched[1].Previous != "" {
		t.Errorf("the previous version (port %d) is asked for its files from the switch, and no more before it stops: %+v", before, switched)
	}
}

func TestAVersionThatIsPutBackIsAskedAlone(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{}))
	old := r.serve(webRef, webV1)
	// healthy for the gate (two looks), dead once the proxy points at it
	r.dk.onStart = func(c *fakeContainer) { c.crashAfter = 2 }
	wantStatus(t, r.deploy(webRef, Request{Tag: "v2"}), store.StatusRolledBack)
	if st := r.state(webRef); st.Container != old {
		t.Fatalf("state %+v", st)
	}
	if ups := r.px.upstreams(); len(ups) != 1 || ups[0].Address != fmt.Sprintf("127.0.0.1:%d", r.state(webRef).HostPort) || ups[0].Previous != "" {
		t.Errorf("the proxy serves %+v", ups)
	}
}

func TestFirstDeploymentHasNothingToGoBackTo(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{}))
	d := r.deploy(webRef, Request{Tag: "v1"})
	wantStatus(t, d, store.StatusSucceeded)
	if d.PreviousVersion != "" || d.ServingVersion != webV1 {
		t.Errorf("previous %q, serving %q", d.PreviousVersion, d.ServingVersion)
	}
	if r.dk.called("pull "+webV1) != 1 {
		t.Errorf("pulls: %v", r.dk.calls)
	}
}

func TestHealthFailureLeavesTheOldVersionServing(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{}))
	old := r.serve(webRef, webV1)
	r.dk.onStart = func(c *fakeContainer) {
		if c.image == webV2 {
			c.running, c.exitCode, c.logs = false, 1, []string{"cannot bind port"}
		}
	}

	d := r.deploy(webRef, Request{Tag: "v2"})
	wantStatus(t, d, store.StatusFailed)
	wantSteps(t, d, map[string]string{store.StepActivate: store.StepFailed, store.StepVerify: store.StepSkipped, store.StepLive: store.StepSkipped})
	if st := r.state(webRef); st.Version != webV1 || st.Container != old {
		t.Errorf("state %+v", st)
	}
	if got := r.dk.names(); len(got) != 1 || got[0] != old {
		t.Errorf("containers: %v", got)
	}
	if c := r.dk.container(old); !c.running {
		t.Error("the old container stopped")
	}
	if d.ServingVersion != webV1 {
		t.Errorf("serving %q", d.ServingVersion)
	}
	if !hasEvent(r.events(d.ID), "cannot bind port") {
		t.Errorf("the output of the failed container is not in the log: %v", r.events(d.ID))
	}
	if r.px.count() != 0 {
		t.Error("the proxy was touched")
	}
}

func TestSoakFailureRollsBack(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{}))
	old := r.serve(webRef, webV1)
	oldPort := r.state(webRef).HostPort
	// healthy for the gate (two looks), dead at the first look of the soak
	r.dk.onStart = func(c *fakeContainer) { c.crashAfter = 2 }

	d := r.deploy(webRef, Request{Tag: "v2"})
	wantStatus(t, d, store.StatusRolledBack)
	wantSteps(t, d, map[string]string{store.StepActivate: store.StepDone, store.StepVerify: store.StepFailed, store.StepLive: store.StepSkipped})
	if st := r.state(webRef); st.Version != webV1 || st.Container != old || st.HostPort != oldPort {
		t.Errorf("state %+v", st)
	}
	if got := r.dk.names(); len(got) != 1 || got[0] != old {
		t.Errorf("containers: %v", got)
	}
	ups := r.px.upstreams()
	if len(ups) != 1 || ups[0].Address != fmt.Sprintf("127.0.0.1:%d", oldPort) {
		t.Errorf("traffic is not back on the old version: %+v", ups)
	}
	if d.ServingVersion != webV1 {
		t.Errorf("serving %q", d.ServingVersion)
	}
	if !slices.Contains(r.em.types(), "deployment.rolled_back") {
		t.Errorf("events sent: %v", r.em.types())
	}
}

func TestSoakFailureWithNothingBeforeIsAFailure(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{}))
	r.dk.onStart = func(c *fakeContainer) { c.crashAfter = 2 }
	d := r.deploy(webRef, Request{Tag: "v1"})
	wantStatus(t, d, store.StatusFailed)
	if len(r.dk.names()) != 1 {
		t.Errorf("the failed container is kept so that its output can be read: %v", r.dk.names())
	}
}

func TestCanaryProgresses(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{webRun: "      canary: {steps: [10, 50], hold: 10ms}\n"}))
	r.serve(webRef, webV1)

	d := r.deploy(webRef, Request{Tag: "v2"})
	wantStatus(t, d, store.StatusSucceeded)
	if got := r.px.canaryPercents(); !slices.Equal(got, []int{10, 50}) {
		t.Errorf("canary shares: %v", got)
	}
	st := r.state(webRef)
	ups := r.px.upstreams()
	if len(ups) != 1 || ups[0].Canary != nil || ups[0].Address != fmt.Sprintf("127.0.0.1:%d", st.HostPort) {
		t.Errorf("the final description: %+v", ups)
	}
}

func TestCanaryFailureSendsEveryoneBack(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{webRun: "      canary: {steps: [10, 50], hold: 10ms}\n"}))
	old := r.serve(webRef, webV1)
	oldPort := r.state(webRef).HostPort
	r.dk.onStart = func(c *fakeContainer) { c.crashAfter = 2 }

	d := r.deploy(webRef, Request{Tag: "v2"})
	wantStatus(t, d, store.StatusRolledBack)
	if got := r.px.canaryPercents(); !slices.Equal(got, []int{10}) {
		t.Errorf("canary shares: %v", got)
	}
	ups := r.px.upstreams()
	if len(ups) != 1 || ups[0].Canary != nil || ups[0].Address != fmt.Sprintf("127.0.0.1:%d", oldPort) {
		t.Errorf("the proxy after the canary: %+v", ups)
	}
	if got := r.dk.names(); len(got) != 1 || got[0] != old {
		t.Errorf("containers: %v", got)
	}
	if st := r.state(webRef); st.Version != webV1 {
		t.Errorf("state %+v", st)
	}
}

func TestReplaceStopFirst(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{}))
	old := r.serve(workerRef, workerV1)
	swapOpenAtStart := false
	r.dk.onStart = func(c *fakeContainer) {
		if c.image == workerV2 {
			swapOpenAtStart = r.e.SwapOpen(workerRef)
		}
	}

	d := r.deploy(workerRef, Request{Tag: "v2"})
	wantStatus(t, d, store.StatusSucceeded)
	wantSteps(t, d, map[string]string{store.StepActivate: store.StepDone, store.StepVerify: store.StepSkipped, store.StepLive: store.StepDone})
	if got := r.dk.names(); len(got) != 1 || got[0] != "shop-worker" {
		t.Fatalf("containers: %v", got)
	}
	if c := r.dk.container("shop-worker"); c.image != workerV2 || !c.running {
		t.Errorf("the container: %+v", c)
	}
	if st := r.state(workerRef); st.Container != "shop-worker" || st.Version != workerV2 {
		t.Errorf("state %+v", st)
	}
	if r.dk.called("stop "+old) != 1 || r.dk.called("rename "+old+" shop-worker.prev") != 1 {
		t.Errorf("calls: %v", r.dk.calls)
	}
	if !swapOpenAtStart || r.e.SwapOpen(workerRef) {
		t.Errorf("swap window: open while the new one started %v, open after %v", swapOpenAtStart, r.e.SwapOpen(workerRef))
	}
}

func TestReplaceStopFirstRestoresThePreviousOnFailure(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{}))
	r.serve(workerRef, workerV1)
	r.dk.onStart = func(c *fakeContainer) {
		if c.image == workerV2 {
			c.running, c.exitCode, c.logs = false, 3, []string{"bad config"}
		}
	}

	d := r.deploy(workerRef, Request{Tag: "v2"})
	wantStatus(t, d, store.StatusRolledBack)
	if got := r.dk.names(); len(got) != 1 || got[0] != "shop-worker" {
		t.Fatalf("containers: %v", got)
	}
	if c := r.dk.container("shop-worker"); c.image != workerV1 || !c.running {
		t.Errorf("the container: %+v", c)
	}
	// the state names the container under the name it has now, not the one it had before it was renamed
	if st := r.state(workerRef); st.Container != "shop-worker" || st.Version != workerV1 {
		t.Errorf("state %+v", st)
	}
	if d.ServingVersion != workerV1 || !hasEvent(r.events(d.ID), "bad config") {
		t.Errorf("serving %q, events %v", d.ServingVersion, r.events(d.ID))
	}
}

func TestReplaceStopFirstRestoreFailure(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{}))
	r.serve(workerRef, workerV1)
	r.dk.onStart = func(c *fakeContainer) {
		if c.image == workerV2 {
			c.running, c.exitCode = false, 1
		}
	}
	r.dk.failOp["rename shop-worker.prev shop-worker"] = errors.New("disk full")

	d := r.deploy(workerRef, Request{Tag: "v2"})
	wantStatus(t, d, store.StatusRollbackFailed)
	if d.ServingVersion != "" {
		t.Errorf("serving %q", d.ServingVersion)
	}
	if !slices.Contains(r.em.types(), "deployment.rollback_failed") {
		t.Errorf("events sent: %v", r.em.types())
	}
}

func TestReplaceStopFirstWithNothingBefore(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{}))
	r.dk.onStart = func(c *fakeContainer) { c.running, c.exitCode = false, 1 }
	d := r.deploy(workerRef, Request{Tag: "v1"})
	wantStatus(t, d, store.StatusFailed)
	if got := r.dk.names(); len(got) != 0 {
		t.Errorf("containers: %v", got)
	}
}

func TestReplaceStartFirstRunsBothThenDropsTheOld(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{workerRun: "      order: start_first\n"}))
	old := r.serve(workerRef, workerV1)
	d := r.deploy(workerRef, Request{Tag: "v2"})
	wantStatus(t, d, store.StatusSucceeded)
	wantSteps(t, d, map[string]string{store.StepVerify: store.StepSkipped})
	if got := r.dk.names(); len(got) != 1 || got[0] != "shop-worker-"+d.ID {
		t.Errorf("containers: %v (the old one was %s)", got, old)
	}
	if st := r.state(workerRef); st.Version != workerV2 || st.Container != "shop-worker-"+d.ID {
		t.Errorf("state %+v", st)
	}
}

func TestRollbackToThePreviousVersion(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{}))
	wantStatus(t, r.deploy(webRef, Request{Tag: "v1"}), store.StatusSucceeded)
	wantStatus(t, r.deploy(webRef, Request{Tag: "v2"}), store.StatusSucceeded)

	id, _, err := r.e.Rollback(context.Background(), webRef, "me")
	if err != nil {
		t.Fatal(err)
	}
	d := r.await(id)
	wantStatus(t, d, store.StatusSucceeded)
	if d.Version != webV1 || d.Trigger != TriggerRollback || d.PreviousVersion != webV2 || d.ServingVersion != webV1 || d.Actor != "me" {
		t.Errorf("deployment %+v", d)
	}
	if st := r.state(webRef); st.Version != webV1 {
		t.Errorf("state %+v", st)
	}
}

func TestRollbackWithoutHistory(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{}))
	r.serve(webRef, webV1)
	if _, _, err := r.e.Rollback(context.Background(), webRef, "me"); !errors.Is(err, ErrNoRollbackTarget) {
		t.Fatalf("error %v", err)
	}
}

func TestStepBeforeActivateFailureLeavesEverythingAlone(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{webSvc: "    before_activate:\n      - {name: migrate, host: [migrate]}\n"}))
	old := r.serve(webRef, webV1)
	r.sr.fail["migrate"] = errors.New("migration 7 failed")

	d := r.deploy(webRef, Request{Tag: "v2"})
	wantStatus(t, d, store.StatusFailed)
	wantSteps(t, d, map[string]string{store.StepBuild: store.StepDone, store.StepBeforeActivate: store.StepFailed, store.StepActivate: store.StepSkipped})
	if !strings.Contains(d.Error, "migration 7 failed") {
		t.Errorf("error %q", d.Error)
	}
	if got := r.dk.names(); len(got) != 1 || got[0] != old {
		t.Errorf("containers: %v", got)
	}
	if st := r.state(webRef); st.Version != webV1 {
		t.Errorf("state %+v", st)
	}
	if d.ServingVersion != webV1 {
		t.Errorf("serving %q", d.ServingVersion)
	}
}

func TestStepInTheImageOfTheService(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{webSvc: "    before_activate:\n      - {name: warm, run: {command: [warm-cache]}}\n"}))
	d := r.deploy(webRef, Request{Tag: "v2"})
	wantStatus(t, d, store.StatusSucceeded)
	req, ok := r.sr.request("warm")
	if !ok {
		t.Fatal("the step did not run")
	}
	if req.Image != webV2 || req.Workspace != "" || req.Version != webV2 || req.Ref != webRef || req.Deployment != d.ID {
		t.Errorf("request %+v", req)
	}
}

func TestOnRollbackStepsAreReplayed(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{webSvc: "    before_activate:\n      - {name: migrate, host: [migrate]}\n      - {name: warm, host: [warm], on_rollback: true}\n"}))
	wantStatus(t, r.deploy(webRef, Request{Tag: "v1"}), store.StatusSucceeded)
	wantStatus(t, r.deploy(webRef, Request{Tag: "v2"}), store.StatusSucceeded)
	if got := r.sr.ran(); !slices.Equal(got, []string{"migrate", "warm", "migrate", "warm"}) {
		t.Fatalf("steps run: %v", got)
	}
	id, _, err := r.e.Rollback(context.Background(), webRef, "me")
	if err != nil {
		t.Fatal(err)
	}
	d := r.await(id)
	wantStatus(t, d, store.StatusSucceeded)
	if got := r.sr.ran(); !slices.Equal(got[4:], []string{"warm"}) {
		t.Errorf("a rollback ran %v", got[4:])
	}
	wantSteps(t, d, map[string]string{store.StepBeforeActivate: store.StepDone})
}

func TestRollbackWithoutOnRollbackStepsSkipsThem(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{webSvc: "    before_activate:\n      - {name: migrate, host: [migrate]}\n"}))
	wantStatus(t, r.deploy(webRef, Request{Tag: "v1"}), store.StatusSucceeded)
	wantStatus(t, r.deploy(webRef, Request{Tag: "v2"}), store.StatusSucceeded)
	id, _, err := r.e.Rollback(context.Background(), webRef, "me")
	if err != nil {
		t.Fatal(err)
	}
	d := r.await(id)
	wantSteps(t, d, map[string]string{store.StepBeforeActivate: store.StepSkipped})
	if got := r.sr.ran(); len(got) != 2 {
		t.Errorf("steps run: %v", got)
	}
}

func TestManualGate(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{stagingExtra: "    gate: manual\n"}))
	ctx := context.Background()

	id, _, err := r.e.Deploy(ctx, stagingRef, Request{Tag: "v1", Actor: "ci"})
	if err != nil {
		t.Fatal(err)
	}
	d := r.get(id)
	if d.Status != store.StatusPending || d.WaitingFor != store.WaitApproval {
		t.Fatalf("deployment %s waiting for %q", d.Status, d.WaitingFor)
	}
	if len(r.dk.names()) != 0 {
		t.Errorf("something ran before the approval: %v", r.dk.names())
	}
	if !slices.Contains(r.em.types(), "deployment.pending_approval") {
		t.Errorf("events sent: %v", r.em.types())
	}
	if err := r.e.Approve(ctx, id, "me"); err != nil {
		t.Fatal(err)
	}
	wantStatus(t, r.await(id), store.StatusSucceeded)
	if err := r.e.Approve(ctx, id, "me"); !errors.Is(err, store.ErrAlreadyDecided) {
		t.Errorf("a second decision: %v", err)
	}

	// refused
	id2, _, err := r.e.Deploy(ctx, stagingRef, Request{Tag: "v2"})
	if err != nil {
		t.Fatal(err)
	}
	if err := r.e.Reject(ctx, id2, "me"); err != nil {
		t.Fatal(err)
	}
	d2 := r.await(id2)
	wantStatus(t, d2, store.StatusCancelled)
	if st := r.state(stagingRef); st.Version != "ghcr.io/x/web:v1" {
		t.Errorf("state %+v", st)
	}
}

func TestAGateWithTwoApprovals(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{stagingExtra: "    gate: manual\n    approvals: 2\n    self_approval: false\n"}))
	ctx := context.Background()
	id, _, err := r.e.Deploy(ctx, stagingRef, Request{Tag: "v1", Actor: "ana"})
	if err != nil {
		t.Fatal(err)
	}
	if err := r.e.Approve(ctx, id, "ana"); !errors.Is(err, store.ErrOwnDeployment) {
		t.Errorf("who asked approved: %v", err)
	}
	if err := r.e.Approve(ctx, id, "bob"); err != nil {
		t.Fatal(err)
	}
	if d := r.get(id); d.Status != store.StatusPending || d.WaitingFor != store.WaitApproval || len(r.dk.names()) != 0 {
		t.Fatalf("after one approval of two: %s waiting for %q, containers %v", d.Status, d.WaitingFor, r.dk.names())
	}
	if err := r.e.Approve(ctx, id, "eve"); err != nil {
		t.Fatal(err)
	}
	wantStatus(t, r.await(id), store.StatusSucceeded)
}

func TestACancelledGateIsCancelled(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{stagingExtra: "    gate: manual\n"}))
	id, _, err := r.e.Deploy(context.Background(), stagingRef, Request{Tag: "v1"})
	if err != nil {
		t.Fatal(err)
	}
	if err := r.e.Cancel(context.Background(), id, "me"); err != nil {
		t.Fatal(err)
	}
	wantStatus(t, r.await(id), store.StatusCancelled)
	if err := r.e.Cancel(context.Background(), id, "me"); !errors.Is(err, ErrNotPending) {
		t.Errorf("cancelling a deployment that ended: %v", err)
	}
}

// holding makes the deployments of the web service wait in a step until the returned function lets them go.
func holding(r *rig) (release func()) {
	gate := make(chan struct{})
	r.sr.hold["hold"] = gate
	return func() { close(gate) }
}

const holdStep = "    before_activate:\n      - {name: hold, host: [hold]}\n"

func waitEntered(t *testing.T, r *rig) {
	t.Helper()
	select {
	case <-r.sr.entered:
	case <-time.After(10 * time.Second):
		t.Fatal("the step never started")
	}
}

func TestANewerWaitingDeploymentReplacesTheOlder(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{webSvc: holdStep}))
	release := holding(r)
	ctx := context.Background()

	first, _, err := r.e.Deploy(ctx, webRef, Request{Tag: "v1"})
	if err != nil {
		t.Fatal(err)
	}
	waitEntered(t, r)
	second, _, err := r.e.Deploy(ctx, webRef, Request{Tag: "v2"})
	if err != nil {
		t.Fatal(err)
	}
	if d := r.get(second); d.Status != store.StatusPending || d.WaitingFor != store.WaitSlot {
		t.Fatalf("the second deployment is %s, waiting for %q", d.Status, d.WaitingFor)
	}
	third, _, err := r.e.Deploy(ctx, webRef, Request{Tag: "v3"})
	if err != nil {
		t.Fatal(err)
	}
	if d := r.get(second); d.Status != store.StatusCancelled || !strings.Contains(d.Error, "replaced") {
		t.Errorf("the second deployment: %s %q", d.Status, d.Error)
	}
	if d := r.get(third); d.Status != store.StatusPending || d.WaitingFor != store.WaitSlot {
		t.Errorf("the third deployment is %s, waiting for %q", d.Status, d.WaitingFor)
	}
	release()
	wantStatus(t, r.await(first), store.StatusSucceeded)
	wantStatus(t, r.await(third), store.StatusSucceeded)
	if st := r.state(webRef); st.Version != webV3 {
		t.Errorf("state %+v", st)
	}
}

func TestDeploymentsQueueWhenCancelPendingIsOff(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{webSvc: holdStep + "    concurrency: {cancel_pending: false}\n"}))
	release := holding(r)
	ctx := context.Background()
	first, _, _ := r.e.Deploy(ctx, webRef, Request{Tag: "v1"})
	waitEntered(t, r)
	second, _, _ := r.e.Deploy(ctx, webRef, Request{Tag: "v2"})
	third, _, _ := r.e.Deploy(ctx, webRef, Request{Tag: "v3"})
	if d := r.get(second); d.Status != store.StatusPending {
		t.Errorf("the second deployment is %s", d.Status)
	}
	release()
	for _, id := range []string{first, second, third} {
		wantStatus(t, r.await(id), store.StatusSucceeded)
	}
	a, b, c := r.get(first), r.get(second), r.get(third)
	if !a.FinishedAt.Before(*b.StartedAt) && !a.FinishedAt.Equal(*b.StartedAt) || !b.FinishedAt.Before(*c.StartedAt) && !b.FinishedAt.Equal(*c.StartedAt) {
		t.Error("the deployments did not run one after the other")
	}
	if st := r.state(webRef); st.Version != webV3 {
		t.Errorf("state %+v", st)
	}
}

func TestCancelOfARunningDeployment(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{webSvc: holdStep}))
	old := r.serve(webRef, webV1)
	holding(r)
	id, _, err := r.e.Deploy(context.Background(), webRef, Request{Tag: "v2"})
	if err != nil {
		t.Fatal(err)
	}
	waitEntered(t, r)
	if err := r.e.Cancel(context.Background(), id, "me"); err != nil {
		t.Fatal(err)
	}
	d := r.await(id)
	wantStatus(t, d, store.StatusCancelled)
	if got := r.dk.names(); len(got) != 1 || got[0] != old {
		t.Errorf("containers: %v", got)
	}
	if st := r.state(webRef); st.Version != webV1 {
		t.Errorf("state %+v", st)
	}
	if d.ServingVersion != webV1 {
		t.Errorf("serving %q", d.ServingVersion)
	}
}

func TestCancelOfAWaitingDeployment(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{webSvc: holdStep}))
	release := holding(r)
	first, _, _ := r.e.Deploy(context.Background(), webRef, Request{Tag: "v1"})
	waitEntered(t, r)
	second, _, _ := r.e.Deploy(context.Background(), webRef, Request{Tag: "v2"})
	if err := r.e.Cancel(context.Background(), second, "me"); err != nil {
		t.Fatal(err)
	}
	wantStatus(t, r.await(second), store.StatusCancelled)
	release()
	wantStatus(t, r.await(first), store.StatusSucceeded)
	if st := r.state(webRef); st.Version != webV1 {
		t.Errorf("state %+v", st)
	}
}

func TestPromotionDeploysTheSameVersionElsewhere(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{}))
	wantStatus(t, r.deploy(webRef, Request{Tag: "v1"}), store.StatusSucceeded)

	id, _, err := r.e.Promote(context.Background(), webRef, "staging", "me")
	if err != nil {
		t.Fatal(err)
	}
	d := r.await(id)
	wantStatus(t, d, store.StatusSucceeded)
	wantDigest := "ghcr.io/x/web@" + fakeDigest(webV1)
	if d.Version != wantDigest || d.Trigger != TriggerPromotion || d.Env != "staging" {
		t.Errorf("deployment %+v", d)
	}
	var detail Detail
	if err := json.Unmarshal(d.Detail, &detail); err != nil || detail.From != model.EnvProduction {
		t.Errorf("detail %s (%v)", d.Detail, err)
	}
	if len(r.bd.reqs) != 0 {
		t.Error("a promotion built something")
	}
	if st := r.state(stagingRef); st.Version != wantDigest {
		t.Errorf("state %+v", st)
	}
	if _, _, err := r.e.Promote(context.Background(), webRef, model.EnvProduction, "me"); !errors.Is(err, ErrInvalidTarget) {
		t.Errorf("promoting into the same environment: %v", err)
	}
}

// The dashboard keeps its lists current from the server's stream: a deployment is there from its creation to its end, under
// the types and with the data the contract names. In between, it is updated when it starts and as its roll out moves.
func TestTheStreamTellsADeploymentFromItsCreationToItsEnd(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{}))
	d := r.deploy(webRef, Request{Tag: "v1"})
	evs, err := r.st.EventsAfter(context.Background(), 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	var types []string
	var last apitypes.DeploymentSummary
	for _, e := range evs {
		if e.DeploymentID != d.ID {
			continue
		}
		types = append(types, e.Type)
		if err := json.Unmarshal(e.Data, &last); err != nil {
			t.Fatalf("%s: %v", e.Type, err)
		}
	}
	if n := len(types); n < 3 || types[0] != "deployment.created" || types[n-1] != "deployment.finished" || slices.ContainsFunc(types[1:n-1], func(t string) bool { return t != "deployment.updated" }) {
		t.Fatalf("events %v, want created, updated..., finished", types)
	}
	if last.ID != d.ID || last.Status != apitypes.DeploymentSucceeded || last.Version != webV1 || last.Project != "shop" || last.FinishedAt == nil {
		t.Errorf("the last event says %+v", last)
	}
}

// An image built by hand on the server (an adopted container's `b42-api:local`) is in no registry: Docker Hub answers 404
// to its pull, and the image of that name on the engine is deployed. Any other failure of a pull stays a failure: a
// registry that does not answer, or a private one that refuses, does not get a stale local copy deployed instead.
func TestAnImageInNoRegistryIsDeployedFromTheEngine(t *testing.T) {
	notInHub := &docker.Error{Status: 404, Message: "pull access denied for b42-api, repository does not exist or may require 'docker login'"}
	r := newRig(t, strings.Replace(shopYAML(shopOpts{}), "image: ghcr.io/x/web", "image: b42-api", 1))
	r.dk.images["b42-api:local"] = true
	r.dk.pullErr["b42-api:local"] = notInHub
	d := r.deploy(webRef, Request{Tag: "local"})
	wantStatus(t, d, store.StatusSucceeded)
	if !hasEvent(r.events(d.ID), "b42-api:local is in no registry") {
		t.Errorf("the log does not say the image came from the engine: %v", r.events(d.ID))
	}

	r.dk.pullErr["b42-api:local"] = &docker.Error{Status: 500, Message: "registry unavailable"}
	wantStatus(t, r.deploy(webRef, Request{Tag: "local"}), store.StatusFailed)

	other := newRig(t, shopYAML(shopOpts{}))
	other.dk.images[webV1] = true
	other.dk.pullErr[webV1] = notInHub
	wantStatus(t, other.deploy(webRef, Request{Tag: "v1"}), store.StatusFailed)
}

func TestRetryDeploysAgainWhatFailed(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{}))
	r.dk.pullErr[webV1] = errors.New("registry down")
	failed := r.deploy(webRef, Request{Tag: "v1", ChangeID: "c1"})
	wantStatus(t, failed, store.StatusFailed)
	wantSteps(t, failed, map[string]string{store.StepBuild: store.StepFailed})
	if _, _, err := r.e.Retry(context.Background(), "nope", "me"); err == nil {
		t.Error("retrying an unknown deployment")
	}

	delete(r.dk.pullErr, webV1)
	id, _, err := r.e.Retry(context.Background(), failed.ID, "me")
	if err != nil {
		t.Fatal(err)
	}
	d := r.await(id)
	wantStatus(t, d, store.StatusSucceeded)
	if d.Trigger != TriggerRetry || d.Version != webV1 || d.ChangeID != "c1" || d.ID == failed.ID {
		t.Errorf("deployment %+v", d)
	}
}

func TestRetryRefusesADeploymentThatHasNotEnded(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{stagingExtra: "    gate: manual\n"}))
	id, _, err := r.e.Deploy(context.Background(), stagingRef, Request{Tag: "v1"})
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := r.e.Retry(context.Background(), id, "me"); !errors.Is(err, ErrNotFinished) {
		t.Errorf("error %v", err)
	}
}

func TestBuildFromSource(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{webSvc: "    build: {dockerfile: Dockerfile}\n"}))
	sha := strings.Repeat("ab", 20)
	d := r.deploy(webRef, Request{SHA: sha, Source: build.Source{URL: "https://github.com/x/web/archive/" + sha + ".tar.gz"}, Branch: "main"})
	wantStatus(t, d, store.StatusSucceeded)
	if d.Version != "ghcr.io/x/web:"+sha || d.CommitSHA != sha || d.Branch != "main" {
		t.Errorf("deployment %+v", d)
	}
	wantSteps(t, d, map[string]string{store.StepSource: store.StepDone, store.StepBuild: store.StepDone})
	if len(r.bd.reqs) != 1 {
		t.Fatalf("builds: %d", len(r.bd.reqs))
	}
	if built, err := r.st.BuiltHere(context.Background(), webRef, d.Version); err != nil || !built {
		t.Errorf("the version is not recorded as built here: %v %v", built, err)
	}
	if r.dk.called("pull") != 0 {
		t.Errorf("an image built here was pulled: %v", r.dk.calls)
	}
	var detail Detail
	_ = json.Unmarshal(d.Detail, &detail)
	if !detail.Built {
		t.Errorf("detail %s", d.Detail)
	}
}

func TestBuildFailureFailsTheBuildStep(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{webSvc: "    build: {dockerfile: Dockerfile}\n"}))
	r.bd.err = errors.New("docker build failed")
	sha := strings.Repeat("cd", 20)
	d := r.deploy(webRef, Request{SHA: sha, Source: build.Source{URL: "https://github.com/x/web/archive/" + sha + ".tar.gz"}})
	wantStatus(t, d, store.StatusFailed)
	wantSteps(t, d, map[string]string{store.StepBuild: store.StepFailed})
}

func TestAMissingConnectionBlocksTheDeployment(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{webSvc: "    uses: [{connection: variables/nope}]\n"}))
	old := r.serve(webRef, webV1)
	d := r.deploy(webRef, Request{Tag: "v2"})
	wantStatus(t, d, store.StatusBlocked)
	if got := r.dk.names(); len(got) != 1 || got[0] != old {
		t.Errorf("containers: %v", got)
	}
}

func TestAnUnknownTargetIsRefusedBeforeAnythingIsRecorded(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{}))
	ctx := context.Background()
	if _, _, err := r.e.Deploy(ctx, model.Of("shop", "nope", "production"), Request{Tag: "v1"}); !errors.Is(err, ErrUnknownService) {
		t.Errorf("unknown service: %v", err)
	}
	if _, _, err := r.e.Deploy(ctx, webRef, Request{Tag: "v1", Digest: fakeDigest("x")}); !errors.Is(err, ErrInvalidTarget) {
		t.Errorf("two targets: %v", err)
	}
	if _, _, err := r.e.Deploy(ctx, webRef, Request{Tag: "bad tag"}); !errors.Is(err, ErrInvalidTarget) {
		t.Errorf("a bad tag: %v", err)
	}
	if _, _, err := r.e.Deploy(ctx, webRef, Request{SHA: strings.Repeat("a", 40)}); !errors.Is(err, ErrNoBuild) {
		t.Errorf("a commit without a build block: %v", err)
	}
	r.e.BeginShutdown()
	if _, _, err := r.e.Deploy(ctx, webRef, Request{Tag: "v1"}); !errors.Is(err, ErrShuttingDown) {
		t.Errorf("during the shutdown: %v", err)
	}
}

func TestOldImagesArePruned(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{webRun: "      keep_images: 2\n"}))
	for _, tag := range []string{"v1", "v2", "v3"} {
		wantStatus(t, r.deploy(webRef, Request{Tag: tag}), store.StatusSucceeded)
	}
	r.dk.mu.Lock()
	defer r.dk.mu.Unlock()
	if r.dk.images[webV1] || !r.dk.images[webV2] || !r.dk.images[webV3] {
		t.Errorf("images: %v", r.dk.images)
	}
}

// An image somebody pulled or tagged by hand is not the agent's to remove, even of a repository it deploys.
func TestPruningLeavesTheImagesNoDeploymentAskedFor(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{webRun: "      keep_images: 1\n"}))
	byHand := strings.Replace(webV1, ":v1", ":by-hand", 1)
	r.dk.images[byHand] = true
	for _, tag := range []string{"v1", "v2"} {
		wantStatus(t, r.deploy(webRef, Request{Tag: tag}), store.StatusSucceeded)
	}
	r.dk.mu.Lock()
	defer r.dk.mu.Unlock()
	if !r.dk.images[byHand] || r.dk.images[webV1] || !r.dk.images[webV2] {
		t.Errorf("images: %v", r.dk.images)
	}
}

func TestRemoveProjectTakesItsContainersAndNoOthers(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{}))
	r.serve(webRef, webV2)
	r.serve(stagingRef, webV1)
	other := model.Of("blog", "web", "production")
	r.serve(other, "ghcr.io/x/blog:1")
	r.dk.seed("adopted", "nginx:1", nil, 0)
	if err := r.e.RemoveProject(context.Background(), "shop"); err != nil {
		t.Fatal(err)
	}
	var left []string
	for _, c := range r.dk.cs {
		left = append(left, c.labels[model.LabelProject])
	}
	slices.Sort(left)
	if !slices.Equal(left, []string{"", "blog"}) {
		t.Errorf("containers left: %q", left)
	}
	states, err := r.st.ServiceStates(context.Background(), "")
	if err != nil || len(states) != 1 || states[0].Ref != other {
		t.Errorf("states left: %+v %v", states, err)
	}
}

func TestPruningKeepsTheImagesOfOtherEnvironments(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{webRun: "      keep_images: 1\n"}))
	r.serve(stagingRef, webV1)
	r.serve(webRef, webV2)
	r.succeeded(webRef, webV2)
	wantStatus(t, r.deploy(webRef, Request{Tag: "v3"}), store.StatusSucceeded)
	r.dk.mu.Lock()
	defer r.dk.mu.Unlock()
	if !r.dk.images[webV1] || !r.dk.images[webV3] || r.dk.images[webV2] {
		t.Errorf("images: %v", r.dk.images)
	}
}

func TestSwapWindowsNest(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{}))
	if r.e.SwapOpen(webRef) {
		t.Fatal("open without a deployment")
	}
	r.e.BeginSwap(webRef)
	if r.e.SwapOpen(webRef) {
		t.Error("a window is only open while something holds the service")
	}
	release, ok := r.e.hold(webRef, "test")
	if !ok {
		t.Fatal("hold")
	}
	r.e.BeginSwap(webRef)
	r.e.EndSwap(webRef)
	if !r.e.SwapOpen(webRef) {
		t.Error("the outer window closed with the inner one")
	}
	r.e.EndSwap(webRef)
	if r.e.SwapOpen(webRef) {
		t.Error("still open")
	}
	release()
}

// ---- recovery ---------------------------------------------------------------------------------------------------

// running records a deployment that the agent died in.
func (r *rig) running(ref model.Ref, version, previous string) string {
	r.t.Helper()
	ctx := context.Background()
	id := store.NewID()
	d := store.Deployment{ID: id, Ref: ref, Kind: "container", Version: version, Trigger: "api", CreatedAt: time.Now()}
	if err := r.st.CreateDeployment(ctx, d); err != nil {
		r.t.Fatal(err)
	}
	if err := r.st.StartDeployment(ctx, id, time.Now()); err != nil {
		r.t.Fatal(err)
	}
	if err := r.st.PlanSteps(ctx, id, planned); err != nil {
		r.t.Fatal(err)
	}
	if err := r.st.BeginStep(ctx, id, store.StepActivate, time.Now()); err != nil {
		r.t.Fatal(err)
	}
	if previous != "" {
		if err := r.st.SetPreviousVersion(ctx, id, previous); err != nil {
			r.t.Fatal(err)
		}
	}
	return id
}

func (r *rig) recover() {
	r.t.Helper()
	if err := r.e.Recover(context.Background()); err != nil {
		r.t.Fatal(err)
	}
}

// setState records the state of a service.
func (r *rig) setState(ref model.Ref, version, container string, port int) {
	r.t.Helper()
	st := store.ServiceState{Ref: ref, Kind: "container", Version: version, Container: container, HostPort: port}
	if err := r.st.SetServiceState(context.Background(), st, time.Now()); err != nil {
		r.t.Fatal(err)
	}
}

func TestRecoverRestoresThePreviousWhenTheSwapWasCutShort(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{}))
	id := r.running(workerRef, workerV2, workerV1)
	labels := workerRef.Labels(model.RoleService)
	r.dk.seed("shop-worker.prev", workerV1, labels, 0)
	r.dk.modify("shop-worker.prev", func(c *fakeContainer) { c.running = false })
	nl := workerRef.Labels(model.RoleService)
	nl[model.LabelDeployment] = id
	r.dk.seed("shop-worker", workerV2, nl, 0)
	r.setState(workerRef, workerV1, "shop-worker", 0)

	r.recover()
	d := r.get(id)
	wantStatus(t, d, store.StatusRolledBack)
	if got := r.dk.names(); len(got) != 1 || got[0] != "shop-worker" {
		t.Fatalf("containers: %v", got)
	}
	if c := r.dk.container("shop-worker"); c.image != workerV1 || !c.running {
		t.Errorf("the container: %+v", c)
	}
	if d.ServingVersion != workerV1 {
		t.Errorf("serving %q", d.ServingVersion)
	}
}

func TestRecoverKeepsTheNewVersionOnceItTookOver(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{}))
	id := r.running(workerRef, workerV2, workerV1)
	r.dk.seed("shop-worker.prev", workerV1, workerRef.Labels(model.RoleService), 0)
	r.dk.modify("shop-worker.prev", func(c *fakeContainer) { c.running = false })
	r.dk.seed("shop-worker", workerV2, workerRef.Labels(model.RoleService), 0)
	r.setState(workerRef, workerV2, "shop-worker", 0)

	r.recover()
	d := r.get(id)
	wantStatus(t, d, store.StatusSucceeded)
	if got := r.dk.names(); len(got) != 1 || got[0] != "shop-worker" {
		t.Errorf("containers: %v", got)
	}
	if d.ServingVersion != workerV2 {
		t.Errorf("serving %q", d.ServingVersion)
	}
}

func TestRecoverAfterTheTrafficSwitched(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{}))
	old := r.serve(webRef, webV1)
	id := r.running(webRef, webV2, webV1)
	name := "shop-web-" + id
	labels := webRef.Labels(model.RoleService)
	labels[model.LabelDeployment] = id
	c := r.dk.seed(name, webV2, labels, 3000)
	r.setState(webRef, webV2, name, int(c.ports[0].PublicPort))

	r.recover()
	d := r.get(id)
	wantStatus(t, d, store.StatusSucceeded)
	if got := r.dk.names(); len(got) != 1 || got[0] != name {
		t.Errorf("containers: %v (the old one was %s)", got, old)
	}
	if r.px.count() == 0 {
		t.Error("the proxy was not made to match")
	}
}

func TestRecoverBeforeTheTrafficSwitched(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{}))
	old := r.serve(webRef, webV1)
	id := r.running(webRef, webV2, webV1)
	labels := webRef.Labels(model.RoleService)
	labels[model.LabelDeployment] = id
	r.dk.seed("shop-web-"+id, webV2, labels, 3000)
	step := webRef.Labels(model.RoleStep)
	r.dk.seed("shop-web-step-x-1", "ghcr.io/x/tool:1", step, 0)

	r.recover()
	d := r.get(id)
	wantStatus(t, d, store.StatusFailed)
	if got := r.dk.names(); len(got) != 1 || got[0] != old {
		t.Errorf("containers: %v", got)
	}
	if st := r.state(webRef); st.Version != webV1 || st.Container != old {
		t.Errorf("state %+v", st)
	}
	if d.ServingVersion != webV1 {
		t.Errorf("serving %q", d.ServingVersion)
	}
}

func TestRecoverRemovesOrphansOfOtherNames(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{}))
	keep := r.serve(webRef, webV1)
	r.dk.seed("shop-web-0123456789abcdef", webV2, webRef.Labels(model.RoleService), 3000)
	// a container that is not the agent's, whatever it is called
	r.dk.seed("shop-web-ffffffffffffffff", "other:1", map[string]string{}, 0)

	r.recover()
	got := r.dk.names()
	if !slices.Equal(got, []string{keep, "shop-web-ffffffffffffffff"}) && !slices.Equal(got, []string{"shop-web-ffffffffffffffff", keep}) {
		t.Errorf("containers: %v", got)
	}
}

func TestRecoverAdoptsTheRunningContainerWhenTheStateIsLost(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{}))
	c := r.dk.seed("shop-web-0123456789abcdef", webV1, webRef.Labels(model.RoleService), 3000)
	r.dk.seed("shop-web-fedcba9876543210", webV2, webRef.Labels(model.RoleService), 3000)
	r.dk.modify("shop-web-0123456789abcdef", func(c *fakeContainer) { c.created = 99 })

	r.recover()
	st := r.state(webRef)
	if st.Container != "shop-web-0123456789abcdef" || st.Version != webV1 || st.HostPort != int(c.ports[0].PublicPort) {
		t.Errorf("state %+v", st)
	}
	if len(r.dk.names()) != 2 {
		t.Errorf("a running container was removed: %v", r.dk.names())
	}
}

func TestRecoverEndsADeploymentOfAServiceThatIsGone(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{}))
	id := r.running(model.Of("shop", "gone", "production"), "x:1", "")
	r.recover()
	d := r.get(id)
	wantStatus(t, d, store.StatusFailed)
	if !strings.Contains(d.Error, "not configured") {
		t.Errorf("error %q", d.Error)
	}
}

func TestRecoverResumesWhatWaitedForItsTurn(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{stagingExtra: "    gate: manual\n"}))
	ctx := context.Background()
	id := store.NewID()
	if err := r.st.CreateDeployment(ctx, store.Deployment{ID: id, Ref: webRef, Kind: "container", Version: webV1, Trigger: "api", CreatedAt: time.Now()}); err != nil {
		t.Fatal(err)
	}
	if err := r.st.SetWaiting(ctx, id, store.WaitSlot); err != nil {
		t.Fatal(err)
	}
	gated := store.NewID()
	if err := r.st.CreateDeployment(ctx, store.Deployment{ID: gated, Ref: stagingRef, Kind: "container", Version: webV1, Trigger: "api", CreatedAt: time.Now()}); err != nil {
		t.Fatal(err)
	}
	if err := r.st.RequestApproval(ctx, gated, model.Approvals{Needed: 1, Self: true}, time.Now()); err != nil {
		t.Fatal(err)
	}

	r.recover()
	wantStatus(t, r.await(id), store.StatusSucceeded)
	if d := r.get(gated); d.Status != store.StatusPending || d.WaitingFor != store.WaitApproval {
		t.Errorf("the gated deployment is %s waiting for %q", d.Status, d.WaitingFor)
	}
	if err := r.e.Approve(ctx, gated, "me"); err != nil {
		t.Fatal(err)
	}
	wantStatus(t, r.await(gated), store.StatusSucceeded)
}

func TestStartStopRestartAService(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{}))
	name := r.serve(workerRef, workerV1)
	ctx := context.Background()
	if err := r.e.StopService(ctx, workerRef); err != nil {
		t.Fatal(err)
	}
	if r.dk.container(name).running {
		t.Error("not stopped")
	}
	if err := r.e.StartService(ctx, workerRef); err != nil {
		t.Fatal(err)
	}
	if !r.dk.container(name).running {
		t.Error("not started")
	}
	if err := r.e.RestartService(ctx, workerRef); err != nil {
		t.Fatal(err)
	}
	if r.dk.called("stop "+name) != 2 || r.dk.called("start "+name) != 2 {
		t.Errorf("calls: %v", r.dk.calls)
	}
	release, ok := r.e.hold(workerRef, "test")
	if !ok {
		t.Fatal("hold")
	}
	defer release()
	if err := r.e.RestartService(ctx, workerRef); !errors.Is(err, ErrBusy) {
		t.Errorf("while the service is held: %v", err)
	}
}
