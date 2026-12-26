package main

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/api"
	"github.com/0x2u/keelson/agent/internal/install"
)

func quietLog() *slog.Logger { return slog.New(slog.NewTextHandler(io.Discard, nil)) }

// testStack starts a stack on temporary directories, against an engine that has nothing on it, and stops it with the test.
func testStack(t *testing.T, server string, projects map[string]string) (*stack, string) {
	t.Helper()
	cfg := configDir(t, server, projects)
	ctx, cancel := context.WithCancel(context.Background())
	s, err := startStack(ctx, stackConfig{socket: fakeDocker(t), configDir: cfg, dataDir: filepath.Join(t.TempDir(), "data"), secret: testSecret, version: "test", log: quietLog()})
	if err != nil {
		cancel()
		t.Fatal(err)
	}
	t.Cleanup(func() {
		cancel()
		s.beginShutdown()
		s.drain(quietLog())
		s.close()
	})
	return s, cfg
}

// An engine that cannot be reached fails the start-up after the state was opened: the failure must come back as an error
// (it once panicked while cleaning up, and hid why the agent could not start), and the data directory is free again.
func TestStartStackReportsAnEngineItCannotReach(t *testing.T) {
	cfg := configDir(t, install.StarterServer, nil)
	data := filepath.Join(t.TempDir(), "data")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	missing := filepath.Join(shortTempDir(t), "no-engine.sock")
	s, err := startStack(ctx, stackConfig{socket: missing, configDir: cfg, dataDir: data, secret: testSecret, log: quietLog()})
	if err == nil || s != nil || !strings.Contains(err.Error(), "no-engine.sock") {
		t.Fatalf("got stack %v, error %v", s, err)
	}
	s, err = startStack(ctx, stackConfig{socket: fakeDocker(t), configDir: cfg, dataDir: data, secret: testSecret, log: quietLog()})
	if err != nil {
		t.Fatalf("a failed start must release the data directory: %v", err)
	}
	s.close()
}

// A data directory given as a relative path is made absolute: the proxy serves the sites from it, and Caddy does not run in
// the agent's working directory.
func TestStartStackMakesTheDataDirectoryAbsolute(t *testing.T) {
	cfg := configDir(t, install.StarterServer, nil)
	wd, _ := os.Getwd()
	rel, err := filepath.Rel(wd, filepath.Join(t.TempDir(), "data"))
	if err != nil {
		t.Skip(err)
	}
	s, err := startStack(context.Background(), stackConfig{socket: fakeDocker(t), configDir: cfg, dataDir: rel, secret: testSecret, log: quietLog()})
	if err != nil {
		t.Fatal(err)
	}
	defer s.close()
	if !filepath.IsAbs(s.cfg.dataDir) {
		t.Errorf("the data directory is %q", s.cfg.dataDir)
	}
}

func TestStartStackRefusesAConfigurationThatDoesNotLoad(t *testing.T) {
	cfg := configDir(t, "schema: 2\nkind: server\nplatforme: {}\n", nil)
	s, err := startStack(context.Background(), stackConfig{socket: fakeDocker(t), configDir: cfg, dataDir: filepath.Join(t.TempDir(), "data"), secret: testSecret, log: quietLog()})
	if err == nil || s != nil || !strings.Contains(err.Error(), cfg) {
		t.Fatalf("got stack %v, error %v", s, err)
	}
}

func TestOnlyOneAgentUsesADataDirectory(t *testing.T) {
	cfg := configDir(t, install.StarterServer, nil)
	data := filepath.Join(t.TempDir(), "data")
	start := func() (*stack, error) {
		return startStack(context.Background(), stackConfig{socket: fakeDocker(t), configDir: cfg, dataDir: data, secret: testSecret, log: quietLog()})
	}
	first, err := start()
	if err != nil {
		t.Fatal(err)
	}
	defer first.close()
	if _, err := start(); err == nil || !strings.Contains(err.Error(), "another keelson-agent") {
		t.Errorf("the second agent must be refused: %v", err)
	}
}

// The stack, with the API on it, answers the two reads that need nothing else: the health of the agent and what the schema
// can express. The proxy is a Caddy whose admin API is a test server: the engine pushes the routes' state to it at the start.
func TestStackServesTheAPI(t *testing.T) {
	caddy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, "{}") }))
	defer caddy.Close()
	s, _ := testStack(t, "schema: 2\nkind: server\nserver: node-a\nplatform:\n  proxy: {type: caddy, admin: "+caddy.URL+"}\n", map[string]string{
		"shop": project("shop", "  web: {kind: container, image: ghcr.io/acme/shop:1}\n"),
	})
	deps := s.apiDeps()
	deps.Token = testToken
	srv, err := api.New(deps)
	if err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(srv)
	defer ts.Close()

	get := func(path, token string) (int, []byte) {
		req, _ := http.NewRequest(http.MethodGet, ts.URL+path, nil)
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, b
	}
	if code, body := get("/v2/health", ""); code != http.StatusOK {
		t.Errorf("health: %d %s", code, body)
	}
	if code, _ := get("/v2/capabilities", ""); code != http.StatusUnauthorized {
		t.Errorf("capabilities without the token: %d", code)
	}
	code, body := get("/v2/capabilities", testToken)
	if code != http.StatusOK {
		t.Fatalf("capabilities: %d %s", code, body)
	}
	var caps struct {
		Capabilities    []struct{ Family, Name, State string }
		ConnectionTypes []struct{ Name string } `json:"connection_types"`
	}
	if err := json.Unmarshal(body, &caps); err != nil {
		t.Fatal(err)
	}
	var container bool
	for _, c := range caps.Capabilities {
		container = container || (c.Family == "kind" && c.Name == "container" && c.State == "I")
	}
	if !container || len(caps.ConnectionTypes) == 0 {
		t.Errorf("capabilities: %s", body)
	}
}

// A change of the files reaches every part that follows the configuration, or none: the engine, the jobs and the
// notifications are told together, from a hand edit like the one the watcher picks up.
func TestAConfigurationChangeReachesTheEngineTheJobsAndTheNotifications(t *testing.T) {
	s, cfg := testStack(t, install.StarterServer, nil)
	ctx := context.Background()
	if jobs, _ := s.sched.Jobs(ctx); len(jobs) != 0 || len(s.notifier.Channels()) != 0 {
		t.Fatalf("nothing is configured yet: %v %v", jobs, s.notifier.Channels())
	}
	before := s.engine.Config()

	write := func(path, content string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(path), 0o750); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(content), 0o640); err != nil {
			t.Fatal(err)
		}
	}
	write(filepath.Join(cfg, "server.yaml"), "schema: 2\nkind: server\nserver: node-a\n"+
		"connections:\n  webhook/pager: {type: webhook, url: https://hooks.example.com/keelson}\n"+
		"notifications:\n  channels: [webhook/pager]\n")
	write(filepath.Join(cfg, "projects.d", "shop.yaml"), project("shop", "  tick: {kind: job, schedule: '@every 1h', http: {url: 'http://127.0.0.1:1/x'}}\n"))

	if applied, err := s.mgr.Reload(ctx); err != nil || !applied {
		t.Fatalf("reload: %v %v (%s)", applied, err, s.mgr.Problem())
	}
	if s.engine.Config() == before || len(s.engine.Config().Projects) != 1 {
		t.Error("the engine must hold the new configuration")
	}
	jobs, err := s.sched.Jobs(ctx)
	if err != nil || len(jobs) != 1 || jobs[0].Ref.String() != "shop/tick@production" {
		t.Errorf("the scheduler follows the services: %+v %v", jobs, err)
	}
	if got := s.notifier.Channels(); !slices.Equal(got, []string{"webhook/pager"}) {
		t.Errorf("the channels follow the server file: %v", got)
	}
}

// A connection whose secret is not pushed yet blocks only the channel that uses it: the file is written first and the secret
// after, so refusing the change would make that order impossible.
func TestAConnectionWithoutItsSecretSkipsItsChannelAndDoesNotRefuseTheChange(t *testing.T) {
	s, cfg := testStack(t, install.StarterServer, nil)
	doc := "schema: 2\nkind: server\nconnections:\n  telegram/ops: {type: telegram, chat_id: '1'}\nnotifications:\n  channels: [telegram/ops]\n"
	if err := os.WriteFile(filepath.Join(cfg, "server.yaml"), []byte(doc), 0o640); err != nil {
		t.Fatal(err)
	}
	if applied, err := s.mgr.Reload(context.Background()); !applied || err != nil || s.mgr.Problem() != "" {
		t.Fatalf("applied %v, err %v, problem %q", applied, err, s.mgr.Problem())
	}
	if len(s.notifier.Channels()) != 0 || !slices.Equal(s.notifier.Unarmed(), []string{"telegram/ops"}) {
		t.Errorf("channels %v, unarmed %v", s.notifier.Channels(), s.notifier.Unarmed())
	}
}

// A part that cannot follow refuses the change, and none of them changes: the files stay as a problem to fix while the
// agent runs on what it had.
func TestAChangeAnApplierRefusesChangesNothing(t *testing.T) {
	s, cfg := testStack(t, install.StarterServer, nil)
	before := s.engine.Config()
	// A channel that cannot be made (here, no chat to send to) is refused by the notifications.
	bad := "schema: 2\nkind: server\nconnections:\n  telegram/ops: {type: telegram}\nnotifications:\n  channels: [telegram/ops]\n"
	if err := os.WriteFile(filepath.Join(cfg, "server.yaml"), []byte(bad), 0o640); err != nil {
		t.Fatal(err)
	}
	if applied, err := s.mgr.Reload(context.Background()); applied || err == nil || s.mgr.Problem() == "" {
		t.Fatalf("applied %v, err %v, problem %q", applied, err, s.mgr.Problem())
	}
	if s.engine.Config() != before || len(s.notifier.Channels()) != 0 || s.mgr.Current() != before {
		t.Error("nothing may have changed")
	}
}

// The server file gains platform.proxy while the agent runs (the dashboard's "Enable the proxy" writes it): the engine drives
// the proxy from then on and loads the routes into it, with no restart. When the file loses the section the engine lets go.
func TestAServerFileThatGainsOrLosesItsProxyIsFollowedWithoutARestart(t *testing.T) {
	var loads atomic.Int32
	caddy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost && r.URL.Path == "/load" {
			loads.Add(1)
		}
		io.WriteString(w, "{}")
	}))
	defer caddy.Close()
	s, cfg := testStack(t, install.StarterServer, nil)
	ctx := context.Background()
	if v, err := s.engine.View(ctx); v != nil || err != nil || s.hasProxy.Load() {
		t.Fatalf("no proxy yet: %v %v %v", v, err, s.hasProxy.Load())
	}

	if err := os.WriteFile(filepath.Join(cfg, "server.yaml"), []byte(install.StarterServer+"platform:\n  proxy: {type: caddy, admin: "+caddy.URL+"}\n"), 0o640); err != nil {
		t.Fatal(err)
	}
	if applied, err := s.mgr.Reload(ctx); !applied || err != nil {
		t.Fatalf("applied %v, err %v (%s)", applied, err, s.mgr.Problem())
	}
	if v, err := s.engine.View(ctx); v == nil || err != nil || !s.hasProxy.Load() {
		t.Fatalf("the engine must drive the proxy now: %v %v", v, err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for loads.Load() == 0 && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	if loads.Load() == 0 {
		t.Error("the routes must be loaded into the proxy as soon as the file names it")
	}

	if err := os.WriteFile(filepath.Join(cfg, "server.yaml"), []byte(install.StarterServer), 0o640); err != nil {
		t.Fatal(err)
	}
	if applied, err := s.mgr.Reload(ctx); !applied || err != nil {
		t.Fatalf("applied %v, err %v (%s)", applied, err, s.mgr.Problem())
	}
	if v, _ := s.engine.View(ctx); v != nil || s.hasProxy.Load() {
		t.Errorf("a file without the section has no proxy: %v", v)
	}
}

// The drain waits for the deployments first, then the managed PostgreSQL, the databases and the jobs: the databases cancel
// the backups the scheduler runs, and the scheduler is waited for after them.
func TestDrainWaitsForTheDeploymentsThenPostgresThenTheDatabasesThenTheJobs(t *testing.T) {
	s, _ := testStack(t, install.StarterServer, nil)
	var names []string
	for _, step := range s.drainSteps() {
		names = append(names, step.name)
		if step.timeout <= 0 || step.why == "" {
			t.Errorf("%s: a drain step has a timeout and says what is lost when it runs out", step.name)
		}
	}
	if want := []string{"deployments", "postgres", "databases", "mysql", "jobs"}; !slices.Equal(names, want) {
		t.Errorf("order: %v, want %v", names, want)
	}

	start := time.Now()
	s.beginShutdown()
	s.drain(quietLog())
	if time.Since(start) > 5*time.Second {
		t.Error("an idle agent drains at once")
	}
}
