package deploy

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/proxy"
	"github.com/0x2u/keelson/agent/internal/store"
)

// replicated is webProject with n replicas in production.
func replicated(n int) string {
	return strings.Replace(webProject, "    run:\n", fmt.Sprintf("    replicas: %d\n    run:\n", n), 1)
}

// upstream is what the proxy was last told of the production host.
func (r *rig) upstream() proxy.Upstream {
	r.t.Helper()
	r.px.mu.Lock()
	defer r.px.mu.Unlock()
	for _, v := range r.px.applied[len(r.px.applied)-1].Vhosts {
		if slices.Contains(v.Hosts, "shop.example.com") {
			return v.Rules[0].Handler.(proxy.Upstream)
		}
	}
	r.t.Fatal("the host has no route")
	return proxy.Upstream{}
}

func upstreams(u proxy.Upstream) int { return len(u.More) + 1 }

// servingReplicas makes a version serve with n replicas, as an earlier deployment left them, and returns their names.
func (r *rig) servingReplicas(ref model.Ref, version string, n int) []string {
	r.t.Helper()
	id := store.NewID()
	labels := ref.Labels(model.RoleService)
	labels[model.LabelDeployment] = id
	names := replicaNames(ref.Base()+"-"+id, n)
	st := store.ServiceState{Ref: ref, Kind: "container", Version: version}
	for i, name := range names {
		port := int(r.dk.seed(name, version, labels, 3000).ports[0].PublicPort)
		if i == 0 {
			st.Container, st.HostPort = name, port
			continue
		}
		st.Others = append(st.Others, store.Replica{Container: name, HostPort: port})
	}
	if err := r.st.SetServiceState(context.Background(), st, time.Now()); err != nil {
		r.t.Fatal(err)
	}
	return names
}

func TestADeploymentReplacesAllTheReplicasTogether(t *testing.T) {
	r := newRig(t, replicated(3))
	old := r.servingReplicas(webRef, "ghcr.io/x/web:1", 2)
	d := r.deploy(webRef, Request{Tag: "2"})
	if d.Status != store.StatusSucceeded {
		t.Fatalf("%s: %s", d.Status, d.Error)
	}
	want := replicaNames(webRef.Base()+"-"+d.ID, 3)
	if got := r.dk.names(); !slices.Equal(got, want) {
		t.Errorf("containers %v, want %v (and none of %v)", got, want, old)
	}
	if got := containerNames(r.state(webRef)); !slices.Equal(got, want) {
		t.Errorf("the state names %v", got)
	}
	up := r.upstream()
	if upstreams(up) != 3 || up.Balance != model.BalanceLeastConn || up.Previous != "" {
		t.Errorf("the proxy serves %+v", up)
	}
	for _, rep := range r.state(webRef).Replicas() {
		if !slices.Contains(append([]string{up.Address}, up.More...), loopback(rep.HostPort)) {
			t.Errorf("the proxy does not know %+v", rep)
		}
	}
}

func TestAVersionOfWhichOneReplicaFailsNeverServes(t *testing.T) {
	r := newRig(t, replicated(3))
	old := r.servingReplicas(webRef, "ghcr.io/x/web:1", 3)
	r.dk.onStart = func(c *fakeContainer) {
		c.logs = []string{"hello from " + c.name}
		if strings.HasSuffix(c.name, "-3") {
			c.running, c.exitCode = false, 7
		}
	}
	d := r.deploy(webRef, Request{Tag: "2"})
	third := webRef.Base() + "-" + d.ID + "-3"
	if d.Status != store.StatusFailed || !strings.Contains(d.Error, third) || !strings.Contains(d.Error, "code 7") {
		t.Fatalf("%s: %s", d.Status, d.Error)
	}
	if !hasEvent(r.events(d.ID), "hello from "+third) {
		t.Error("the output kept is not that of the replica that failed")
	}
	if got := r.dk.names(); !slices.Equal(got, sorted(old)) {
		t.Errorf("containers %v, want only %v", got, old)
	}
	if r.px.count() > 0 {
		t.Errorf("the proxy moved: %+v", r.upstream())
	}
}

// exactly is how many times a call was made: the name of a replica starts with that of the first.
func (f *fakeDocker) exactly(call string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	n := 0
	for _, c := range f.calls {
		if c == call {
			n++
		}
	}
	return n
}

func sorted(in []string) []string {
	out := slices.Clone(in)
	slices.Sort(out)
	return out
}

func TestAReplicaThatDiesDuringTheSoakBringsAllThePreviousOnesBack(t *testing.T) {
	r := newRig(t, replicated(3))
	old := r.servingReplicas(webRef, "ghcr.io/x/web:1", 3)
	r.dk.onStart = func(c *fakeContainer) {
		if strings.HasSuffix(c.name, "-2") {
			c.crashAfter = 4 // the gate, the port, the switch: it dies while it is watched
		}
	}
	d := r.deploy(webRef, Request{Tag: "2"})
	if d.Status != store.StatusRolledBack {
		t.Fatalf("%s: %s", d.Status, d.Error)
	}
	if got := r.dk.names(); !slices.Equal(got, sorted(old)) {
		t.Errorf("containers %v, want %v", got, old)
	}
	if got := containerNames(r.state(webRef)); !slices.Equal(got, old) {
		t.Errorf("the state names %v, want %v", got, old)
	}
	if upstreams(r.upstream()) != 3 {
		t.Errorf("the proxy serves %+v", r.upstream())
	}
}

func TestACanarySharesTheVisitorsBetweenAllTheReplicasOfBothVersions(t *testing.T) {
	r := newRig(t, strings.Replace(replicated(3), "      soak: 30ms\n", "      soak: 0s\n      canary: {steps: [20], hold: 10ms}\n", 1))
	r.servingReplicas(webRef, "ghcr.io/x/web:1", 2)
	if d := r.deploy(webRef, Request{Tag: "2"}); d.Status != store.StatusSucceeded {
		t.Fatalf("%s: %s", d.Status, d.Error)
	}
	first := r.px.applied[0].Vhosts[0].Rules[0].Handler.(proxy.Upstream)
	if first.Canary == nil || len(first.More) != 1 || len(first.Canary.More) != 2 || first.Canary.Percent != 20 {
		t.Errorf("the canary: %+v %+v", first, first.Canary)
	}
}

func TestAReplicaThatStopsLeavesTheRotationAndTheServiceIsDegraded(t *testing.T) {
	r := newRig(t, replicated(3))
	names := r.servingReplicas(webRef, "ghcr.io/x/web:1", 3)
	ctx := context.Background()
	reconcile := func() {
		t.Helper()
		if err := r.e.Reconcile(ctx); err != nil {
			t.Fatal(err)
		}
	}
	reconcile()
	if upstreams(r.upstream()) != 3 {
		t.Fatalf("%+v", r.upstream())
	}
	r.dk.modify(names[0], func(c *fakeContainer) { c.running, c.exitCode = false, 1 })
	reconcile()
	if up := r.upstream(); upstreams(up) != 2 || up.Address != loopback(r.state(webRef).Others[0].HostPort) {
		t.Errorf("the first replica is stopped, and the proxy serves %+v", up)
	}
	st, err := r.e.StatusOf(ctx, webRef)
	if err != nil || st.State != StateDegraded || !strings.Contains(st.Reason, "Only 2 of its 3 replicas") || st.Replicas[0].State != ReplicaStopped {
		t.Errorf("%+v %v", st, err)
	}
	seen, err := r.e.Observe(ctx)
	if err != nil {
		t.Fatal(err)
	}
	for _, s := range seen {
		if s.Ref == webRef && (!s.Running || s.Health == "unhealthy" || s.Short == "") {
			t.Errorf("two of three replicas serve: the service is short, not down: %+v", s)
		}
	}

	// It comes back on another port, as the engine gives a restarted container.
	r.dk.modify(names[0], func(c *fakeContainer) { c.running = true; c.ports[0].PublicPort = 50001 })
	reconcile()
	if up := r.upstream(); upstreams(up) != 3 || up.Address != "127.0.0.1:50001" {
		t.Errorf("the replica runs again, and the proxy serves %+v", up)
	}

	for _, n := range names {
		r.dk.modify(n, func(c *fakeContainer) { c.running = false })
	}
	reconcile()
	if st, _ := r.e.StatusOf(ctx, webRef); st.State != StateDown {
		t.Errorf("no replica runs, and the service is %s", st.State)
	}
	if got := len(r.state(webRef).Others); got != 2 {
		t.Errorf("the state lost its replicas: %d others", got)
	}
}

func TestAReplicaWhoseProbeFailsTwiceGetsNoMoreVisitorsUnlessAllFail(t *testing.T) {
	doc := strings.Replace(replicated(3), "health: {none: true, stable_after: 0s, timeout: 5s, interval: 1ms}", "health: {path: /health, stable_after: 0s, timeout: 5s, interval: 1ms}", 1)
	r := newRig(t, doc)
	names := r.servingReplicas(webRef, "ghcr.io/x/web:1", 3)
	var sick [3]atomic.Bool
	for i, name := range names {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			if sick[i].Load() {
				w.WriteHeader(500)
			}
		}))
		t.Cleanup(srv.Close)
		r.dk.modify(name, func(c *fakeContainer) {
			c.ports[0].PublicPort = uint16(srv.Listener.Addr().(*net.TCPAddr).Port)
		})
	}
	look := func(want int, when string) {
		t.Helper()
		if err := r.e.Reconcile(context.Background()); err != nil {
			t.Fatal(err)
		}
		if got := upstreams(r.upstream()); got != want {
			t.Errorf("%s: %d replicas get visitors, want %d", when, got, want)
		}
	}
	look(3, "all answer")
	sick[1].Store(true)
	look(3, "one bad answer")
	look(2, "two in a row")
	if st, _ := r.e.StatusOf(context.Background(), webRef); st.State != StateDegraded || st.Replicas[1].State != ReplicaFailing {
		t.Errorf("%+v", st)
	}
	sick[1].Store(false)
	look(3, "it answers again")
	for i := range sick {
		sick[i].Store(true)
	}
	look(3, "all fail once")
	look(3, "all fail: none is better than another")
	if st, _ := r.e.StatusOf(context.Background(), webRef); st.State != StateDegraded || st.Reason != "its health check fails" {
		t.Errorf("%+v", st)
	}
}

func TestARestartKeepsTheOtherReplicasServing(t *testing.T) {
	r := newRig(t, replicated(3))
	names := r.servingReplicas(webRef, "ghcr.io/x/web:1", 3)
	worst := 3
	r.dk.onStart = func(*fakeContainer) {
		running := 0
		for _, c := range r.dk.cs {
			if c.running {
				running++
			}
		}
		worst = min(worst, running-1) // the one that starts did not run a moment ago
		for n := range r.e.px.misses {
			t.Errorf("%s is being restarted, and was blamed for not answering", n)
		}
	}
	if err := r.e.RestartService(context.Background(), webRef); err != nil {
		t.Fatal(err)
	}
	if worst != 2 {
		t.Errorf("at some moment %d replicas ran, want 2", worst)
	}
	for _, n := range names {
		if stops, starts := r.dk.exactly("stop "+n), r.dk.exactly("start "+n); stops != 1 || starts != 1 {
			t.Errorf("%s was stopped %d times and started %d times", n, stops, starts)
		}
	}
	low := 3
	for _, d := range r.px.applied {
		low = min(low, upstreams(d.Vhosts[0].Rules[0].Handler.(proxy.Upstream)))
	}
	if low != 2 || upstreams(r.upstream()) != 3 {
		t.Errorf("during the restart the proxy had %d replicas at least, %d at the end", low, upstreams(r.upstream()))
	}

	// A replica that does not come back stops the restart: the others keep serving.
	r.dk.onStart = func(c *fakeContainer) { c.running, c.exitCode = false, 1 }
	if err := r.e.RestartService(context.Background(), webRef); err == nil || !strings.Contains(err.Error(), names[0]) {
		t.Errorf("a restart that failed says %v", err)
	}
	if r.dk.exactly("stop "+names[1]) != 1 || upstreams(r.upstream()) != 2 {
		t.Errorf("the other replicas were touched, or the proxy serves %+v", r.upstream())
	}
}

func TestStopAndStartActOnEveryReplica(t *testing.T) {
	r := newRig(t, replicated(3))
	names := r.servingReplicas(webRef, "ghcr.io/x/web:1", 3)
	if err := r.e.StopService(context.Background(), webRef); err != nil {
		t.Fatal(err)
	}
	for _, n := range names {
		if r.dk.container(n).running {
			t.Errorf("%s still runs", n)
		}
	}
	r.dk.failOp["start "+names[1]] = errors.New("no such device")
	if err := r.e.StartService(context.Background(), webRef); err == nil || !strings.Contains(err.Error(), names[1]) {
		t.Errorf("a replica that cannot start: %v", err)
	}
	if !r.dk.container(names[0]).running || !r.dk.container(names[2]).running {
		t.Error("one replica that cannot start kept the others down")
	}
}

func TestAStartOfTheAgentKeepsTheReplicasThatServeAndRemovesTheOthers(t *testing.T) {
	r := newRig(t, replicated(3))
	names := r.servingReplicas(webRef, "ghcr.io/x/web:1", 3)
	labels := webRef.Labels(model.RoleService)
	labels[model.LabelDeployment] = "gone"
	for _, n := range replicaNames(webRef.Base()+"-gone", 3) {
		r.dk.seed(n, "ghcr.io/x/web:0", labels, 3000)
	}
	in, err := r.e.instance(context.Background(), webRef)
	if err != nil {
		t.Fatal(err)
	}
	c := newContainerActivator(r.e)
	if err := c.Sweep(context.Background(), in); err != nil {
		t.Fatal(err)
	}
	if got := r.dk.names(); !slices.Equal(got, sorted(names)) {
		t.Errorf("containers %v, want %v", got, names)
	}

	// The database was lost: the replicas that run are adopted together.
	if err := r.st.DeleteServiceState(context.Background(), webRef); err != nil {
		t.Fatal(err)
	}
	if err := c.Sweep(context.Background(), in); err != nil {
		t.Fatal(err)
	}
	if got := containerNames(r.state(webRef)); !slices.Equal(got, names) {
		t.Errorf("adopted %v, want %v", got, names)
	}
}

// A service that had replicas and becomes one that never runs two containers at once: all of them stop first, and all come
// back when the new version fails.
func TestGoingFromReplicasToStopFirst(t *testing.T) {
	stopFirst := strings.Replace(webProject, "      soak: 30ms\n      drain: 0s\n", "      strategy: replace\n      order: stop_first\n", 1)
	stopFirst = strings.Replace(stopFirst, "    run:\n", "    after_activate: [{name: smoke, host: [\"true\"]}]\n    run:\n", 1)
	for _, c := range []struct{ name, step string }{{"it works", ""}, {"a later step fails", "smoke"}} {
		t.Run(c.name, func(t *testing.T) {
			r := newRig(t, stopFirst)
			names := r.servingReplicas(webRef, "ghcr.io/x/web:1", 3)
			most := 0
			r.dk.onStart = func(started *fakeContainer) {
				if started.image != "ghcr.io/x/web:2" {
					return
				}
				for _, c := range r.dk.cs {
					if c.running {
						most++
					}
				}
			}
			if c.step != "" {
				r.sr.fail[c.step] = errors.New("no")
			}
			d := r.deploy(webRef, Request{Tag: "2"})
			if most != 1 {
				t.Errorf("%d containers ran together", most)
			}
			st := r.state(webRef)
			if c.step == "" {
				if d.Status != store.StatusSucceeded || len(r.dk.names()) != 1 || st.Version != "ghcr.io/x/web:2" || len(st.Others) != 0 {
					t.Errorf("%s %s: containers %v, state %+v", d.Status, d.Error, r.dk.names(), st)
				}
				return
			}
			if d.Status != store.StatusRolledBack || st.Version != "ghcr.io/x/web:1" || len(st.Others) != 2 {
				t.Errorf("%s %s: state %s %+v", d.Status, d.Error, st.Version, st.Replicas())
			}
			for _, n := range append([]string{webRef.Base()}, names[1:]...) {
				if ct := r.dk.container(n); ct == nil || !ct.running || ct.image != "ghcr.io/x/web:1" {
					t.Errorf("%s does not run the previous version: %+v", n, ct)
				}
			}
		})
	}
}
