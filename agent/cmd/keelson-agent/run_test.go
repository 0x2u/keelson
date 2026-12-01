package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/install"
)

const (
	testToken  = "a-token-of-at-least-32-characters-long"
	testSecret = "a-deploy-secret-of-at-least-32-chars!"
)

// fakeDocker serves the few answers of an engine with nothing on it, on a unix socket, and returns the socket's path: what
// the agent asks at its start (the containers and images it made, the engine's identity) gets an empty answer.
func fakeDocker(t *testing.T) string {
	t.Helper()
	sock := filepath.Join(shortTempDir(t), "docker.sock")
	ln, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	srv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/_ping":
			fmt.Fprint(w, "OK")
		case strings.HasSuffix(r.URL.Path, "/info"):
			fmt.Fprint(w, `{"ServerVersion":"27.0.0","OSType":"linux","Architecture":"x86_64","DockerRootDir":"/var/lib/docker"}`)
		case r.Method != http.MethodGet:
			w.WriteHeader(http.StatusNoContent)
		case strings.HasSuffix(r.URL.Path, "/json"):
			fmt.Fprint(w, `[]`)
		default:
			fmt.Fprint(w, `{}`)
		}
	})}
	go srv.Serve(ln)
	t.Cleanup(func() { srv.Close() })
	return sock
}

// agentFiles makes what `run` reads besides the configuration: the token, the deploy secret and a relay file pointing at a
// dashboard. It returns the flags that name them, with the directories of the configuration and of the data.
func agentFiles(t *testing.T, dashboard string) []string {
	t.Helper()
	dir := t.TempDir()
	write := func(name, content string) string {
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
		return path
	}
	config := filepath.Join(dir, "config")
	if err := os.MkdirAll(config, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(config, "server.yaml"), []byte(install.StarterServer), 0o600); err != nil {
		t.Fatal(err)
	}
	return []string{
		"--token-file", write("token", testToken+"\n"),
		"--deploy-secret-file", write("deploy-secret", testSecret+"\n"),
		"--relay-file", write("relay.json", string(machine{Dashboard: dashboard, Credential: "cred", ServerID: "srv-1", Name: "vps"}.relayJSON())),
		"--config-dir", config,
		"--data-dir", filepath.Join(dir, "data"),
		"--docker-socket", fakeDocker(t),
	}
}

// without drops a flag and its value from the arguments.
func without(args []string, flag string) []string {
	var out []string
	for i := 0; i < len(args); i++ {
		if args[i] == flag {
			i++
			continue
		}
		out = append(out, args[i])
	}
	return out
}

func TestRunRefusesToHaveNeitherAListenerNorARelay(t *testing.T) {
	base := agentFiles(t, "http://127.0.0.1:1")
	for name, tc := range map[string]struct {
		args []string
		want string
	}{
		"no listener, no relay":    {append(without(base, "--relay-file"), "--listen="), "--relay-file"},
		"TLS needs a listener":     {append(base, "--listen=", "--tls-cert", "a", "--tls-key", "b"), "listener"},
		"a relay file that is not": {append(without(base, "--relay-file"), "--listen=", "--relay-file", filepath.Join(t.TempDir(), "missing.json")), "--relay-file"},
		"plain http off loopback":  {append(base, "--listen", "0.0.0.0:1"), "--allow-insecure-http"},
		"no deploy secret":         {append(without(base, "--deploy-secret-file"), "--listen="), "deploy secret"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Setenv("KEELSON_DEPLOY_SECRET", "")
			err := run(context.Background(), tc.args)
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Errorf("got %v, want a refusal that mentions %q", err, tc.want)
			}
		})
	}

	bad := filepath.Join(t.TempDir(), "relay.json")
	os.WriteFile(bad, []byte(`{"dashboard":"https://x"}`), 0o600)
	err := run(context.Background(), append(without(base, "--relay-file"), "--listen=", "--relay-file", bad))
	if err == nil || !strings.Contains(err.Error(), "not a relay file") || !strings.Contains(err.Error(), bad) {
		t.Errorf("a relay file without a credential must be named: %v", err)
	}
}

// A configuration the agent cannot load stops it at the start, naming the directory.
func TestRunRefusesAnInvalidConfiguration(t *testing.T) {
	args := agentFiles(t, "http://127.0.0.1:1")
	dir := args[slicesIndex(args, "--config-dir")+1]
	os.WriteFile(filepath.Join(dir, "server.yaml"), []byte("schema: 2\nkind: server\nplatforme: {}\n"), 0o600)
	err := run(context.Background(), args)
	if err == nil || !strings.Contains(err.Error(), dir) || !strings.Contains(err.Error(), "platforme") {
		t.Errorf("got %v", err)
	}
}

// A credential the API refuses stops the agent before it starts anything: the data directory is not even created.
func TestRunChecksTheCredentialsBeforeStartingAnything(t *testing.T) {
	for name, tc := range map[string]struct {
		token, secret, want string
	}{
		"short token":  {"short", testSecret, "api token"},
		"short secret": {testToken, "short", "deploy secret"},
		"same":         {testToken, testToken, "differ"},
	} {
		t.Run(name, func(t *testing.T) {
			args := agentFiles(t, "http://127.0.0.1:1")
			os.WriteFile(args[slicesIndex(args, "--token-file")+1], []byte(tc.token), 0o600)
			os.WriteFile(args[slicesIndex(args, "--deploy-secret-file")+1], []byte(tc.secret), 0o600)
			err := run(context.Background(), args)
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("got %v, want a refusal that mentions %q", err, tc.want)
			}
			if _, err := os.Stat(args[slicesIndex(args, "--data-dir")+1]); !os.IsNotExist(err) {
				t.Errorf("the agent started before it checked the credentials: %v", err)
			}
		})
	}
}

func slicesIndex(s []string, v string) int {
	for i, x := range s {
		if x == v {
			return i
		}
	}
	return -1
}

// relayDashboard is a dashboard's relay API with one request to send down the stream and a place to collect the answer.
type relayDashboard struct {
	*httptest.Server
	mu       sync.Mutex
	status   map[string]int // request id -> answer status
	answered chan string
	revoke   bool
}

func newRelayDashboard(t *testing.T, requests map[string]string) *relayDashboard {
	d := &relayDashboard{status: map[string]int{}, answered: make(chan string, 8)}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/relay/connect", func(w http.ResponseWriter, r *http.Request) {
		if d.revoke {
			http.Error(w, "unknown", http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/x-ndjson")
		fmt.Fprintln(w, `{"type":"hello"}`)
		for id, path := range requests {
			line, _ := json.Marshal(map[string]any{"type": "request", "id": id, "method": "GET", "path": path, "headers": map[string]string{}})
			fmt.Fprintf(w, "%s\n", line)
		}
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	})
	mux.HandleFunc("POST /api/relay/response/{id}", func(w http.ResponseWriter, r *http.Request) {
		if s := r.Header.Get("X-Relay-Status"); s != "" {
			n, _ := strconv.Atoi(s)
			d.mu.Lock()
			d.status[r.PathValue("id")] = n
			d.mu.Unlock()
		}
		if r.Header.Get("X-Relay-End") != "" {
			d.answered <- r.PathValue("id")
		}
	})
	d.Server = httptest.NewServer(mux)
	t.Cleanup(d.Close)
	return d
}

// A server installed with `install --connect` runs `run --relay-file F --listen=`: the dashboard's requests are answered by
// the same handler a listener would use (here the token check answers one, the health route the other), and the process
// stops cleanly when told to.
func TestRunAnswersTheDashboardOverTheRelayWithoutAListener(t *testing.T) {
	d := newRelayDashboard(t, map[string]string{"a1": "/v2/health", "b2": "/v2/info"})
	args := append(agentFiles(t, d.URL), "--listen=")

	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	done := make(chan error, 1)
	go func() { done <- run(ctx, args) }()

	for range 2 {
		select {
		case <-d.answered:
		case err := <-done:
			t.Fatalf("run ended early: %v", err)
		case <-time.After(15 * time.Second):
			t.Fatal("the dashboard got no answer over the relay")
		}
	}
	d.mu.Lock()
	info, health := d.status["b2"], d.status["a1"]
	d.mu.Unlock()
	if info != http.StatusUnauthorized {
		t.Errorf("a request without the token must be refused by the agent's own authentication, got %d", info)
	}
	if health != http.StatusOK {
		t.Errorf("health is answered, got %d", health)
	}

	stop()
	select {
	case err := <-done:
		if err != nil {
			t.Errorf("a shutdown is not an error: %v", err)
		}
	case <-time.After(30 * time.Second):
		t.Fatal("run did not stop")
	}
}

// A dashboard that forgot this server would refuse it again at every restart: the process exits with the status the unit
// does not restart on, and says what to do.
func TestRunStopsForGoodWhenTheDashboardDoesNotKnowTheServer(t *testing.T) {
	d := newRelayDashboard(t, nil)
	d.revoke = true
	args := append(agentFiles(t, d.URL), "--listen=")

	err := run(context.Background(), args)
	var exit *exitError
	if !errors.As(err, &exit) || exit.code != install.ExitStopRestarting || !strings.Contains(err.Error(), "uninstall") {
		t.Fatalf("got %v", err)
	}
}
