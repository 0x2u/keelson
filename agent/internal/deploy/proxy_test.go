package deploy

import (
	"context"
	"reflect"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/proxy"
)

// certServer is a server that serves a certificate of its own.
const certServer = `schema: 2
server: node-a
platform:
  proxy:
    certificates:
      - {name: origin, cert_file: /etc/keelson/origin.crt, key_file: /etc/keelson/origin.key}
`

// inspectingProxy is a proxy that describes what it is given, says what it serves in sync or not, and can be made to
// forget its configuration.
type inspectingProxy struct {
	*fakeProxy
	drifted atomic.Bool
}

func (p *inspectingProxy) Drifted(context.Context, proxy.Desired) bool { return p.drifted.Load() }

func (p *inspectingProxy) Inspect(_ context.Context, d proxy.Desired) proxy.Inspection {
	inSync := !p.drifted.Load()
	cfg := `{"tls": {"certificates": {"load_files": [{"certificate": "/etc/keelson/origin.crt", "key": "/etc/keelson/origin.key"}]}}}`
	return proxy.Inspection{Where: "http://127.0.0.1:2019", Routes: proxy.Describe(d), Generated: "[]", Config: cfg, InSync: &inSync}
}

func (p *inspectingProxy) lastApplied() proxy.Desired {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.applied[len(p.applied)-1]
}

// proxyRig is a rig whose proxy can be inspected and whose server has a certificate.
func proxyRig(t *testing.T, project string) (*rig, *inspectingProxy) {
	t.Helper()
	r := newRig(t, project)
	srv, is := model.ParseServer([]byte(certServer), "server.yaml")
	if srv == nil {
		t.Fatalf("server: %v", is)
	}
	r.e.cfg.Store(&model.Config{Server: srv, Projects: r.cfg.Projects})
	ip := &inspectingProxy{fakeProxy: r.px}
	r.e.SetProxy(ip)
	return r, ip
}

func TestReconcileAppliesWhatChangedAndNothingElse(t *testing.T) {
	r, ip := proxyRig(t, webProject)
	name := r.serve(webRef, webV1)
	ctx := context.Background()
	if err := r.e.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if n := ip.count(); n != 1 {
		t.Fatalf("applied %d times", n)
	}
	first := upstreamsOf(ip.lastApplied())
	if len(first) != 1 || first[0].Address != "127.0.0.1:"+strconv.Itoa(r.state(webRef).HostPort) {
		t.Fatalf("upstreams %+v", first)
	}
	if err := r.e.Reconcile(ctx); err != nil || ip.count() != 1 {
		t.Errorf("nothing changed, yet the proxy was applied again: %v", err)
	}

	// The engine gave the restarted container another port: the state and the proxy follow it.
	r.dk.modify(name, func(c *fakeContainer) { c.ports = []docker.Port{{PrivatePort: 3000, PublicPort: 49999, Type: "tcp"}} })
	if err := r.e.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if got := upstreamsOf(ip.lastApplied()); got[0].Address != "127.0.0.1:49999" || r.state(webRef).HostPort != 49999 {
		t.Errorf("upstreams %+v, state port %d", got, r.state(webRef).HostPort)
	}

	// One that is being replaced in place keeps its route while it is stopped: the proxy holds the requests.
	r.dk.modify(name, func(c *fakeContainer) { c.running = false })
	r.e.mu.Lock()
	r.e.slots[webRef] = &slot{running: "d1"}
	r.e.mu.Unlock()
	r.e.BeginSwap(webRef)
	if err := r.e.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if got := upstreamsOf(ip.lastApplied()); len(got) != 1 {
		t.Errorf("the service being replaced lost its route: %+v", got)
	}
	r.e.EndSwap(webRef)

	// A container that does not run has no upstream: the vhost has nothing to answer with.
	if err := r.e.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if got := upstreamsOf(ip.lastApplied()); len(got) != 0 {
		t.Errorf("a stopped container still has an upstream: %+v", got)
	}
}

// driftEvents is how many times the operator was told the proxy lost its configuration.
func driftEvents(r *rig) int {
	n := 0
	for _, typ := range r.em.types() {
		if typ == "proxy.drifted" {
			n++
		}
	}
	return n
}

func TestReconcileDoesNothingWithoutAProxy(t *testing.T) {
	r := newRig(t, webProject)
	r.e.SetProxy(nil)
	if err := r.e.Reconcile(context.Background()); err != nil {
		t.Fatal(err)
	}
	if v, err := r.e.View(context.Background()); v != nil || err != nil {
		t.Errorf("a view of no proxy: %v %v", v, err)
	}
}

// A proxy that is given to an engine that had none (the server file gained platform.proxy) is loaded with the routes at the
// next reconcile, even when the engine had applied the very same routes to the proxy it had before.
func TestAProxyGivenToTheEngineLaterGetsTheRoutesAtTheNextReconcile(t *testing.T) {
	r := newRig(t, webProject)
	r.serve(webRef, webV1)
	ctx := context.Background()
	if err := r.e.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	first := r.px.count()
	r.e.SetProxy(nil)
	if err := r.e.Reconcile(ctx); err != nil || r.px.count() != first {
		t.Fatalf("a proxy that was taken away is not applied to: %v %d/%d", err, r.px.count(), first)
	}

	later := &fakeProxy{}
	r.e.SetProxy(later)
	if err := r.e.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if later.count() != 1 || r.px.count() != first {
		t.Errorf("the new proxy must be loaded once and the old one left alone: %d, %d/%d", later.count(), r.px.count(), first)
	}
	if v, err := r.e.View(ctx); v == nil || err != nil {
		t.Errorf("the engine must describe the proxy it drives: %v %v", v, err)
	}
}

func TestReconcilePutsBackWhatTheProxyLostAndSaysSoOncePerHour(t *testing.T) {
	r, ip := proxyRig(t, webProject)
	r.serve(webRef, webV1)
	ctx := context.Background()
	if err := r.e.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if driftEvents(r) != 0 {
		t.Fatal("the first apply of the process is not a drift")
	}

	ip.drifted.Store(true)
	if err := r.e.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if ip.count() != 2 || driftEvents(r) != 1 {
		t.Fatalf("applied %d times, %d drift events", ip.count(), driftEvents(r))
	}
	// It keeps losing it: put back every time, said once.
	if err := r.e.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if ip.count() != 3 || driftEvents(r) != 1 {
		t.Errorf("applied %d times, %d drift events", ip.count(), driftEvents(r))
	}
	// An hour later it is said again.
	now := r.e.now()
	r.e.now = func() time.Time { return now.Add(2 * time.Hour) }
	if err := r.e.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if driftEvents(r) != 2 {
		t.Errorf("%d drift events", driftEvents(r))
	}
	// Back in sync: nothing more.
	ip.drifted.Store(false)
	n := ip.count()
	if err := r.e.Reconcile(ctx); err != nil || ip.count() != n {
		t.Errorf("a proxy in sync was applied: %v", err)
	}
}

// liveProxy is a proxy whose live configuration is what was applied to it last, so that Drifted compares that with what it
// is given, as Caddy's does.
type liveProxy struct{ *fakeProxy }

func (p *liveProxy) Drifted(_ context.Context, d proxy.Desired) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return len(p.applied) > 0 && !reflect.DeepEqual(p.applied[len(p.applied)-1], d)
}

func (p *liveProxy) Inspect(context.Context, proxy.Desired) proxy.Inspection {
	return proxy.Inspection{}
}

// A change of the file is applied as a change, not reported as a drift; and the container that serves keeps its route
// until the next deployment, even when the file now names another port (in production: a site moved off the host network).
func TestAChangedFileIsNoDriftAndTheServingContainerKeepsItsRoute(t *testing.T) {
	r := newRig(t, webProject)
	lp := &liveProxy{fakeProxy: r.px}
	r.e.SetProxy(lp)
	r.serve(webRef, webV1)
	ctx := context.Background()
	if err := r.e.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	before := upstreamsOf(lp.applied[len(lp.applied)-1])

	moved := loadConfig(t, strings.Replace(webProject, "      port: 3000\n", "      port: 8080\n", 1))
	r.e.cfg.Store(&model.Config{Server: r.e.config().Server, Projects: moved.Projects})
	if err := r.e.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if driftEvents(r) != 0 {
		t.Error("a change of the file was reported as a drift of the proxy")
	}
	after := upstreamsOf(lp.applied[len(lp.applied)-1])
	if len(before) != 1 || len(after) != 1 || after[0].Address != before[0].Address {
		t.Fatalf("the serving container lost its route: before %+v, after %+v", before, after)
	}
}

func TestViewShowsEveryRuleWithWhatServesBehindIt(t *testing.T) {
	doc := strings.Replace(webProject, "routes: [{host: shop.example.com, to: web}]", "routes: [{host: shop.example.com, to: web, tls: {certificate: origin}}]", 1)
	r, _ := proxyRig(t, doc)
	name := r.serve(webRef, "ghcr.io/x/web:"+strings.Repeat("a", 40))
	r.succeeded(webRef, "x")
	ctx := context.Background()
	if err := r.e.setCanary(ctx, webRef, proxy.Canary{Upstream: "127.0.0.1:9", Percent: 30, Key: "k"}); err != nil {
		t.Fatal(err)
	}
	view, err := r.e.View(ctx)
	if err != nil || view == nil {
		t.Fatalf("view: %v %v", view, err)
	}
	var prod *RouteView
	for i := range view.Routes {
		if view.Routes[i].Hosts[0] == "shop.example.com" {
			prod = &view.Routes[i]
		}
	}
	if prod == nil {
		t.Fatalf("routes: %+v", view.Routes)
	}
	if prod.Service != webRef || prod.Kind != proxy.KindUpstream || prod.Version != "ghcr.io/x/web:"+strings.Repeat("a", 40) ||
		prod.Label != strings.Repeat("a", 7) || prod.Container != name || !prod.Running || prod.Canary != 30 {
		t.Errorf("production route: %+v", prod)
	}
	if view.InSync == nil || !*view.InSync {
		t.Error("in_sync was lost")
	}
	if strings.Contains(view.Config, "origin.key") || !strings.Contains(view.Config, `"origin"`) {
		t.Errorf("the key path was not replaced by the certificate name: %s", view.Config)
	}
	if !strings.Contains(view.Config, "/etc/keelson/origin.crt") {
		t.Errorf("only the private key is redacted: %s", view.Config)
	}

	r.dk.modify(name, func(c *fakeContainer) { c.running = false })
	if view, _ = r.e.View(ctx); view.Routes[0].Running && view.Routes[1].Running {
		t.Error("a stopped container is shown as running")
	}
}

func TestViewListsTheServicesAnswerlessRoutesTargets(t *testing.T) {
	r, _ := proxyRig(t, webProject)
	r.serve(webRef, webV1)
	view, err := r.e.View(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(view.Unrouted) != 1 || view.Unrouted[0].Service != stagingRef || view.Unrouted[0].Reason != "never deployed" ||
		view.Unrouted[0].Hosts[0] != "staging.shop.example.com" {
		t.Errorf("unrouted: %+v", view.Unrouted)
	}
}

func TestAnEnvironmentThatLeavesKeepsItsRoutesOutUntilItIsGone(t *testing.T) {
	r, ip := proxyRig(t, webProject)
	r.serve(webRef, webV1)
	r.serve(stagingRef, webV1)
	ctx := context.Background()
	if err := r.e.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if len(ip.lastApplied().Vhosts) != 2 {
		t.Fatal("two hosts expected")
	}

	done, err := r.e.leaveRoutes(ctx, "shop", "staging")
	if err != nil {
		t.Fatal(err)
	}
	hosts := func() []string {
		var out []string
		for _, v := range ip.lastApplied().Vhosts {
			out = append(out, v.Hosts...)
		}
		return out
	}
	if got := hosts(); len(got) != 1 || got[0] != "shop.example.com" {
		t.Errorf("hosts after leaving: %v", got)
	}
	if err := r.e.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if got := hosts(); len(got) != 1 {
		t.Errorf("the reconciler brought a leaving environment back: %v", got)
	}
	done()
	if err := r.e.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if got := hosts(); len(got) != 2 {
		t.Errorf("an environment that stayed was not served again: %v", got)
	}
}

func TestLeavingFailsWhenTheProxyRefusesAndChangesNothing(t *testing.T) {
	r, ip := proxyRig(t, webProject)
	r.serve(stagingRef, webV1)
	ip.err = context.DeadlineExceeded
	if _, err := r.e.leaveRoutes(context.Background(), "shop", "staging"); err == nil {
		t.Fatal("a refusing proxy was not reported")
	}
	ip.err = nil
	if err := r.e.Reconcile(context.Background()); err != nil {
		t.Fatal(err)
	}
	if len(ip.lastApplied().Vhosts) != 1 {
		t.Error("the environment is not served after a refused leave")
	}
}

// A project file taken away while its services keep a state (the operator deleted the file, or the agent restarts on a
// server whose file moved): the agent must come up, and keep the state until the service is removed on purpose.
func TestReconcileSurvivesTheStateOfAServiceThatNoFileDeclaresAnymore(t *testing.T) {
	r, _ := proxyRig(t, webProject)
	r.setState(model.Of("shop", "gone", "production"), "x:1", "gone-container", 3000)
	if err := r.e.Reconcile(context.Background()); err != nil {
		t.Fatal(err)
	}
	states, err := r.st.ServiceStates(context.Background(), "")
	if err != nil {
		t.Fatal(err)
	}
	for _, s := range states {
		if s.Ref.Service == "gone" {
			return
		}
	}
	t.Error("the state of the undeclared service was dropped")
}

// A project that only routes (the dashboard sitting behind the proxy, a redirect) deploys nothing, and its hosts are served.
func TestAProjectThatOnlyRoutesIsServed(t *testing.T) {
	r, ip := proxyRig(t, `schema: 2
project: edge
routes:
  - {host: tools.example.com, upstream: "http://127.0.0.1:9000"}
  - {host: www.tools.example.com, redirect: {to: "https://tools.example.com{uri}", code: 301}}
`)
	if err := r.e.Reconcile(context.Background()); err != nil {
		t.Fatal(err)
	}
	vhosts := ip.lastApplied().Vhosts
	if len(vhosts) != 2 {
		t.Fatalf("%d vhosts, want 2 (the upstream and the redirect): %+v", len(vhosts), vhosts)
	}
	var proxied, redirected bool
	for _, v := range vhosts {
		switch h := v.Rules[0].Handler.(type) {
		case proxy.Proxy:
			proxied = h.URL == "http://127.0.0.1:9000"
		case proxy.Redirect:
			redirected = h.Code == 301
		}
	}
	if !proxied || !redirected {
		t.Errorf("proxied=%v redirected=%v: %+v", proxied, redirected, vhosts)
	}
}
