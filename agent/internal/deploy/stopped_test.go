package deploy

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/proxy"
	"github.com/0x2u/keelson/agent/internal/store"
)

// stoppedProduction is webProject with its production environment stopped by the file.
var stoppedProduction = strings.Replace(webProject, "production: {server: node-a}", "production: {server: node-a, enabled: false}", 1)

// isUp says whether a container exists and runs.
func (r *rig) isUp(name string) bool {
	c := r.dk.container(name)
	return c != nil && c.running
}

func TestEnforceStoppedStopsWhatRunsAndRemovesNothing(t *testing.T) {
	r := newRig(t, stoppedProduction)
	name := r.serve(webRef, webV1)
	staging := r.serve(stagingRef, webV1)
	step := "shop-web-step-1"
	r.dk.seed(step, "busybox", webRef.Labels(model.RoleStep), 0)
	other := r.dk.seed("elsewhere", "redis:7", model.Of("shop", "cache", "production").Labels(model.RoleService), 0).name

	if err := r.e.EnforceStopped(context.Background()); err != nil {
		t.Fatal(err)
	}
	if c := r.dk.container(name); c == nil || c.running {
		t.Errorf("the container of the stopped service: %+v", c)
	}
	if !r.isUp(staging) || !r.isUp(step) || !r.isUp(other) {
		t.Error("a container that is not the stopped service's was stopped")
	}
	if r.dk.called("remove") != 0 {
		t.Errorf("a container was removed: %v", r.dk.calls)
	}

	// Whatever starts it again (a person, a restart policy) is undone at the next look, and a stopped one costs nothing.
	stops := r.dk.called("stop")
	if err := r.e.EnforceStopped(context.Background()); err != nil || r.dk.called("stop") != stops {
		t.Errorf("a container already stopped was stopped again: %v", err)
	}
	r.dk.modify(name, func(c *fakeContainer) { c.running = true })
	if err := r.e.EnforceStopped(context.Background()); err != nil {
		t.Fatal(err)
	}
	if r.isUp(name) {
		t.Error("a container started behind the file's back kept running")
	}
}

func TestEnforceStoppedLeavesAServiceThatIsBeingActedOn(t *testing.T) {
	r := newRig(t, stoppedProduction)
	name := r.serve(webRef, webV1)
	release, ok := r.e.hold(webRef, "test")
	if !ok {
		t.Fatal("held already")
	}
	err := r.e.EnforceStopped(context.Background())
	release()
	if err != nil || !r.isUp(name) {
		t.Errorf("a held service was fought with: %v", err)
	}
	if err := r.e.EnforceStopped(context.Background()); err != nil || r.isUp(name) {
		t.Errorf("the next look did not stop it: %v", err)
	}
}

func TestEnforceStoppedReportsWhatItCouldNotStopAndGoesOn(t *testing.T) {
	r := newRig(t, strings.Replace(webProject, "    image: ghcr.io/x/web\n", "    image: ghcr.io/x/web\n    enabled: false\n", 1))
	a := r.serve(webRef, webV1)
	b := r.serve(stagingRef, webV1)
	r.dk.failOp["stop "+a] = errors.New("engine busy")
	err := r.e.EnforceStopped(context.Background())
	if err == nil || !strings.Contains(err.Error(), "engine busy") {
		t.Fatalf("error %v", err)
	}
	if r.isUp(b) {
		t.Error("one failure stopped the others from being enforced")
	}
}

func TestAStoppedServiceIsNotDeployed(t *testing.T) {
	r := newRig(t, stoppedProduction)
	_, _, err := r.e.Deploy(context.Background(), webRef, Request{Tag: "v2"})
	var se *StoppedError
	if !errors.As(err, &se) || se.Ref != webRef {
		t.Fatalf("error %v", err)
	}
	page, _ := r.st.ListDeployments(context.Background(), store.DeploymentFilter{Project: "shop"}, "", 10)
	if len(page.Items) != 0 {
		t.Errorf("a deployment was recorded: %+v", page.Items)
	}
}

func TestTheRoutesOfAStoppedServiceAnswerDownAndItIsNoOutage(t *testing.T) {
	r := newRig(t, stoppedProduction)
	r.serve(webRef, webV1)
	r.serve(stagingRef, webV1)
	if err := r.e.EnforceStopped(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := r.e.Reconcile(context.Background()); err != nil {
		t.Fatal(err)
	}
	r.px.mu.Lock()
	last := r.px.applied[len(r.px.applied)-1]
	r.px.mu.Unlock()
	kinds := map[string]string{}
	for _, v := range last.Vhosts {
		switch v.Rules[0].Handler.(type) {
		case proxy.Down:
			kinds[v.Hosts[0]] = "down"
		case proxy.Upstream:
			kinds[v.Hosts[0]] = "upstream"
		}
	}
	if kinds["shop.example.com"] != "down" || kinds["staging.shop.example.com"] != "upstream" {
		t.Errorf("handlers by host: %v", kinds)
	}
	st := r.wantState(webRef, StateStopped)
	if !strings.Contains(st.Reason, "enabled: false") {
		t.Errorf("reason %q", st.Reason)
	}
}

func TestTheReconcilerStopsWhatTheFileStops(t *testing.T) {
	r := newRig(t, stoppedProduction)
	name := r.serve(webRef, webV1)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		r.e.RunReconciler(ctx, 5*time.Millisecond)
		close(done)
	}()
	waitFor(t, "the container is stopped", func() bool { return !r.isUp(name) })
	cancel()
	<-done
}

func TestReloadStopsWhatTheNewFilesStop(t *testing.T) {
	r := newRig(t, webProject)
	name := r.serve(webRef, webV1)
	r.e.Reload(loadConfig(t, stoppedProduction))
	waitFor(t, "the container is stopped", func() bool { return !r.isUp(name) })
	waitFor(t, "the proxy answers down", func() bool {
		r.px.mu.Lock()
		defer r.px.mu.Unlock()
		if len(r.px.applied) == 0 {
			return false
		}
		for _, v := range r.px.applied[len(r.px.applied)-1].Vhosts {
			if _, down := v.Rules[0].Handler.(proxy.Down); down {
				return true
			}
		}
		return false
	})
}
