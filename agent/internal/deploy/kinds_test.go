package deploy

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/build"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/proxy"
	"github.com/0x2u/keelson/agent/internal/steps"
	"github.com/0x2u/keelson/agent/internal/store"
)

const sitesProject = `schema: 2
project: site
source: {repo: x/site}
environments:
  production: {server: node-a}
  staging:
    server: node-a
    routes: [{host: staging.example.com, to: web}]
routes: [{host: example.com, to: [ext, web]}]
services:
  web:
    kind: static
    from: ["out/**"]
    keep: 2
    serve: {index: index.html, not_found: 404.html, try_files: ["{path}", "/index.html"], immutable: ["/assets/*"]}
    before_build: [{name: bb, host: [build]}]
  ext:
    kind: files
    keep: 2
    steps: [{name: make, host: [make]}]
    publish: [{target: local, from: ["dist/*"]}]
  cron: {kind: job, host: [true]}
  db: {kind: database, engine: postgres, managed: true}
`

var (
	webProd = model.Of("site", "web", model.EnvProduction)
	webStg  = model.Of("site", "web", "staging")
	extProd = model.Of("site", "ext", model.EnvProduction)
	cronRef = model.Of("site", "cron", model.EnvProduction)
	dbRef   = model.Of("site", "db", model.EnvProduction)
)

// sha returns a full commit hash made of one digit, so that its seven first are told apart by it.
func sha(c string) string { return strings.Repeat(c, 40) }

// fakeWorkspaces makes a workspace with the files a build of a site and the steps of a set of files would leave. Each
// file holds the id of the workspace, so versions differ. noIndex lists the workspaces that lack the index.
type fakeWorkspaces struct {
	root    string
	mu      sync.Mutex
	noIndex bool
}

func (w *fakeWorkspaces) Create(_ context.Context, id string, _ steps.WorkspaceSource) (string, error) {
	dir := filepath.Join(w.root, id)
	w.mu.Lock()
	noIndex := w.noIndex
	w.mu.Unlock()
	files := map[string]string{"out/app.js": id, "out/assets/a.css": id, "dist/ext.xpi": id}
	if !noIndex {
		files["out/index.html"] = id
	}
	for name, body := range files {
		p := filepath.Join(dir, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			return "", err
		}
		if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
			return "", err
		}
	}
	return dir, nil
}

func (w *fakeWorkspaces) Remove(id string) error { return os.RemoveAll(filepath.Join(w.root, id)) }

// siteRig is a rig over the sites project, with a clock that moves one second per reading so that version ids sort in the
// order they were made.
type siteRig struct {
	*rig
	ws *fakeWorkspaces
}

func newSiteRig(t *testing.T) *siteRig {
	r := newRig(t, sitesProject)
	ws := &fakeWorkspaces{root: t.TempDir()}
	r.e.o.Workspaces = ws
	var tick atomic.Int64
	base := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	r.e.now = func() time.Time { return base.Add(time.Duration(tick.Add(1)) * time.Second) }
	return &siteRig{rig: r, ws: ws}
}

func (r *siteRig) versions(ref model.Ref) []string {
	r.t.Helper()
	v, err := steps.Versions(sitesDir(r.e.o.DataDir, ref))
	if err != nil {
		r.t.Fatal(err)
	}
	return v
}

func (r *siteRig) current(ref model.Ref) string {
	r.t.Helper()
	v, err := steps.Current(sitesDir(r.e.o.DataDir, ref))
	if err != nil {
		r.t.Fatal(err)
	}
	return v
}

// ship deploys a commit and requires it to succeed; it returns the version.
func (r *siteRig) ship(ref model.Ref, c string) string {
	r.t.Helper()
	d := r.deploy(ref, siteReq(c))
	wantStatus(r.t, d, store.StatusSucceeded)
	return d.Version
}

// lastDesired is the description the proxy was last given.
func (r *siteRig) lastDesired() proxy.Desired {
	r.t.Helper()
	r.px.mu.Lock()
	defer r.px.mu.Unlock()
	if len(r.px.applied) == 0 {
		r.t.Fatal("the proxy was never applied")
	}
	return r.px.applied[len(r.px.applied)-1]
}

func vhostOf(t *testing.T, d proxy.Desired, host string) proxy.Files {
	t.Helper()
	for _, v := range d.Vhosts {
		for _, h := range v.Hosts {
			if h == host {
				f, ok := v.Rules[0].Handler.(proxy.Files)
				if !ok {
					t.Fatalf("%s is served by %T", host, v.Rules[0].Handler)
				}
				return f
			}
		}
	}
	t.Fatalf("no vhost for %s in %+v", host, d.Vhosts)
	return proxy.Files{}
}

func TestStaticDeploymentPublishesAndSwitchesTheLink(t *testing.T) {
	r := newSiteRig(t)
	v := r.ship(webProd, "a")
	if !versionIDPattern.MatchString(v) || !strings.HasSuffix(v, "-aaaaaaa") {
		t.Fatalf("version %q is not <timestamp>-<sha7>", v)
	}
	if got := r.current(webProd); got != v {
		t.Fatalf("current is %q, want %q", got, v)
	}
	body, err := os.ReadFile(filepath.Join(SiteRoot(r.e.o.DataDir, webProd), "index.html"))
	if err != nil || len(body) == 0 {
		t.Fatalf("the site is not served from current: %v", err)
	}
	if st := r.state(webProd); st.Version != v || st.Kind != "static" {
		t.Fatalf("state %+v", st)
	}
	if ok, _ := r.st.BuiltHere(context.Background(), webProd, v); !ok {
		t.Fatal("the version was not recorded as published here")
	}
	src := vhostOf(t, r.lastDesired(), "example.com").Sources
	if len(src) != 1 || src[0].Root != SiteRoot(r.e.o.DataDir, webProd) || src[0].Index != "index.html" ||
		src[0].NotFound != "404.html" || len(src[0].TryFiles) != 2 || len(src[0].Immutable) != 1 {
		t.Fatalf("sources %+v", src)
	}
	if got := r.sr.ran(); len(got) != 1 || got[0] != "bb" {
		t.Fatalf("steps ran: %v", got)
	}
}

func TestBuildStepFailureLeavesCurrentUntouched(t *testing.T) {
	r := newSiteRig(t)
	v1 := r.ship(webProd, "a")
	r.sr.fail["bb"] = errors.New("compile error")
	d := r.deploy(webProd, siteReq("b"))
	wantStatus(t, d, store.StatusFailed)
	if r.current(webProd) != v1 || len(r.versions(webProd)) != 1 || r.state(webProd).Version != v1 {
		t.Fatalf("a failed build changed what serves: current %s, versions %v", r.current(webProd), r.versions(webProd))
	}
}

func TestMissingIndexRollsBackToThePreviousVersion(t *testing.T) {
	r := newSiteRig(t)
	v1 := r.ship(webProd, "a")
	r.ws.mu.Lock()
	r.ws.noIndex = true
	r.ws.mu.Unlock()
	d := r.deploy(webProd, siteReq("b"))
	wantStatus(t, d, store.StatusRolledBack)
	if r.current(webProd) != v1 || r.state(webProd).Version != v1 {
		t.Fatalf("serving %s, want %s", r.current(webProd), v1)
	}
}

func TestFirstDeploymentWithoutIndexFailsAndNothingServes(t *testing.T) {
	r := newSiteRig(t)
	r.ws.noIndex = true
	d := r.deploy(webProd, siteReq("a"))
	wantStatus(t, d, store.StatusFailed)
}

func TestRollbackPointsTheLinkAtThePreviousVersion(t *testing.T) {
	r := newSiteRig(t)
	r.ship(webProd, "a")
	v2 := r.ship(webProd, "b")
	v3 := r.ship(webProd, "c")
	id, _, err := r.e.Rollback(context.Background(), webProd, "me")
	if err != nil {
		t.Fatal(err)
	}
	d := r.await(id)
	wantStatus(t, d, store.StatusSucceeded)
	if d.Version != v2 || r.current(webProd) != v2 || r.state(webProd).Version != v2 {
		t.Fatalf("rolled back to %s, current %s", d.Version, r.current(webProd))
	}
	if !slicesContain(r.versions(webProd), v3) {
		t.Fatal("a rollback removed the version it left")
	}
}

func slicesContain(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}

func TestKeepPrunesButProtectsCurrentAndPrevious(t *testing.T) {
	r := newSiteRig(t)
	r.ship(webProd, "a")
	r.ship(webProd, "b")
	v3 := r.ship(webProd, "c")
	v4 := r.ship(webProd, "d")
	if got := r.versions(webProd); len(got) != 2 || got[0] != v3 || got[1] != v4 {
		t.Fatalf("keep 2 left %v", got)
	}
	id, _, _ := r.e.Rollback(context.Background(), webProd, "me")
	wantStatus(t, r.await(id), store.StatusSucceeded) // serves v3, v4 is the previous version
	v5 := r.ship(webProd, "e")
	got := r.versions(webProd)
	if !slicesContain(got, v3) || !slicesContain(got, v5) || len(got) != 3 {
		t.Fatalf("after a rollback and a deployment: %v", got)
	}
	if r.current(webProd) != v5 {
		t.Fatalf("current %s", r.current(webProd))
	}
}

func TestPromotionCopiesTheVersionToAnotherEnvironment(t *testing.T) {
	r := newSiteRig(t)
	v := r.ship(webProd, "a")
	id, _, err := r.e.Promote(context.Background(), webProd, "staging", "me")
	if err != nil {
		t.Fatal(err)
	}
	d := r.await(id)
	wantStatus(t, d, store.StatusSucceeded)
	if d.Version != v || r.current(webStg) != v {
		t.Fatalf("staging serves %q, want %q", r.current(webStg), v)
	}
	if ok, _ := r.st.BuiltHere(context.Background(), webStg, v); !ok {
		t.Fatal("the promoted version was not recorded for the target environment")
	}
	if got := r.sr.ran(); len(got) != 1 {
		t.Fatalf("a promotion rebuilt: %v", got)
	}
	// Two environments, two directories: a deployment to production leaves staging alone.
	v2 := r.ship(webProd, "b")
	if r.current(webProd) != v2 || r.current(webStg) != v {
		t.Fatalf("production %s staging %s", r.current(webProd), r.current(webStg))
	}
	d2 := r.lastDesired()
	prod := vhostOf(t, d2, "example.com").Sources
	stg := vhostOf(t, d2, "staging.example.com").Sources
	if prod[len(prod)-1].Root != SiteRoot(r.e.o.DataDir, webProd) || stg[0].Root != SiteRoot(r.e.o.DataDir, webStg) {
		t.Fatalf("roots: %+v / %+v", prod, stg)
	}
}

func TestFilesServiceRunsItsStepsAndPublishesLocally(t *testing.T) {
	r := newSiteRig(t)
	v := r.ship(extProd, "a")
	if got := r.sr.ran(); len(got) != 1 || got[0] != "make" {
		t.Fatalf("steps ran: %v", got)
	}
	req, _ := r.sr.request("make")
	if req.Workspace == "" {
		t.Fatal("the steps of a files service run in the workspace")
	}
	if _, err := os.Stat(filepath.Join(SiteRoot(r.e.o.DataDir, extProd), "ext.xpi")); err != nil {
		t.Fatal(err)
	}
	if r.current(extProd) != v {
		t.Fatalf("current %s", r.current(extProd))
	}
}

func TestRouteListsTheSourcesInOrder(t *testing.T) {
	r := newSiteRig(t)
	r.ship(webProd, "a")
	r.ship(extProd, "b")
	src := vhostOf(t, r.lastDesired(), "example.com").Sources
	if len(src) != 2 || src[0].Root != SiteRoot(r.e.o.DataDir, extProd) || src[1].Root != SiteRoot(r.e.o.DataDir, webProd) {
		t.Fatalf("sources %+v: want [ext, web]", src)
	}
	if src[0].Index != "" || src[1].Index != "index.html" {
		t.Fatalf("serve options belong to the static source only: %+v", src)
	}
}

func TestCrashBetweenPublishAndActivateKeepsThePreviousVersion(t *testing.T) {
	r := newSiteRig(t)
	ctx := context.Background()
	v1 := r.ship(webProd, "a")
	// A deployment published its version and the agent stopped before the link moved.
	crashed := "20990101T000000Z-bbbbbbb"
	ws, _ := r.ws.Create(ctx, "x", steps.WorkspaceSource{})
	if err := steps.PublishVersion(ws, []string{"out/**"}, sitesDir(r.e.o.DataDir, webProd), crashed); err != nil {
		t.Fatal(err)
	}
	dep := r.runningDeployment(webProd, crashed)
	in, _ := r.e.instance(ctx, webProd)
	status, cause := r.e.activators["static"].Recover(ctx, dep, in)
	if status != store.StatusFailed || cause == nil {
		t.Fatalf("recover: %s %v", status, cause)
	}
	if r.current(webProd) != v1 || r.state(webProd).Version != v1 {
		t.Fatal("the previous version stopped serving")
	}
}

func TestCrashAfterTheLinkMovedFinishesTheActivation(t *testing.T) {
	r := newSiteRig(t)
	ctx := context.Background()
	r.ship(webProd, "a")
	crashed := "20990101T000000Z-bbbbbbb"
	ws, _ := r.ws.Create(ctx, "x", steps.WorkspaceSource{})
	dir := sitesDir(r.e.o.DataDir, webProd)
	if err := steps.PublishVersion(ws, []string{"out/**"}, dir, crashed); err != nil {
		t.Fatal(err)
	}
	if err := steps.Activate(dir, crashed); err != nil {
		t.Fatal(err)
	}
	dep := r.runningDeployment(webProd, crashed)
	in, _ := r.e.instance(ctx, webProd)
	status, cause := r.e.activators["static"].Recover(ctx, dep, in)
	if status != store.StatusSucceeded || cause != nil {
		t.Fatalf("recover: %s %v", status, cause)
	}
	if r.state(webProd).Version != crashed {
		t.Fatalf("the state still names %s", r.state(webProd).Version)
	}
}

func (r *siteRig) runningDeployment(ref model.Ref, version string) store.Deployment {
	r.t.Helper()
	ctx := context.Background()
	d := store.Deployment{ID: store.NewID(), Ref: ref, Kind: "static", Version: version, Trigger: "api", CreatedAt: time.Now()}
	if err := r.st.CreateDeployment(ctx, d); err != nil {
		r.t.Fatal(err)
	}
	if err := r.st.StartDeployment(ctx, d.ID, time.Now()); err != nil {
		r.t.Fatal(err)
	}
	return d
}

func TestRemoveDeletesVersionsAndState(t *testing.T) {
	r := newSiteRig(t)
	r.ship(webProd, "a")
	in, _ := r.e.instance(context.Background(), webProd)
	if err := r.e.activators["static"].Remove(context.Background(), in); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(sitesDir(r.e.o.DataDir, webProd)); !os.IsNotExist(err) || r.state(webProd).Version != "" {
		t.Fatal("the service left something behind")
	}
}

func TestResolveRefusesWhatASiteCannotDeploy(t *testing.T) {
	r := newSiteRig(t)
	for _, req := range []Request{{Tag: "v1"}, {Digest: "sha256:" + strings.Repeat("a", 64)}, {}, {Version: "x"}, {SHA: "abc"}} {
		if _, _, err := r.e.Deploy(context.Background(), webProd, req); !errors.Is(err, ErrInvalidTarget) {
			t.Errorf("%+v: %v", req, err)
		}
	}
	if _, _, err := r.e.Deploy(context.Background(), webProd, Request{Version: "20990101T000000Z-bbbbbbb"}); !errors.Is(err, ErrNoVersion) {
		t.Errorf("unknown version: %v", err)
	}
}

type fakeEnsurer struct {
	mu sync.Mutex
	// made is what is no longer missing once a database is made.
	made    *fakeDatabases
	refs    []model.Ref
	dropped []model.Ref
	err     error
}

// failWith changes its answer: the engine may still be looking after a preview meanwhile.
func (f *fakeEnsurer) failWith(err error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.err = err
}

func (f *fakeEnsurer) Drop(_ context.Context, ref model.Ref) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.dropped = append(f.dropped, ref)
	return f.err
}

func (f *fakeEnsurer) Ensure(_ context.Context, ref model.Ref) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.refs = append(f.refs, ref)
	if f.made != nil && f.err == nil {
		f.made.missing = nil
	}
	return f.err
}

func TestJobAndDatabaseAreDeployable(t *testing.T) {
	r := newSiteRig(t)
	ens := &fakeEnsurer{}
	r.e.SetDatabaseEnsurer(ens)
	dj := r.deploy(cronRef, Request{})
	wantStatus(t, dj, store.StatusSucceeded)
	if st := r.state(cronRef); st.Version != dj.Version || st.Kind != "job" {
		t.Fatalf("state %+v", st)
	}
	dd := r.deploy(dbRef, siteReq("c"))
	wantStatus(t, dd, store.StatusSucceeded)
	if len(ens.refs) != 1 || ens.refs[0] != dbRef || r.state(dbRef).Version != dd.Version {
		t.Fatalf("ensured %v, state %+v", ens.refs, r.state(dbRef))
	}
	// Going back to a version of a job.
	dj2 := r.deploy(cronRef, Request{})
	wantStatus(t, dj2, store.StatusSucceeded)
	id, _, err := r.e.Rollback(context.Background(), cronRef, "me")
	if err != nil {
		t.Fatal(err)
	}
	if d := r.await(id); d.Version != dj.Version {
		t.Fatalf("rolled back to %s, want %s", d.Version, dj.Version)
	}
}

const builtJobProject = `schema: 2
project: shop
source: {repo: x/site}
environments:
  production: {server: node-a}
  staging: {server: node-a}
services:
  report:
    kind: job
    schedule: "@daily"
    build: {preset: python, start: python report.py}
    on: {push: {branches: [main]}}
`

// A job built from the source is deployed like a container that never starts: its image is built, becomes the version in
// force, can be promoted and rolled back to, and the old ones go.
func TestABuiltJobIsBuiltKeptAndPromoted(t *testing.T) {
	r := newRig(t, builtJobProject)
	r.e.o.Workspaces = &fakeWorkspaces{root: t.TempDir()}
	prod, stg := model.Of("shop", "report", model.EnvProduction), model.Of("shop", "report", "staging")
	image := func(c string) string { return "keelson-local/shop-report:" + sha(c) }
	has := func(c string) bool {
		r.dk.mu.Lock()
		defer r.dk.mu.Unlock()
		return r.dk.images[image(c)]
	}

	r.bd.err = errors.New("pip install failed")
	wantStatus(t, r.deploy(prod, siteReq("0")), store.StatusFailed)
	if v := r.state(prod).Version; v != "" {
		t.Fatalf("a failed build put %s in force", v)
	}
	r.bd.err = nil

	if d := r.deploy(stg, siteReq("a")); d.Status != store.StatusSucceeded || d.Version != image("a") {
		t.Fatalf("deployment %+v", d)
	}
	if req := r.bd.reqs[len(r.bd.reqs)-1]; req.Config.Start != "python report.py" || req.Health.Kind != model.ProbeNone {
		t.Fatalf("build request %+v", req)
	}
	id, _, err := r.e.Promote(context.Background(), stg, model.EnvProduction, "me")
	if err != nil {
		t.Fatal(err)
	}
	wantStatus(t, r.await(id), store.StatusSucceeded)
	if r.state(prod).Version != image("a") || r.state(prod).Kind != "job" {
		t.Fatalf("state after the promotion: %+v", r.state(prod))
	}

	for _, c := range []string{"b", "c", "d", "e", "f"} {
		wantStatus(t, r.deploy(prod, siteReq(c)), store.StatusSucceeded)
	}
	if !has("a") {
		t.Fatal("the image staging runs was removed")
	}
	if has("b") || !has("e") || !has("f") {
		t.Fatalf("images kept: b %v, e %v, f %v", has("b"), has("e"), has("f"))
	}
	if id, _, err = r.e.Rollback(context.Background(), prod, "me"); err != nil {
		t.Fatal(err)
	}
	if d := r.await(id); d.Status != store.StatusSucceeded || d.Version != image("e") || r.state(prod).Version != image("e") {
		t.Fatalf("rolled back to %+v", d)
	}
	if n := len(r.dk.names()); n != 0 {
		t.Fatalf("a deployment started %d containers", n)
	}
	if st, err := r.e.StatusOf(context.Background(), prod); err != nil || st.State != StateLive {
		t.Fatalf("status %+v, %v", st, err)
	}
}

func TestDatabaseDeploymentFailsWhenTheDatabaseCannotBeCreated(t *testing.T) {
	r := newSiteRig(t)
	r.e.SetDatabaseEnsurer(&fakeEnsurer{err: errors.New("no postgres")})
	d := r.deploy(dbRef, Request{})
	wantStatus(t, d, store.StatusFailed)
	if r.state(dbRef).Version != "" {
		t.Fatal("a failed deployment recorded a version")
	}
}

// siteReq asks for the build of a commit, whose source the fake workspaces ignore.
func siteReq(c string) Request {
	return Request{SHA: sha(c), Source: build.Source{URL: "https://codeload.github.com/x/site/tar.gz/" + sha(c)}}
}

// A database somebody else runs is only recorded: the agent creates nothing on it (the deployment used to ask the managed
// PostgreSQL for a database it does not hold and fail).
func TestDeployingAnExternalDatabaseCreatesNothing(t *testing.T) {
	r := newRig(t, `schema: 2
project: legacy
environments:
  production: {server: node-a}
services:
  db: {kind: database, engine: postgres, host: 127.0.0.1, database: app, user: app}
`)
	ens := &fakeEnsurer{err: errors.New("must not be asked to create anything")}
	r.e.SetDatabaseEnsurer(ens)
	d := r.deploy(model.Of("legacy", "db", model.EnvProduction), Request{})
	wantStatus(t, d, store.StatusSucceeded)
	if len(ens.refs) != 0 {
		t.Errorf("the ensurer was asked for %v", ens.refs)
	}
}
