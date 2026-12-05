package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/confmgr"
	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/proxy"
)

// commentedServer is a server file somebody wrote by hand: its comments must survive the proxy being enabled.
const commentedServer = `schema: 2
kind: server
server: node-a

# Where the alerts go.
notifications:
  channels: [telegram/ops]  # the ops channel

connections:
  telegram/ops: {type: telegram, chat_id: "42"}
`

// caddyBox is a container of the fake engine.
type caddyBox struct {
	labels  map[string]string
	image   string
	state   string // running, exited or created
	exit    int
	logs    []string
	network string
	ports   []docker.Port
}

// fakeCaddyEngine is the container engine of a server, as much of it as the proxy's set-up asks, with a stand-in for the
// admin API of the Caddy its container would run.
type fakeCaddyEngine struct {
	mu    sync.Mutex
	boxes map[string]*caddyBox
	// calls is what was asked, as "verb name".
	calls     []string
	haveImage bool
	pullErr   error
	// crashOnStart is what the container prints when it is started and dies at once.
	crashOnStart string
	created      docker.ContainerSpec

	admin *httptest.Server
	up    atomic.Bool
	// proc is a /proc with the listening sockets of the machine.
	proc string
}

func newFakeCaddyEngine(t *testing.T) *fakeCaddyEngine {
	t.Helper()
	f := &fakeCaddyEngine{boxes: map[string]*caddyBox{}, proc: t.TempDir()}
	f.admin = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/config/" || !f.up.Load() {
			http.Error(w, "no", http.StatusServiceUnavailable)
			return
		}
		_, _ = w.Write([]byte("{}"))
	}))
	t.Cleanup(f.admin.Close)
	return f
}

// listen makes the machine have a listening socket on a port, as /proc/net/tcp shows it.
func (f *fakeCaddyEngine) listen(t *testing.T, port int) {
	t.Helper()
	dir := filepath.Join(f.proc, "net")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	line := "   0: 00000000:" + strings.ToUpper(strings.TrimLeft(hex4(port), " ")) + " 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 12345 1 0000000000000000 100 0 0 10 0\n"
	header := "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n"
	if err := os.WriteFile(filepath.Join(dir, "tcp"), []byte(header+line), 0o644); err != nil {
		t.Fatal(err)
	}
}

func hex4(n int) string {
	const digits = "0123456789ABCDEF"
	return string([]byte{digits[n>>12&15], digits[n>>8&15], digits[n>>4&15], digits[n&15]})
}

func (f *fakeCaddyEngine) note(s string) { f.calls = append(f.calls, s) }

func (f *fakeCaddyEngine) count(prefix string) int {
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

func (f *fakeCaddyEngine) ListContainers(_ context.Context, all bool) ([]docker.Container, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []docker.Container
	for name, b := range f.boxes {
		if all || b.state == "running" {
			out = append(out, docker.Container{ID: "id-" + name, Name: name, State: b.state, Ports: b.ports})
		}
	}
	return out, nil
}

func (f *fakeCaddyEngine) Inspect(_ context.Context, id string) (*docker.Detail, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	name := strings.TrimPrefix(id, "id-")
	b, ok := f.boxes[name]
	if !ok {
		return nil, &docker.Error{Status: http.StatusNotFound, Message: "No such container: " + id}
	}
	d := &docker.Detail{ID: "id-" + name, Name: name, Image: b.image, Labels: b.labels, Networks: []string{b.network},
		State: docker.State{Status: b.state, Running: b.state == "running", ExitCode: b.exit}}
	return d, nil
}

func (f *fakeCaddyEngine) Logs(_ context.Context, id string, _ docker.LogOptions, fn func(docker.LogLine) error) error {
	f.mu.Lock()
	b := f.boxes[strings.TrimPrefix(id, "id-")]
	f.mu.Unlock()
	if b == nil {
		return nil
	}
	for _, l := range b.logs {
		if err := fn(docker.LogLine{Line: l}); err != nil {
			return err
		}
	}
	return nil
}

func (f *fakeCaddyEngine) Create(_ context.Context, spec docker.ContainerSpec) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.note("create " + spec.Name)
	if _, ok := f.boxes[spec.Name]; ok {
		return "", &docker.Error{Status: http.StatusConflict, Message: "name in use"}
	}
	f.created = spec
	f.boxes[spec.Name] = &caddyBox{labels: spec.Labels, image: spec.Image, state: "created", network: spec.NetworkMode}
	return "id-" + spec.Name, nil
}

func (f *fakeCaddyEngine) Start(_ context.Context, id string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	name := strings.TrimPrefix(id, "id-")
	f.note("start " + name)
	b := f.boxes[name]
	if b == nil {
		return &docker.Error{Status: http.StatusNotFound, Message: "No such container"}
	}
	if f.crashOnStart != "" {
		b.state, b.exit, b.logs = "exited", 1, []string{f.crashOnStart}
		return nil
	}
	b.state = "running"
	f.up.Store(true)
	return nil
}

func (f *fakeCaddyEngine) Remove(_ context.Context, id string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.note("remove " + id)
	delete(f.boxes, strings.TrimPrefix(id, "id-"))
	return nil
}

func (f *fakeCaddyEngine) ListImages(context.Context, string) ([]docker.Image, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.haveImage {
		return []docker.Image{{RepoTags: []string{proxy.Image}}}, nil
	}
	return nil, nil
}

func (f *fakeCaddyEngine) Pull(_ context.Context, repo, ref, _ string, _ func(string)) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.note("pull " + repo + ":" + ref)
	if f.pullErr != nil {
		return f.pullErr
	}
	f.haveImage = true
	return nil
}

func (f *fakeCaddyEngine) EnsureVolume(_ context.Context, name string, _ map[string]string) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.note("volume " + name)
	return true, nil
}

// withProxy is a rig whose agent can start the proxy's container on the fake engine.
func withProxy(t *testing.T, fe *fakeCaddyEngine) *rig {
	t.Helper()
	old := proxySyncWait
	proxySyncWait = 300 * time.Millisecond
	t.Cleanup(func() { proxySyncWait = old })
	return newRig(t, func(r *rig) {
		r.deps.ProxySetup = proxy.NewSetup(fe, proxy.SetupOptions{DataDir: r.deps.DataDir, Admin: fe.admin.URL, ProcDir: fe.proc,
			Wait: 300 * time.Millisecond, Poll: 5 * time.Millisecond})
	})
}

func (r *rig) enableProxy() resp {
	r.t.Helper()
	return r.sign("POST", "/v2/server/proxy/enable", nil)
}

func (r *rig) proxyStatus() apitypes.ProxyStatus {
	r.t.Helper()
	a := r.get("/v2/server/proxy/status")
	if a.status != http.StatusOK {
		r.t.Fatalf("%d %s", a.status, a.body)
	}
	var st apitypes.ProxyStatus
	a.decode(r.t, &st)
	return st
}

func (r *rig) serverFile() string {
	r.t.Helper()
	f, err := r.cfg.Server()
	if err != nil {
		r.t.Fatal(err)
	}
	return f.Content
}

// useServerFile replaces the server file with one that has comments.
func (r *rig) useServerFile(content string) {
	r.t.Helper()
	if _, err := r.cfg.PutServer(context.Background(), []byte(content), confmgr.Change{Force: true}); err != nil {
		r.t.Fatal(err)
	}
}

func (r *rig) enabled(a resp) apitypes.ProxyEnableResult {
	r.t.Helper()
	if a.status != http.StatusOK {
		r.t.Fatalf("%d %s", a.status, a.body)
	}
	var out apitypes.ProxyEnableResult
	a.decode(r.t, &out)
	return out
}

func TestEnableProxyStartsCaddyAndConfiguresTheServer(t *testing.T) {
	fe := newFakeCaddyEngine(t)
	r := withProxy(t, fe)
	r.useServerFile(commentedServer)

	if st := r.proxyStatus(); st.Configured || st.Answering || st.Managed {
		t.Fatalf("before: %+v", st)
	}
	out := r.enabled(r.enableProxy())
	if out.Outcome != apitypes.ProxyEnabled || !out.Managed || out.Container != proxy.Container || out.Image != proxy.Image || !out.ConfigWritten || !out.InSync || out.Message == "" {
		t.Errorf("answer: %+v", out)
	}

	spec := fe.created
	binds := strings.Join(spec.Binds, " ")
	if spec.Name != proxy.Container || spec.Image != "caddy:2-alpine" || spec.NetworkMode != "host" || spec.RestartPolicy != "unless-stopped" ||
		spec.Labels["keelson.proxy"] != "true" || spec.LogDriver != "json-file" || spec.LogMaxSize != "10m" || spec.LogMaxFile != 3 {
		t.Errorf("container: %+v", spec)
	}
	for _, want := range []string{proxy.DataVolume + ":/data", proxy.ConfigVolume + ":/config", "/var/log/caddy:/var/log/caddy"} {
		if !strings.Contains(binds, want) {
			t.Errorf("binds %q lack %q", binds, want)
		}
	}
	sites := filepath.Join(r.deps.DataDir, "sites")
	if !strings.Contains(binds, sites+":"+sites+":ro") {
		t.Errorf("the sites the agent publishes must be mounted read-only at the same path: %q", binds)
	}
	if fe.count("pull caddy:2-alpine") != 1 {
		t.Errorf("calls: %v", fe.calls)
	}

	file := r.serverFile()
	for _, kept := range []string{"# Where the alerts go.", "# the ops channel", "connections:"} {
		if !strings.Contains(file, kept) {
			t.Errorf("the file lost %q:\n%s", kept, file)
		}
	}
	if !strings.Contains(file, "platform:") || !strings.Contains(file, "type: caddy") || !strings.Contains(file, "access_log: /var/log/caddy/access.log") {
		t.Errorf("the file lacks the proxy section:\n%s", file)
	}
	if cfg := r.cfg.Current(); cfg.Server.Platform == nil || cfg.Server.Platform.Proxy == nil || cfg.Server.ProxyAdmin() != "http://127.0.0.1:2019" {
		t.Errorf("the configuration in force: %+v", cfg.Server.Platform)
	}

	st := r.proxyStatus()
	if !st.Configured || !st.Answering || !st.Managed || st.Container == nil || st.Container.State != "running" || st.Container.Name != proxy.Container {
		t.Errorf("after: %+v", st)
	}
	audit := r.get("/v2/audit")
	if !strings.Contains(string(audit.body), `"proxy.enable"`) || !strings.Contains(string(audit.body), `"enabled"`) {
		t.Errorf("audit: %s", audit.body)
	}
}

func TestEnableProxyTwiceChangesNothingTheSecondTime(t *testing.T) {
	fe := newFakeCaddyEngine(t)
	r := withProxy(t, fe)
	r.enabled(r.enableProxy())
	file := r.serverFile()
	calls := len(fe.calls)

	out := r.enabled(r.enableProxy())
	if out.Outcome != apitypes.ProxyAlready || out.ConfigWritten || !out.Managed || !out.InSync {
		t.Errorf("answer: %+v", out)
	}
	if len(fe.calls) != calls || r.serverFile() != file {
		t.Errorf("the second call changed something: %v", fe.calls[calls:])
	}
}

func TestEnableProxyStartsAgainAContainerThatStopped(t *testing.T) {
	fe := newFakeCaddyEngine(t)
	r := withProxy(t, fe)
	r.enabled(r.enableProxy())
	file := r.serverFile()
	// The machine rebooted, or somebody stopped the container.
	fe.boxes[proxy.Container].state = "exited"
	fe.up.Store(false)
	if st := r.proxyStatus(); st.Answering || st.Container == nil || st.Container.State != "exited" {
		t.Fatalf("stopped: %+v", st)
	}

	out := r.enabled(r.enableProxy())
	if out.Outcome != apitypes.ProxyRepaired || out.ConfigWritten || !out.Managed {
		t.Errorf("answer: %+v", out)
	}
	if fe.count("create") != 1 || fe.count("start") != 2 || r.serverFile() != file {
		t.Errorf("the container must be started, not made again, and the file left alone: %v", fe.calls)
	}
}

func TestEnableProxyRefusesWhenPortsAreTaken(t *testing.T) {
	t.Run("by a container the engine names", func(t *testing.T) {
		fe := newFakeCaddyEngine(t)
		fe.listen(t, 80)
		fe.boxes["web-proxy"] = &caddyBox{state: "running", network: "bridge", ports: []docker.Port{{PrivatePort: 80, PublicPort: 80, Type: "tcp"}}}
		r := withProxy(t, fe)
		before := r.serverFile()

		a := r.enableProxy()
		body := a.errorBody(t)
		if a.status != http.StatusConflict || body.Code != apitypes.CodeConflict || body.Reason != apitypes.ReasonProxyPortsBusy {
			t.Fatalf("%d %+v", a.status, body)
		}
		if !strings.Contains(body.Error, "Port 80") || !strings.Contains(body.Error, "web-proxy") || !strings.Contains(body.Error, "docker stop web-proxy") {
			t.Errorf("the message must name the port and the other listener: %s", body.Error)
		}
		if fe.count("create") != 0 || fe.count("pull") != 0 || r.serverFile() != before {
			t.Errorf("nothing may be made or written: %v", fe.calls)
		}
	})

	t.Run("by a program the engine does not know", func(t *testing.T) {
		fe := newFakeCaddyEngine(t)
		fe.listen(t, 443)
		r := withProxy(t, fe)
		body := r.enableProxy().errorBody(t)
		if body.Reason != apitypes.ReasonProxyPortsBusy || !strings.Contains(body.Error, "Port 443 is already in use by another program") {
			t.Errorf("%+v", body)
		}
	})

	t.Run("found out when Caddy dies on start", func(t *testing.T) {
		fe := newFakeCaddyEngine(t) // no /proc/net/tcp to read: the sockets cannot be checked beforehand
		fe.crashOnStart = `{"level":"error","msg":"listen tcp :80: bind: address already in use"}`
		r := withProxy(t, fe)
		a := r.enableProxy()
		body := a.errorBody(t)
		if a.status != http.StatusConflict || body.Reason != apitypes.ReasonProxyPortsBusy || !strings.Contains(body.Error, "Port 80") {
			t.Fatalf("%d %+v", a.status, body)
		}
		if _, still := fe.boxes[proxy.Container]; still {
			t.Error("the container that never worked must not be left to restart in a loop")
		}
		if strings.Contains(r.serverFile(), "platform:") {
			t.Error("the file must not name a proxy that does not run")
		}
	})
}

func TestEnableProxyReportsAnImageThatCannotBePulled(t *testing.T) {
	fe := newFakeCaddyEngine(t)
	fe.pullErr = &docker.Error{Status: http.StatusInternalServerError, Message: "failed to resolve reference \"docker.io/library/caddy:2-alpine\": Head \"https://registry-1.docker.io/v2/library/caddy/manifests/2-alpine\": dial tcp: lookup registry-1.docker.io: no such host"}
	r := withProxy(t, fe)
	before := r.serverFile()
	a := r.enableProxy()
	body := a.errorBody(t)
	if a.status != http.StatusServiceUnavailable || body.Code != apitypes.CodeUnavailable || body.Reason != apitypes.ReasonProxyImagePull {
		t.Fatalf("%d %+v", a.status, body)
	}
	if !strings.Contains(body.Error, "caddy:2-alpine") || !strings.Contains(body.Error, "does not resolve") || !strings.Contains(body.Error, "Docker Hub") || !strings.Contains(body.Error, "docker pull caddy:2-alpine") {
		t.Errorf("the message must say what failed and what to do: %s", body.Error)
	}
	if fe.count("create") != 0 || r.serverFile() != before {
		t.Errorf("nothing may be made or written: %v", fe.calls)
	}
}

func TestEnableProxyNeverTouchesAContainerThatIsNotItsOwn(t *testing.T) {
	t.Run("one that has its name", func(t *testing.T) {
		fe := newFakeCaddyEngine(t)
		fe.boxes[proxy.Container] = &caddyBox{state: "running", image: "nginx:1", labels: map[string]string{}}
		r := withProxy(t, fe)
		a := r.enableProxy()
		body := a.errorBody(t)
		if a.status != http.StatusConflict || body.Reason != apitypes.ReasonProxyForeignContainer || !strings.Contains(body.Error, "docker rm -f "+proxy.Container) {
			t.Fatalf("%d %+v", a.status, body)
		}
		if len(fe.calls) != 0 {
			t.Errorf("the engine was asked: %v", fe.calls)
		}
		// Reading the state does not mistake it for the agent's.
		if st := r.proxyStatus(); st.Managed || st.Container != nil {
			t.Errorf("status: %+v", st)
		}
	})

	t.Run("a Caddy of the operator's called caddy", func(t *testing.T) {
		fe := newFakeCaddyEngine(t)
		// Stopped, so its ports are free: the agent makes its own container beside it and leaves this one as it is.
		fe.boxes["caddy"] = &caddyBox{state: "exited", image: "caddy:2-alpine", network: "host"}
		r := withProxy(t, fe)
		if out := r.enabled(r.enableProxy()); out.Outcome != apitypes.ProxyEnabled || out.Container != proxy.Container {
			t.Errorf("answer: %+v", out)
		}
		if box := fe.boxes["caddy"]; box == nil || box.state != "exited" {
			t.Errorf("the other container was changed: %+v", box)
		}
		for _, c := range fe.calls {
			if strings.HasSuffix(c, " caddy") {
				t.Errorf("the engine was asked about the other container: %s", c)
			}
		}
	})

	t.Run("a Caddy of the operator's that holds the ports", func(t *testing.T) {
		fe := newFakeCaddyEngine(t)
		fe.listen(t, 80)
		fe.boxes["caddy"] = &caddyBox{state: "running", image: "caddy:2-alpine", network: "host"}
		r := withProxy(t, fe)
		body := r.enableProxy().errorBody(t)
		if body.Reason != apitypes.ReasonProxyPortsBusy || !strings.Contains(body.Error, "container caddy") || !strings.Contains(body.Error, "host network") {
			t.Errorf("%+v", body)
		}
		if fe.count("stop") != 0 || fe.count("remove") != 0 {
			t.Errorf("%v", fe.calls)
		}
	})
}

func TestEnableProxyLeavesAnUnmanagedCaddyAlone(t *testing.T) {
	fe := newFakeCaddyEngine(t)
	fe.up.Store(true) // somebody's Caddy answers on the admin address
	r := withProxy(t, fe)
	out := r.enabled(r.enableProxy())
	if out.Outcome != apitypes.ProxyConfigured || out.Managed || out.Container != "" || !out.ConfigWritten || !out.InSync {
		t.Errorf("answer: %+v", out)
	}
	if len(fe.calls) != 0 {
		t.Errorf("nothing may be started or pulled: %v", fe.calls)
	}
	file := r.serverFile()
	if !strings.Contains(file, "type: caddy") || strings.Contains(file, "access_log") {
		t.Errorf("only what is known to be true is written:\n%s", file)
	}
	if st := r.proxyStatus(); !st.Configured || !st.Answering || st.Managed {
		t.Errorf("status: %+v", st)
	}
	// Enabling again finds it enabled.
	if again := r.enabled(r.enableProxy()); again.Outcome != apitypes.ProxyAlready || again.Managed || again.ConfigWritten {
		t.Errorf("again: %+v", again)
	}
}

func TestEnableProxyDoesNotStartACaddyForAnAdminAddressItDoesNotOwn(t *testing.T) {
	fe := newFakeCaddyEngine(t)
	r := withProxy(t, fe)
	r.useServerFile(commentedServer + "platform:\n  proxy:\n    admin: http://10.0.0.9:2019\n")
	a := r.enableProxy()
	body := a.errorBody(t)
	if a.status != http.StatusConflict || body.Reason != apitypes.ReasonProxyCustomAdmin || !strings.Contains(body.Error, "http://10.0.0.9:2019") {
		t.Fatalf("%d %+v", a.status, body)
	}
	if len(fe.calls) != 0 {
		t.Errorf("%v", fe.calls)
	}
}

func TestEnableProxyDoesNotClaimSuccessWhileTheProxyIsOutOfSync(t *testing.T) {
	fe := newFakeCaddyEngine(t)
	r := withProxy(t, fe)
	r.eng.unsynced = true
	a := r.enableProxy()
	body := a.errorBody(t)
	if a.status != http.StatusServiceUnavailable || body.Reason != apitypes.ReasonProxyNotInSync {
		t.Fatalf("%d %+v", a.status, body)
	}
	// The container runs and the file is written: repeating the request, once the proxy is in sync, succeeds without redoing it.
	r.eng.unsynced = false
	if out := r.enabled(r.enableProxy()); out.Outcome != apitypes.ProxyAlready {
		t.Errorf("answer: %+v", out)
	}
	if fe.count("create") != 1 {
		t.Errorf("%v", fe.calls)
	}
}

func TestProxyStatusAndEnableOnAnAgentWithoutAnEngineConnection(t *testing.T) {
	r := newRig(t)
	if st := r.proxyStatus(); st.Configured || st.Answering || st.Managed || st.Admin != "http://127.0.0.1:2019" {
		t.Errorf("status: %+v", st)
	}
	a := r.enableProxy()
	if a.status != http.StatusServiceUnavailable || a.errorBody(t).Code != apitypes.CodeUnavailable {
		t.Errorf("%d %s", a.status, a.body)
	}
}
