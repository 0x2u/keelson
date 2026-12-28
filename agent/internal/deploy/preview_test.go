package deploy

import (
	"context"
	"errors"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/proxy"
	"github.com/0x2u/keelson/agent/internal/store"
)

// previewTemplate generates an environment per pull request: it keeps one soak, which a preview does not inherit.
const previewTemplate = `  previews:
    from: production
    per: pull_request
    ttl: 1h
    max: 2
    routes: [{host: "pr-{pr}.shop.example.com", to: web}]
    services:
      web: {run: {soak: 30ms}}
`

// previewDoc is a project whose production service has a secret variable, a volume and a release step, and a template
// that generates an environment per pull request.
func previewDoc(templateExtra string) string {
	return `schema: 2
project: shop
secrets: [KEY]
environments:
  production: {server: node-a}
` + previewTemplate + templateExtra + `routes: [{host: shop.example.com, to: web}]
resources: {volumes: {data: {}}}
services:
  web:
    kind: container
    image: ghcr.io/x/web
    env: {STRIPE_KEY: sk_live}
    secrets: [KEY]
    run:
      port: 3000
      volumes: ["data:/data"]
      health: {none: true, stable_after: 0s, timeout: 5s, interval: 1ms}
      soak: 30ms
      drain: 0s
`
}

// offsetClock is the real clock moved by hand: the deployments keep their own pace, and a test jumps over the hours.
type offsetClock struct{ offset atomic.Int64 }

func (c *offsetClock) read() time.Time { return time.Now().Add(time.Duration(c.offset.Load())) }

func (c *offsetClock) advance(d time.Duration) { c.offset.Add(int64(d)) }

func prRef(pr string) model.Ref { return model.Of("shop", "web", "pr-"+pr) }

// putPreview creates the environment of a pull request and waits for its deployments.
func (r *rig) putPreview(pr int, tag string) PreviewResult {
	r.t.Helper()
	res, err := r.e.PutPreview(context.Background(), "shop", "previews", pr, Request{Tag: tag})
	if err != nil {
		r.t.Fatalf("PutPreview(%d): %v", pr, err)
	}
	for _, id := range res.DeploymentIDs {
		r.await(id)
	}
	// The deployment is announced before its turn is given back: wait for the turn, or the next operation is refused.
	waitFor(r.t, "the service is idle", func() bool { return !r.e.busyRef(prRef(strconv.Itoa(pr))) })
	return res
}

func (r *rig) hasEnv(name string) bool {
	r.t.Helper()
	_, err := r.st.GetEnvironment(context.Background(), "shop", name)
	if err != nil && !errors.Is(err, store.ErrNotFound) {
		r.t.Fatal(err)
	}
	return err == nil
}

// vhostHosts lists the hosts of the last description the proxy was given.
func (p *fakeProxy) vhostHosts() []string {
	p.mu.Lock()
	defer p.mu.Unlock()
	if len(p.applied) == 0 {
		return nil
	}
	var out []string
	for _, v := range p.applied[len(p.applied)-1].Vhosts {
		out = append(out, v.Hosts...)
	}
	return out
}

func TestPutPreviewCreatesTheEnvironmentWithNothingOfProduction(t *testing.T) {
	r := newRig(t, previewDoc(""))
	res := r.putPreview(5, "v1")

	if res.Env != "pr-5" || res.URL != "https://pr-5.shop.example.com" || len(res.DeploymentIDs) != 1 {
		t.Fatalf("result: %+v", res)
	}
	dep := r.get(res.DeploymentIDs[0])
	wantStatus(t, dep, store.StatusSucceeded)
	if dep.Trigger != TriggerPreview || dep.ChangeID == "" {
		t.Errorf("trigger %q, change %q", dep.Trigger, dep.ChangeID)
	}
	row, err := r.st.GetEnvironment(context.Background(), "shop", "pr-5")
	if err != nil {
		t.Fatal(err)
	}
	if row.Template != "previews" || row.Key != "5" || row.Domain != "pr-5.shop.example.com" || row.Version != "v1" || row.DeploymentID != dep.ID {
		t.Errorf("row: %+v", row)
	}
	if want := row.CreatedAt.Add(time.Hour); row.ExpiresAt.Before(want.Add(-time.Minute)) || row.ExpiresAt.After(want.Add(time.Minute)) {
		t.Errorf("expires at %v, created at %v: want an hour", row.ExpiresAt, row.CreatedAt)
	}
	if !slices.Contains(r.px.vhostHosts(), "pr-5.shop.example.com") {
		t.Errorf("the proxy serves %v", r.px.vhostHosts())
	}

	// Nothing of the environment it copies: not its variables, nor its secrets, nor its volumes.
	c := r.dk.container(r.state(prRef("5")).Container)
	if c == nil {
		t.Fatal("the preview has no container")
	}
	for _, kv := range c.env {
		if strings.HasPrefix(kv, "STRIPE_KEY") || strings.HasPrefix(kv, "KEY=") {
			t.Errorf("the preview was given %s", kv)
		}
	}
}

// databaseProject migrates its managed database before each deployment.
const databaseProject = `schema: 2
project: shop
environments:
  production: {server: node-a}
` + previewTemplate + `routes: [{host: shop.example.com, to: web}]
services:
  db: {kind: database, engine: postgres, managed: true}
  web:
    kind: container
    image: ghcr.io/x/web
    uses: [{database: db, env: DATABASE_URL}]
    before_activate:
      - {name: backup, backup: db}
      - {name: migrate, rehearse: true, run: {command: [migrate]}}
    run: {port: 3000, drain: 0s, health: {none: true, stable_after: 0s, timeout: 5s, interval: 1ms}}
`

func TestAPreviewMigratesItsOwnDatabaseAndTakesItAway(t *testing.T) {
	r := newRig(t, databaseProject)
	dbs, ens := &fakeDatabases{}, &fakeEnsurer{}
	r.e.o.Databases = dbs
	r.e.SetDatabaseEnsurer(ens)
	own := model.Of("shop", "db", "pr-5")

	res := r.putPreview(5, "v1")
	wantStatus(t, r.get(res.DeploymentIDs[0]), store.StatusSucceeded)
	if !slices.Equal(ens.refs, []model.Ref{own}) || len(dbs.copies) != 0 {
		t.Errorf("made %v, copied %v", ens.refs, dbs.copies)
	}
	if got := r.ran(); !slices.Equal(got, []string{"migrate shop-db-pr-5"}) {
		t.Errorf("steps: %q", got)
	}
	c := r.dk.container(r.state(prRef("5")).Container)
	if c == nil || !slices.Contains(c.env, "DATABASE_URL=postgresql://u:p@keelson-postgres:5432/shop-db-pr-5") {
		t.Fatalf("the container is given %+v", c)
	}

	// The file no longer has the database: what was made for the preview goes all the same.
	r.e.Reload(loadConfig(t, previewDoc("")))
	if err := r.e.RemovePreview(context.Background(), "shop", "previews", 5); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(ens.dropped, []model.Ref{own}) || r.hasEnv("pr-5") {
		t.Errorf("dropped %v, still there: %v", ens.dropped, r.hasEnv("pr-5"))
	}
}

func TestTheFirstDeploymentMakesTheDatabaseItUses(t *testing.T) {
	r, dbs := newRehearsalRig(t)
	dbs.missing = errors.New("does not exist yet")
	ens := &fakeEnsurer{made: dbs, err: errors.New("no room on the disk")}
	r.e.SetDatabaseEnsurer(ens)
	if d := r.deploy(webRef, Request{Tag: "v1"}); d.Status != store.StatusFailed || !strings.Contains(d.Error, "no room on the disk") {
		t.Fatalf("%s: %s", d.Status, d.Error)
	}
	ens.err, ens.refs = nil, nil
	for range 2 { // the second one finds it
		wantStatus(t, r.deploy(webRef, Request{Tag: "v1"}), store.StatusSucceeded)
	}
	if !slices.Equal(ens.refs, []model.Ref{model.Of("shop", "db", "production")}) {
		t.Errorf("made %v", ens.refs)
	}
}

func TestAPreviewWhoseDatabaseCannotBeDroppedIsTriedAgain(t *testing.T) {
	r := newRig(t, databaseProject)
	r.e.o.Databases = &fakeDatabases{}
	ens := &fakeEnsurer{}
	r.e.SetDatabaseEnsurer(ens)
	r.putPreview(5, "v1")
	ens.failWith(errors.New("docker is away"))
	if err := r.e.RemovePreview(context.Background(), "shop", "previews", 5); err == nil || !strings.Contains(err.Error(), "docker is away") || !r.hasEnv("pr-5") {
		t.Fatalf("%v, still there: %v", err, r.hasEnv("pr-5"))
	}
	ens.failWith(nil)
	if err := r.e.RemovePreview(context.Background(), "shop", "previews", 5); err != nil || r.hasEnv("pr-5") {
		t.Errorf("%v, still there: %v", err, r.hasEnv("pr-5"))
	}
}

func TestPutPreviewRefusesWhatCannotBeAPreview(t *testing.T) {
	r := newRig(t, previewDoc(""))
	ctx := context.Background()
	if _, err := r.e.PutPreview(ctx, "shop", "previews", 0, Request{Tag: "v1"}); !errors.Is(err, ErrInvalidPR) {
		t.Errorf("pull request 0: %v", err)
	}
	if _, err := r.e.PutPreview(ctx, "shop", "production", 3, Request{Tag: "v1"}); !errors.Is(err, ErrNoPreview) {
		t.Errorf("an environment that generates nothing: %v", err)
	}
	if _, err := r.e.PutPreview(ctx, "nope", "previews", 3, Request{Tag: "v1"}); !errors.Is(err, ErrNoPreview) {
		t.Errorf("an unknown project: %v", err)
	}
	if r.hasEnv("pr-3") {
		t.Error("a refused request left an environment behind")
	}

	stopped := newRig(t, previewDoc("    enabled: false\n"))
	_, err := stopped.e.PutPreview(ctx, "shop", "previews", 3, Request{Tag: "v1"})
	var se *StoppedError
	if !errors.As(err, &se) {
		t.Errorf("a stopped template: %v", err)
	}
}

func TestPutPreviewRedeploysAndMovesTheExpiry(t *testing.T) {
	r := newRig(t, previewDoc(""))
	clock := &offsetClock{}
	r.e.now = clock.read
	first := r.putPreview(5, "v1")
	before, _ := r.st.GetEnvironment(context.Background(), "shop", "pr-5")
	clock.advance(10 * time.Minute)
	second := r.putPreview(5, "v2")

	after, err := r.st.GetEnvironment(context.Background(), "shop", "pr-5")
	if err != nil {
		t.Fatal(err)
	}
	if !after.CreatedAt.Equal(before.CreatedAt) || !after.ExpiresAt.After(before.ExpiresAt) || after.Version != "v2" || after.DeploymentID != second.DeploymentIDs[0] {
		t.Errorf("before %+v, after %+v", before, after)
	}
	if first.DeploymentIDs[0] == second.DeploymentIDs[0] {
		t.Error("a redeployment must be a deployment of its own")
	}
	if n, _ := r.st.CountEnvironments(context.Background(), "shop", "previews"); n != 1 {
		t.Errorf("%d environments", n)
	}
	if got := r.state(prRef("5")).Version; got != "ghcr.io/x/web:v2" {
		t.Errorf("serves %s", got)
	}
}

func TestPutPreviewRemovesTheFirstToGoBeyondMax(t *testing.T) {
	r := newRig(t, previewDoc(""))
	r.putPreview(1, "v1")
	r.putPreview(2, "v2")
	oldContainer := r.state(prRef("1")).Container

	res := r.putPreview(3, "v3")
	if !slices.Equal(res.Evicted, []string{"pr-1"}) {
		t.Fatalf("evicted %v, want pr-1: the least recently deployed", res.Evicted)
	}
	if r.hasEnv("pr-1") || !r.hasEnv("pr-2") || !r.hasEnv("pr-3") {
		t.Errorf("environments: pr-1 %v pr-2 %v pr-3 %v", r.hasEnv("pr-1"), r.hasEnv("pr-2"), r.hasEnv("pr-3"))
	}
	if r.dk.container(oldContainer) != nil {
		t.Error("the container of the evicted environment is still there")
	}
	if r.state(prRef("1")).Container != "" {
		t.Error("the state of the evicted environment is still there")
	}
	if slices.Contains(r.px.vhostHosts(), "pr-1.shop.example.com") {
		t.Error("the route of the evicted environment is still served")
	}
	if r.dk.called("rmi ghcr.io/x/web:v1") != 1 || r.dk.called("rmi ghcr.io/x/web:v2") != 0 {
		t.Errorf("images: %v", r.dk.calls)
	}
}

func TestEvictionStartsWithAnEnvironmentWhoseDeploymentFailed(t *testing.T) {
	r := newRig(t, previewDoc(""))
	r.putPreview(1, "v1")
	r.putPreview(2, "v2")
	// pr-1 is the older, but the latest deployment of pr-2 fails: it goes first, and pr-1 keeps serving.
	r.dk.pullErr["ghcr.io/x/web:bad"] = errors.New("manifest unknown")
	res, err := r.e.PutPreview(context.Background(), "shop", "previews", 2, Request{Tag: "bad"})
	if err != nil {
		t.Fatal(err)
	}
	r.await(res.DeploymentIDs[0])
	res = r.putPreview(3, "v3")
	if !slices.Equal(res.Evicted, []string{"pr-2"}) {
		t.Errorf("evicted %v, want pr-2: its latest deployment failed", res.Evicted)
	}
}

func TestPutPreviewIsBusyWhenNoRoomCanBeMade(t *testing.T) {
	r := newRig(t, previewDoc(""))
	r.putPreview(1, "v1")
	r.putPreview(2, "v2")
	for _, pr := range []string{"1", "2"} {
		release, ok := r.e.hold(prRef(pr), "test")
		if !ok {
			t.Fatal("the service is held already")
		}
		defer release()
	}
	_, err := r.e.PutPreview(context.Background(), "shop", "previews", 3, Request{Tag: "v3"})
	if !errors.Is(err, ErrBusy) {
		t.Fatalf("error %v, want ErrBusy", err)
	}
	if r.hasEnv("pr-3") || !r.hasEnv("pr-1") || !r.hasEnv("pr-2") {
		t.Error("a refused request must change nothing")
	}
}

func TestAnEnvironmentWhoseFirstDeploymentFailsIsRemoved(t *testing.T) {
	r := newRig(t, previewDoc(""))
	r.dk.pullErr["ghcr.io/x/web:bad"] = errors.New("manifest unknown")
	res, err := r.e.PutPreview(context.Background(), "shop", "previews", 7, Request{Tag: "bad"})
	if err != nil {
		t.Fatal(err)
	}
	wantStatus(t, store.Deployment{Status: r.await(res.DeploymentIDs[0]).Status}, store.StatusFailed)
	waitFor(t, "the environment is removed", func() bool { return !r.hasEnv("pr-7") })
	if slices.Contains(r.px.vhostHosts(), "pr-7.shop.example.com") {
		t.Error("the route of an environment that never served is still there")
	}
	if dep := r.get(res.DeploymentIDs[0]); dep.Status != store.StatusFailed {
		t.Errorf("the record of the deployment was changed: %s", dep.Status)
	}
}

func TestAnEnvironmentThatServedSurvivesAFailedRedeployment(t *testing.T) {
	r := newRig(t, previewDoc(""))
	r.putPreview(7, "v1")
	r.dk.pullErr["ghcr.io/x/web:bad"] = errors.New("manifest unknown")
	res, err := r.e.PutPreview(context.Background(), "shop", "previews", 7, Request{Tag: "bad"})
	if err != nil {
		t.Fatal(err)
	}
	r.await(res.DeploymentIDs[0])
	time.Sleep(50 * time.Millisecond) // the cleanup, if it were wrong, runs now
	if !r.hasEnv("pr-7") || r.state(prRef("7")).Version != "ghcr.io/x/web:v1" {
		t.Error("an environment that serves was removed by a failed redeployment")
	}
}

func TestRemovePreviewTakesTheRouteFirstAndEverythingAfter(t *testing.T) {
	r := newRig(t, previewDoc(""))
	r.putPreview(5, "v1")
	name := r.state(prRef("5")).Container
	appliedBefore := r.px.count()

	if err := r.e.RemovePreview(context.Background(), "shop", "previews", 5); err != nil {
		t.Fatal(err)
	}
	if r.px.count() <= appliedBefore || slices.Contains(r.px.vhostHosts(), "pr-5.shop.example.com") {
		t.Error("the proxy was not told to stop sending visitors")
	}
	if r.hasEnv("pr-5") || r.dk.container(name) != nil || r.state(prRef("5")).Container != "" {
		t.Error("something of the environment is left")
	}
	if r.dk.called("rmi ghcr.io/x/web:v1") != 1 {
		t.Errorf("its image was not removed: %v", r.dk.calls)
	}
	if err := r.e.RemovePreview(context.Background(), "shop", "previews", 5); err != nil {
		t.Errorf("removing what is not there: %v", err)
	}
	if err := r.e.RemovePreview(context.Background(), "shop", "previews", 0); !errors.Is(err, ErrInvalidPR) {
		t.Errorf("pull request 0: %v", err)
	}
}

func TestRemovePreviewKeepsWhatProductionStillRuns(t *testing.T) {
	r := newRig(t, previewDoc(""))
	r.serve(webRef, "ghcr.io/x/web:v1")
	r.putPreview(5, "v1") // the same image as production's
	if err := r.e.RemovePreview(context.Background(), "shop", "previews", 5); err != nil {
		t.Fatal(err)
	}
	if r.dk.called("rmi ghcr.io/x/web:v1") != 0 {
		t.Error("the image production runs was removed")
	}
	if r.dk.container(r.state(webRef).Container) == nil {
		t.Error("production's container was touched")
	}
}

// The images of a repository are shared: deploying a preview must leave production something to roll back to.
func TestAPreviewKeepsTheImagesProductionCanGoBackTo(t *testing.T) {
	r := newRig(t, previewDoc(""))
	for _, tag := range []string{"v0", "v1", "v2", "v3"} {
		wantStatus(t, r.deploy(webRef, Request{Tag: tag}), store.StatusSucceeded)
	}
	r.putPreview(5, "pr")
	if err := r.e.RemovePreview(context.Background(), "shop", "previews", 5); err != nil {
		t.Fatal(err)
	}
	r.dk.mu.Lock()
	defer r.dk.mu.Unlock()
	if !r.dk.images[webV1] || !r.dk.images[webV2] || !r.dk.images[webV3] {
		t.Errorf("production lost an image it keeps: %v", r.dk.images)
	}
	if r.dk.images["ghcr.io/x/web:v0"] || r.dk.images["ghcr.io/x/web:pr"] {
		t.Errorf("an image nothing keeps is still there: %v", r.dk.images)
	}
}

func TestRemovePreviewRefusesWhileAServiceIsBeingDeployed(t *testing.T) {
	r := newRig(t, previewDoc(""))
	r.putPreview(5, "v1")
	release, ok := r.e.hold(prRef("5"), "test")
	if !ok {
		t.Fatal("held already")
	}
	err := r.e.RemovePreview(context.Background(), "shop", "previews", 5)
	release()
	if !errors.Is(err, ErrBusy) || !r.hasEnv("pr-5") {
		t.Fatalf("error %v, environment present %v", err, r.hasEnv("pr-5"))
	}
	if slices.Contains(r.px.vhostHosts(), "pr-5.shop.example.com") == false {
		t.Error("a refused removal took the route away")
	}
}

type removalLog struct {
	mu   sync.Mutex
	list []PreviewRemoval
}

func (l *removalLog) add(r PreviewRemoval) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.list = append(l.list, r)
}

func (l *removalLog) actions() []string {
	l.mu.Lock()
	defer l.mu.Unlock()
	var out []string
	for _, r := range l.list {
		out = append(out, r.Action+" "+r.Env)
	}
	return out
}

func TestTheSweeperRemovesWhatExpiredAndSaysSo(t *testing.T) {
	r := newRig(t, previewDoc(""))
	clock := &offsetClock{}
	r.e.now = clock.read
	var log removalLog
	r.e.OnPreviewRemoval(log.add)
	r.putPreview(1, "v1")
	clock.advance(30 * time.Minute)
	r.putPreview(2, "v2")

	clock.advance(45 * time.Minute) // pr-1 is 75 minutes old, pr-2 45
	r.e.SweepPreviews(context.Background())
	if r.hasEnv("pr-1") || !r.hasEnv("pr-2") {
		t.Errorf("pr-1 present %v, pr-2 present %v", r.hasEnv("pr-1"), r.hasEnv("pr-2"))
	}
	if got := log.actions(); !slices.Equal(got, []string{"preview.expire pr-1"}) {
		t.Errorf("removals: %v", got)
	}
}

func TestTheSweeperRemovesWhatItsTemplateNoLongerGenerates(t *testing.T) {
	r := newRig(t, previewDoc(""))
	var log removalLog
	r.e.OnPreviewRemoval(log.add)
	r.putPreview(1, "v1")

	without := loadConfig(t, strings.Replace(previewDoc(""), previewTemplate, "", 1))
	r.e.cfg.Store(without)
	r.e.SweepPreviews(context.Background())
	if r.hasEnv("pr-1") {
		t.Error("the environment of a removed template is still there")
	}
	if got := log.actions(); !slices.Equal(got, []string{"preview.remove pr-1"}) {
		t.Errorf("removals: %v", got)
	}
	if r.dk.container(r.state(prRef("1")).Container) != nil {
		t.Error("its container is still there")
	}
}

func TestTheSweeperTrimsWhatExceedsMax(t *testing.T) {
	r := newRig(t, previewDoc(""))
	var log removalLog
	r.e.OnPreviewRemoval(log.add)
	r.putPreview(1, "v1")
	r.putPreview(2, "v2")
	r.putPreview(3, "v3") // evicts pr-1 already
	// A template that now allows one: the sweeper removes the first to go of the two left.
	r.e.cfg.Store(loadConfig(t, strings.Replace(previewDoc(""), "max: 2", "max: 1", 1)))
	log.mu.Lock()
	log.list = nil
	log.mu.Unlock()
	r.e.SweepPreviews(context.Background())
	if got := log.actions(); !slices.Equal(got, []string{"preview.evict pr-2"}) {
		t.Errorf("removals: %v", got)
	}
	if !r.hasEnv("pr-3") {
		t.Error("the newest was removed")
	}
}

func TestRunSweeperEndsWithItsContext(t *testing.T) {
	r := newRig(t, previewDoc(""))
	ctx, cancel := context.WithCancel(context.Background())
	var ended atomic.Bool
	go func() {
		r.e.RunSweeper(ctx)
		ended.Store(true)
	}()
	cancel()
	waitFor(t, "the sweeper ends", ended.Load)
}

func TestPreviewsListsTheEnvironmentsWithTheirStatus(t *testing.T) {
	r := newRig(t, previewDoc(""))
	r.putPreview(1, "v1")
	list, err := r.e.Previews(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 1 || list[0].Env != "pr-1" || list[0].PR != 1 || list[0].Status != PreviewRunning || list[0].URL != "https://pr-1.shop.example.com" {
		t.Fatalf("list: %+v", list)
	}
}

func TestAPreviewRouteReachesItsOwnContainer(t *testing.T) {
	r := newRig(t, previewDoc(""))
	r.putPreview(1, "v1")
	r.putPreview(2, "v2")
	r.px.mu.Lock()
	last := r.px.applied[len(r.px.applied)-1]
	r.px.mu.Unlock()
	hosts := map[string]string{}
	for _, v := range last.Vhosts {
		if up, ok := v.Rules[0].Handler.(proxy.Upstream); ok {
			hosts[v.Hosts[0]] = up.Address
		}
	}
	if len(hosts) != 2 || hosts["pr-1.shop.example.com"] == "" || hosts["pr-1.shop.example.com"] == hosts["pr-2.shop.example.com"] {
		t.Errorf("upstreams by host: %v", hosts)
	}
}

// waitFor polls until cond is true, for as long as a background cleanup may take.
func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out: %s", what)
		}
		time.Sleep(2 * time.Millisecond)
	}
}
