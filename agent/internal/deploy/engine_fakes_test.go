package deploy

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"log/slog"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/build"
	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/notify"
	"github.com/0x2u/keelson/agent/internal/pastlogs"
	"github.com/0x2u/keelson/agent/internal/proxy"
	"github.com/0x2u/keelson/agent/internal/secrets"
	"github.com/0x2u/keelson/agent/internal/steps"
	"github.com/0x2u/keelson/agent/internal/store"
)

// ---- a fake container engine ------------------------------------------------------------------------------------

// fakeContainer is one container of the fake engine.
type fakeContainer struct {
	id, name, image string
	labels          map[string]string
	env             []string
	// digest is the image a container was made from, when a tag of the fake registry has moved.
	digest   string
	ports    []docker.Port
	running  bool
	exitCode int
	health   string
	created  int64
	logs     []string
	// networks are the one it started on ("" is the shared bridge), then the ones it joined.
	networks []string
	// crashAfter, when set, makes the container exit at the first inspection after that many: a version that passes the
	// health gate and dies while it is watched.
	crashAfter, inspects int
}

// fakeDocker is an in-memory container engine. The hooks let a test make a container crash, or an operation fail.
type fakeDocker struct {
	mu     sync.Mutex
	cs     map[string]*fakeContainer // by name
	images map[string]bool           // references present on the engine
	seq    int
	port   int
	calls  []string

	// onStart runs when a container starts, before it counts as running: it may mark the container as exited.
	onStart func(c *fakeContainer)
	// failOp makes an operation fail: "<op> <name>", for example "start web-1".
	failOp map[string]error
	// pullErr makes the pull of a reference fail.
	pullErr map[string]error
	// networks are those the engine asked for, with their labels; networkErr makes that fail.
	networks   map[string]map[string]string
	networkErr error
	// imageEnv is the environment each image sets, by image id.
	imageEnv map[string][]string
	// imageIDs overrides the id of a reference: a tag that moved to another image.
	imageIDs map[string]string
	// published is the digest a tag names in the registry, and pulled what it named when it was last pulled; a tag in
	// neither names fakeDigest of itself.
	published, pulled map[string]string
	// now is the clock the engine under test reads, for the start time of the containers.
	now func() time.Time
}

func newFakeDocker() *fakeDocker {
	return &fakeDocker{cs: map[string]*fakeContainer{}, images: map[string]bool{}, published: map[string]string{}, pulled: map[string]string{}, now: time.Now, port: 40000, failOp: map[string]error{}, pullErr: map[string]error{}}
}

var errNotFound = &docker.Error{Status: 404, Message: "no such container"}

// find returns the container called key (a name or an id); the caller holds f.mu.
func (f *fakeDocker) find(key string) *fakeContainer {
	if c := f.cs[key]; c != nil {
		return c
	}
	for _, c := range f.cs {
		if c.id == key {
			return c
		}
	}
	return nil
}

// ImageID matches what Inspect says of a container of the same reference.
func (f *fakeDocker) ImageID(_ context.Context, ref string) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if id := f.imageIDs[ref]; id != "" {
		return id, nil
	}
	return "img-" + ref, nil
}

func (f *fakeDocker) ImageEnv(_ context.Context, id string) ([]string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.imageEnv[id]), nil
}

// record notes a call and returns the error a test wants it to fail with; the caller holds f.mu.
func (f *fakeDocker) record(op, name string) error {
	f.calls = append(f.calls, op+" "+name)
	return f.failOp[op+" "+name]
}

// called says how many calls matched the "<op> <name>" prefix.
func (f *fakeDocker) called(prefix string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	n := 0
	for _, c := range f.calls {
		if strings.HasPrefix(c, prefix) {
			n++
		}
	}
	return n
}

// seed adds a running container of a service, as an earlier deployment left it.
func (f *fakeDocker) seed(name, image string, labels map[string]string, publish int) *fakeContainer {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.seq++
	c := &fakeContainer{id: fmt.Sprintf("id%d", f.seq), name: name, image: image, labels: labels, running: true, created: int64(f.seq)}
	if publish > 0 {
		f.port++
		c.ports = []docker.Port{{PrivatePort: uint16(publish), PublicPort: uint16(f.port), Type: "tcp"}}
	}
	f.cs[name] = c
	f.images[image] = true
	return c
}

// container returns a copy of the state of a container, nil when it does not exist.
func (f *fakeDocker) container(name string) *fakeContainer {
	f.mu.Lock()
	defer f.mu.Unlock()
	if c := f.cs[name]; c != nil {
		cp := *c
		return &cp
	}
	return nil
}

func (f *fakeDocker) names() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []string
	for n := range f.cs {
		out = append(out, n)
	}
	slices.Sort(out)
	return out
}

// modify changes a container under the lock: a test crashing a container, making it unhealthy.
func (f *fakeDocker) modify(name string, fn func(c *fakeContainer)) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if c := f.cs[name]; c != nil {
		fn(c)
	}
}

func fakeDigest(ref string) string {
	sum := sha256.Sum256([]byte(ref))
	return "sha256:" + hex.EncodeToString(sum[:])
}

func (f *fakeDocker) Inspect(_ context.Context, id string) (*docker.Detail, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	c := f.find(id)
	if c == nil {
		return nil, errNotFound
	}
	if c.crashAfter > 0 {
		if c.inspects++; c.inspects > c.crashAfter {
			c.running, c.exitCode = false, 137
		}
	}
	started := f.now().Add(-time.Hour)
	status := "exited"
	if c.running {
		status = "running"
	}
	return &docker.Detail{
		ID: c.id, Name: c.name, Image: c.image, ImageID: c.imageID(),
		State:  docker.State{Status: status, Running: c.running, ExitCode: c.exitCode, StartedAt: &started, Health: c.health},
		Ports:  slices.Clone(c.ports),
		Env:    slices.Clone(c.env),
		Labels: c.labels,
	}, nil
}

func (f *fakeDocker) ImageRepoDigests(_ context.Context, id string) ([]string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if image, digest, ok := strings.Cut(id, "#"); ok {
		repo, _ := splitImage(strings.TrimPrefix(image, "img-"))
		return []string{repo + "@" + digest}, nil
	}
	// "repository:tag@digest" is the engine's "repository@digest".
	if strings.Contains(id, "@") && !f.images[id] {
		repo, digest := splitImage(id)
		if f.images[repo+"@"+digest] {
			return []string{repo + "@" + digest}, nil
		}
	}
	if !f.images[id] {
		for _, c := range f.cs {
			if "img-"+c.image == id {
				repo, _ := splitImage(c.image)
				return []string{repo + "@" + fakeDigest(c.image)}, nil
			}
		}
		return nil, &docker.Error{Status: 404, Message: "no such image"}
	}
	repo, _ := splitImage(id)
	return []string{repo + "@" + f.digestOf(id)}, nil
}

// imageID tells apart the containers of one tag made before and after it moved.
func (c *fakeContainer) imageID() string {
	if c.digest != "" {
		return "img-" + c.image + "#" + c.digest
	}
	return "img-" + c.image
}

func (f *fakeDocker) ListByLabel(_ context.Context, label string) ([]docker.Container, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	k, v, hasV := strings.Cut(label, "=")
	var out []docker.Container
	for _, c := range f.cs {
		if lv, ok := c.labels[k]; ok && (!hasV || lv == v) {
			out = append(out, f.listed(c))
		}
	}
	return out, nil
}

func (f *fakeDocker) ListContainers(_ context.Context, all bool) ([]docker.Container, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []docker.Container
	for _, c := range f.cs {
		if all || c.running {
			out = append(out, f.listed(c))
		}
	}
	return out, nil
}

func (f *fakeDocker) listed(c *fakeContainer) docker.Container {
	state := "exited"
	if c.running {
		state = "running"
	}
	return docker.Container{ID: c.id, Name: c.name, Image: c.image, Created: c.created, State: state, Labels: c.labels, Ports: slices.Clone(c.ports)}
}

func (f *fakeDocker) Pull(_ context.Context, repo, ref, _ string, _ func(string)) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	full := repo + ":" + ref
	if strings.HasPrefix(ref, "sha256:") {
		full = repo + "@" + ref
	}
	f.calls = append(f.calls, "pull "+full)
	if err := f.pullErr[full]; err != nil {
		return err
	}
	f.images[full] = true
	if d := f.published[full]; d != "" {
		f.pulled[full] = d
	}
	return nil
}

// publish moves a tag of the fake registry to another image.
func (f *fakeDocker) publish(ref, digest string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.published[ref] = digest
}

// digestOf is the digest the engine knows a reference by. The caller holds the lock.
func (f *fakeDocker) digestOf(ref string) string {
	if _, d, ok := strings.Cut(ref, "@"); ok {
		return d
	}
	if d := f.pulled[ref]; d != "" {
		return d
	}
	return fakeDigest(ref)
}

func (f *fakeDocker) Create(_ context.Context, spec docker.ContainerSpec) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.record("create", spec.Name); err != nil {
		return "", err
	}
	if f.cs[spec.Name] != nil {
		return "", &docker.Error{Status: 409, Message: "name in use"}
	}
	f.seq++
	c := &fakeContainer{id: fmt.Sprintf("id%d", f.seq), name: spec.Name, image: spec.Image, labels: spec.Labels, env: spec.Env, created: int64(f.seq), digest: f.pulled[spec.Image], networks: append([]string{spec.NetworkMode}, spec.ExtraNetworks...)}
	if _, d, ok := strings.Cut(spec.Image, "@"); ok {
		c.digest = d
	}
	for _, p := range spec.Ports {
		var private int
		fmt.Sscan(p.ContainerPort, &private)
		pub := 0
		if p.HostPort != "" {
			fmt.Sscan(p.HostPort, &pub)
		} else {
			f.port++
			pub = f.port
		}
		c.ports = append(c.ports, docker.Port{PrivatePort: uint16(private), PublicPort: uint16(pub), Type: "tcp"})
	}
	f.cs[spec.Name] = c
	return c.id, nil
}

func (f *fakeDocker) Start(_ context.Context, id string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	c := f.find(id)
	if c == nil {
		return errNotFound
	}
	if err := f.record("start", c.name); err != nil {
		return err
	}
	// As the engine does, a host port another running container holds cannot be bound.
	for _, p := range c.ports {
		for _, o := range f.cs {
			if o == c || !o.running {
				continue
			}
			for _, op := range o.ports {
				if op.PublicPort != 0 && op.PublicPort == p.PublicPort && op.Type == p.Type {
					return &docker.Error{Status: 500, Message: fmt.Sprintf("Bind for 0.0.0.0:%d failed: port is already allocated", p.PublicPort)}
				}
			}
		}
	}
	c.running, c.exitCode = true, 0
	if f.onStart != nil {
		f.onStart(c)
	}
	return nil
}

func (f *fakeDocker) Stop(_ context.Context, id string, _ int) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	c := f.find(id)
	if c == nil {
		return errNotFound
	}
	if err := f.record("stop", c.name); err != nil {
		return err
	}
	c.running = false
	return nil
}

func (f *fakeDocker) Rename(_ context.Context, id, newName string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	c := f.find(id)
	if c == nil {
		return errNotFound
	}
	if err := f.record("rename", c.name+" "+newName); err != nil {
		return err
	}
	if f.cs[newName] != nil {
		return &docker.Error{Status: 409, Message: "name in use"}
	}
	delete(f.cs, c.name)
	c.name = newName
	f.cs[newName] = c
	return nil
}

func (f *fakeDocker) Remove(_ context.Context, id string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	c := f.find(id)
	if c == nil {
		return errNotFound
	}
	if err := f.record("remove", c.name); err != nil {
		return err
	}
	delete(f.cs, c.name)
	return nil
}

// EnsureNetwork records the networks the engine asked for.
func (f *fakeDocker) EnsureNetwork(_ context.Context, name string, labels map[string]string) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.networkErr != nil {
		return false, f.networkErr
	}
	if _, ok := f.networks[name]; ok {
		return false, nil
	}
	if f.networks == nil {
		f.networks = map[string]map[string]string{}
	}
	f.networks[name] = labels
	return true, nil
}

func (f *fakeDocker) RemoveThrowaway(ctx context.Context, id string) error { return f.Remove(ctx, id) }

func (f *fakeDocker) Wait(context.Context, string) (int, error) { return 0, nil }

func (f *fakeDocker) Exec(context.Context, string, []string) (int, string, error) { return 0, "", nil }

func (f *fakeDocker) Logs(_ context.Context, id string, _ docker.LogOptions, fn func(docker.LogLine) error) error {
	f.mu.Lock()
	c := f.find(id)
	var lines []string
	if c != nil {
		lines = slices.Clone(c.logs)
	}
	f.mu.Unlock()
	if c == nil {
		return errNotFound
	}
	for _, l := range lines {
		if err := fn(docker.LogLine{Line: l}); err != nil {
			return err
		}
	}
	return nil
}

func (f *fakeDocker) ListImages(_ context.Context, repo string) ([]docker.Image, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []docker.Image
	for ref := range f.images {
		r, rest := splitImage(ref)
		if r != repo {
			continue
		}
		img := docker.Image{ID: "img-" + ref}
		if strings.HasPrefix(rest, "sha256:") {
			img.RepoDigests = []string{ref}
		} else {
			img.RepoTags = []string{ref}
		}
		out = append(out, img)
	}
	return out, nil
}

func (f *fakeDocker) ListDanglingImages(context.Context) ([]docker.Image, error) { return nil, nil }

func (f *fakeDocker) RemoveImage(_ context.Context, ref string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, c := range f.cs {
		if c.image == ref {
			return docker.ErrImageInUse
		}
	}
	f.calls = append(f.calls, "rmi "+ref)
	delete(f.images, ref)
	return nil
}

func (f *fakeDocker) PruneBuildCache(_ context.Context, keep int64) (int64, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, fmt.Sprintf("build prune %d", keep))
	return 4096, f.failOp["build prune"]
}

func (f *fakeDocker) Info(context.Context) (*docker.EngineInfo, error) {
	return &docker.EngineInfo{}, nil
}

func (f *fakeDocker) SaveImage(context.Context, string) (io.ReadCloser, error) {
	return nil, fmt.Errorf("not supported by the fake engine")
}

func (f *fakeDocker) LoadImage(context.Context, io.Reader) error {
	return fmt.Errorf("not supported by the fake engine")
}

// ---- a fake proxy ---------------------------------------------------------------------------------------------

// fakeProxy records what the engine asks the proxy to serve.
type fakeProxy struct {
	mu      sync.Mutex
	applied []proxy.Desired
	err     error
}

func (p *fakeProxy) Apply(_ context.Context, d proxy.Desired) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.err != nil {
		return p.err
	}
	p.applied = append(p.applied, d)
	return nil
}

func (p *fakeProxy) Inspect(context.Context, proxy.Desired) proxy.Inspection {
	return proxy.Inspection{}
}

func (p *fakeProxy) Drifted(context.Context, proxy.Desired) bool { return false }

// count is how many times the proxy was applied.
func (p *fakeProxy) count() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	return len(p.applied)
}

// ---- a fake step runner ------------------------------------------------------------------------------------------

// fakeSteps records the steps it was asked to run and fails those a test names.
type fakeSteps struct {
	mu   sync.Mutex
	reqs []steps.Request
	fail map[string]error
	// hold makes a step wait until its channel is closed (or its context ends); entered is told the name of a step that
	// starts waiting.
	hold    map[string]chan struct{}
	entered chan string
}

func (s *fakeSteps) Run(ctx context.Context, req steps.Request, out io.Writer) error {
	s.mu.Lock()
	s.reqs = append(s.reqs, req)
	gate, held := s.hold[req.Step.Name]
	err := s.fail[req.Step.Name]
	s.mu.Unlock()
	fmt.Fprintf(out, "ran %s\n", req.Step.Name)
	if held {
		s.entered <- req.Step.Name
		select {
		case <-gate:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	return err
}

// ran lists the names of the steps run so far, in order.
func (s *fakeSteps) ran() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []string
	for _, r := range s.reqs {
		out = append(out, r.Step.Name)
	}
	return out
}

// request returns the request of the named step, false when it did not run.
func (s *fakeSteps) request(name string) (steps.Request, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, r := range s.reqs {
		if r.Step.Name == name {
			return r, true
		}
	}
	return steps.Request{}, false
}

// ---- a fake build ----------------------------------------------------------------------------------------------

// fakeBuilder builds nothing: it returns the image reference of the commit and makes the image exist on the engine.
type fakeBuilder struct {
	dk   *fakeDocker
	mu   sync.Mutex
	reqs []build.Request
	err  error
}

func (b *fakeBuilder) Acquire(context.Context) (func(), error) { return func() {}, nil }
func (b *fakeBuilder) Validate(build.Request) error            { return nil }

func (b *fakeBuilder) Build(_ context.Context, req build.Request, _ build.Emit) (string, error) {
	b.mu.Lock()
	b.reqs = append(b.reqs, req)
	err := b.err
	b.mu.Unlock()
	if err != nil {
		return "", err
	}
	ref := req.Image + ":" + req.SHA
	b.dk.mu.Lock()
	b.dk.images[ref] = true
	b.dk.mu.Unlock()
	return ref, nil
}

// ---- a recording emitter ---------------------------------------------------------------------------------------

type recordingEmitter struct {
	mu     sync.Mutex
	events []notify.Event
}

func (r *recordingEmitter) Emit(e notify.Event) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.events = append(r.events, e)
}

func (r *recordingEmitter) types() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	var out []string
	for _, e := range r.events {
		out = append(out, e.Type)
	}
	return out
}

// engineTestLog is a logger that says nothing: the log of a deployment is in its events.
func engineTestLog() *slog.Logger { return slog.New(slog.NewTextHandler(io.Discard, nil)) }

// ---- the rig ---------------------------------------------------------------------------------------------------

// rig is an engine over fakes and a real store in a temporary directory.
type rig struct {
	t   *testing.T
	e   *Engine
	st  *store.Store
	dk  *fakeDocker
	px  *fakeProxy
	sr  *fakeSteps
	bd  *fakeBuilder
	em  *recordingEmitter
	cfg *model.Config
	// past is where the logs of removed containers go.
	past *pastlogs.Store
}

// A project with one routed service whose health check is the container staying up, and whose soak and drain are short.
const webProject = `schema: 2
project: shop
environments:
  production: {server: node-a}
  staging:
    server: node-a
    routes: [{host: staging.shop.example.com, to: web}]
routes: [{host: shop.example.com, to: web}]
services:
  web:
    kind: container
    image: ghcr.io/x/web
    run:
      port: 3000
      health: {none: true, stable_after: 0s, timeout: 5s, interval: 1ms}
      soak: 30ms
      drain: 0s
`

// webRef is the production instance of the service of webProject.
var webRef = model.Of("shop", "web", model.EnvProduction)

// loadConfig reads a project document on a server named node-a.
func loadConfig(t *testing.T, project string) *model.Config {
	t.Helper()
	srv, is := model.ParseServer([]byte("schema: 2\nserver: node-a\n"), "server.yaml")
	if srv == nil {
		t.Fatalf("server: %v", is)
	}
	ps, is := model.ParseProjects([]byte(project), "p.yaml")
	if ps == nil {
		t.Fatalf("project: %v", is)
	}
	return &model.Config{Server: srv, Projects: ps}
}

// newRig makes an engine for the project document, with every dependency faked and the clocks fast.
func newRig(t *testing.T, project string) *rig {
	t.Helper()
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "keelson.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	sec, err := secrets.Open(dir, []byte("deploy-secret"))
	if err != nil {
		t.Fatal(err)
	}
	r := &rig{t: t, st: st, dk: newFakeDocker(), px: &fakeProxy{}, sr: &fakeSteps{fail: map[string]error{}, hold: map[string]chan struct{}{}, entered: make(chan string, 16)}, em: &recordingEmitter{}, cfg: loadConfig(t, project)}
	r.bd = &fakeBuilder{dk: r.dk}
	r.past = pastlogs.New(filepath.Join(dir, "logs"))
	r.e = New(Options{
		Docker: r.dk, PastLogs: r.past, Store: st, Secrets: sec, Steps: r.sr, Proxy: r.px, Builder: r.bd, Emitter: r.em,
		DataDir: dir, Log: engineTestLog(), Server: "node-a",
	}, r.cfg)
	r.e.PollEvery = time.Millisecond
	r.e.soakEvery = 5 * time.Millisecond
	t.Cleanup(r.e.BeginShutdown)
	return r
}

// deploy asks for a deployment and waits for its end.
func (r *rig) deploy(ref model.Ref, req Request) store.Deployment {
	r.t.Helper()
	id, _, err := r.e.Deploy(context.Background(), ref, req)
	if err != nil {
		r.t.Fatalf("deploy %v: %v", req, err)
	}
	return r.await(id)
}

// await waits for a deployment to end, and for its turn to: the end is announced just before the service is free again.
func (r *rig) await(id string) store.Deployment {
	r.t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	d, err := r.e.Await(ctx, id)
	if err != nil {
		r.t.Fatalf("await %s: %v", id, err)
	}
	for r.holds(d.Ref, id) {
		if ctx.Err() != nil {
			r.t.Fatalf("%s ended and still holds the turn of %s", id, d.Ref)
		}
		time.Sleep(100 * time.Microsecond)
	}
	return d
}

// holds says the deployment has the turn of its service.
func (r *rig) holds(ref model.Ref, id string) bool {
	r.e.mu.Lock()
	defer r.e.mu.Unlock()
	s := r.e.slots[ref]
	return s != nil && s.running == id
}

// get reads a deployment.
func (r *rig) get(id string) store.Deployment {
	r.t.Helper()
	d, err := r.st.GetDeployment(context.Background(), id)
	if err != nil {
		r.t.Fatal(err)
	}
	return d
}

// stepStatuses maps the steps of a deployment to their status.
func stepStatuses(d store.Deployment) map[string]string {
	out := map[string]string{}
	for _, s := range d.Steps {
		out[s.Name] = s.Status
	}
	return out
}

// events lists the messages of a deployment's log.
func (r *rig) events(id string) []string {
	r.t.Helper()
	evs, err := r.st.Events(context.Background(), id, 0)
	if err != nil {
		r.t.Fatal(err)
	}
	var out []string
	for _, e := range evs {
		out = append(out, e.Message)
	}
	return out
}

// hasEvent says whether a message of the log contains text.
func hasEvent(msgs []string, text string) bool {
	for _, m := range msgs {
		if strings.Contains(m, text) {
			return true
		}
	}
	return false
}

// state reads the state of a service, zero when it has none.
func (r *rig) state(ref model.Ref) store.ServiceState {
	r.t.Helper()
	st, err := r.st.GetServiceState(context.Background(), ref)
	if err != nil && !isNotFound(err) {
		r.t.Fatal(err)
	}
	return st
}

// serve makes a version serve without a deployment: a container named after the deployment id, labelled as the agent
// labels it, and the state that names it. It is what an earlier successful deployment left.
func (r *rig) serve(ref model.Ref, version string) string {
	r.t.Helper()
	name := ref.Base() + "-" + store.NewID()
	c := r.dk.seed(name, version, ref.Labels(model.RoleService), 3000)
	st := store.ServiceState{Ref: ref, Kind: "container", Version: version, Container: name, HostPort: int(c.ports[0].PublicPort)}
	if err := r.st.SetServiceState(context.Background(), st, time.Now()); err != nil {
		r.t.Fatal(err)
	}
	r.dk.mu.Lock()
	r.dk.images[version] = true
	r.dk.mu.Unlock()
	return name
}

// succeeded records a successful deployment of a version in the history, as if it had run.
func (r *rig) succeeded(ref model.Ref, version string) {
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
	if err := r.st.Finish(ctx, id, store.StatusSucceeded, "", version, time.Now()); err != nil {
		r.t.Fatal(err)
	}
}
