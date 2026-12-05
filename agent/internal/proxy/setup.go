package proxy

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/sysinfo"
)

// The Caddy the agent starts for a server that has none. The names are fixed: they are how the agent recognises its own.
const (
	// Container is the Caddy container the agent owns. It runs on the host network, so that it owns ports 80 and 443 and
	// reaches the loopback where the agent publishes each version of a service.
	Container = "keelson-proxy"
	// Image is the image of the container; the tag follows Caddy 2.
	Image = "caddy:2-alpine"
	// DataVolume holds the certificates and ConfigVolume Caddy's autosaved configuration: both outlive the container.
	DataVolume   = "keelson-proxy-data"
	ConfigVolume = "keelson-proxy-config"
	// AccessLogDir is mounted at the same path in the container and on the host: Caddy writes the access log there and the
	// agent reads it (see platform.proxy.access_log).
	AccessLogDir = "/var/log/caddy"
	// AccessLog is the access log the agent asks Caddy for when it starts one.
	AccessLog = AccessLogDir + "/access.log"

	// ownerLabel is on the container and on its volumes: it is what makes them the agent's. A container of the same name
	// without it is somebody else's and is never touched.
	ownerLabel = "keelson.proxy"
)

// Where a Caddy that serves HTTP and HTTPS listens.
const (
	httpPort  = 80
	httpsPort = 443
)

// SetupError is a refusal or a failure to make the machine ready to serve. Msg is a sentence for a person that says what is
// wrong and what to do; it is safe to show. Err is the cause, for the log.
type SetupError struct {
	Code   apitypes.ErrorCode
	Reason apitypes.ErrorReason
	Msg    string
	Err    error
}

func (e *SetupError) Error() string { return e.Msg }
func (e *SetupError) Unwrap() error { return e.Err }

// ContainerEngine is the part of the container engine Setup needs.
type ContainerEngine interface {
	ListContainers(ctx context.Context, all bool) ([]docker.Container, error)
	Inspect(ctx context.Context, id string) (*docker.Detail, error)
	Logs(ctx context.Context, id string, opt docker.LogOptions, fn func(docker.LogLine) error) error
	Create(ctx context.Context, spec docker.ContainerSpec) (string, error)
	Start(ctx context.Context, id string) error
	Remove(ctx context.Context, id string) error
	ListImages(ctx context.Context, repo string) ([]docker.Image, error)
	Pull(ctx context.Context, repo, ref, auth string, progress func(string)) error
	EnsureVolume(ctx context.Context, name string, labels map[string]string) (bool, error)
}

// SetupOptions configures a Setup.
type SetupOptions struct {
	// DataDir is the agent's data directory: its `sites` directory, where static and files services are published, is
	// mounted read-only at the same path in the container. Empty mounts nothing.
	DataDir string
	// Admin is where the admin API of a container the agent starts answers; model.DefaultProxyAdmin when empty.
	Admin string
	// ProcDir is /proc, where the listening ports are read; sysinfo.ProcDir() when empty.
	ProcDir string
	// Wait is how long a Caddy that was started is given to answer (30 seconds when zero), Poll how often it is asked.
	Wait, Poll time.Duration
	Log        *slog.Logger
}

// Setup makes a machine ready to serve routes: it starts the Caddy container the agent owns and tells whether it runs. It
// never touches a container it did not create.
type Setup struct {
	eng  ContainerEngine
	o    SetupOptions
	http *http.Client
	// mu is held while the container is being made or repaired: one at a time.
	mu sync.Mutex
}

// NewSetup returns a Setup over a container engine.
func NewSetup(eng ContainerEngine, o SetupOptions) *Setup {
	if o.Admin == "" {
		o.Admin = model.DefaultProxyAdmin
	}
	if o.Wait == 0 {
		o.Wait = 30 * time.Second
	}
	if o.Poll == 0 {
		o.Poll = 250 * time.Millisecond
	}
	if o.Log == nil {
		o.Log = slog.Default()
	}
	return &Setup{eng: eng, o: o, http: &http.Client{Timeout: 2 * time.Second}}
}

// SetupState is what a machine has today.
type SetupState struct {
	// Admin is the address of the admin API that was asked.
	Admin string
	// Answering is whether it answers.
	Answering bool
	// Container is the container the agent owns; nil when there is none.
	Container *ContainerInfo
}

// ContainerInfo describes the container the agent owns.
type ContainerInfo struct {
	Name, Image string
	// State is the engine's: running, restarting, exited, created.
	State string
}

// Action is what Ensure did.
type Action int

// What Ensure can have done.
const (
	// Nothing: the agent's Caddy runs and answers.
	Nothing Action = iota
	// Created: the container did not exist and was made and started.
	Created
	// Started: the container existed and was not running; it was started.
	Started
	// External: a Caddy that is not the agent's answers; nothing was started.
	External
)

// Ensured is the answer of Ensure.
type Ensured struct {
	Action    Action
	Container string
	Image     string
}

// adminOf says which admin address a request is about, and whether it is the one a container of the agent answers on. An
// empty admin is the default one.
func (s *Setup) adminOf(admin string) (url string, ours bool) {
	if admin == "" {
		return s.o.Admin, true
	}
	return strings.TrimRight(admin, "/"), strings.TrimRight(admin, "/") == strings.TrimRight(s.o.Admin, "/")
}

// State reads what the machine has: the agent's container and whether the admin API at admin answers (the default address
// when empty). It changes nothing.
func (s *Setup) State(ctx context.Context, admin string) (SetupState, error) {
	url, _ := s.adminOf(admin)
	out := SetupState{Admin: url}
	d, err := s.inspect(ctx)
	if err != nil {
		var se *SetupError
		if errors.As(err, &se) && se.Reason == apitypes.ReasonProxyForeignContainer {
			d, err = nil, nil // somebody else's container is not ours to report
		} else {
			return out, err
		}
	}
	if d != nil {
		out.Container = &ContainerInfo{Name: d.Name, Image: d.Image, State: d.State.Status}
	}
	out.Answering = s.answers(ctx, url)
	return out, nil
}

// Ensure makes sure a Caddy answers on the admin address: it starts the agent's container when none answers, and repairs it
// when it exists and does not run. admin is the address the server file names, empty when it names none. A Caddy that is not
// the agent's and already answers is left alone (External). Ensure is safe to repeat.
func (s *Setup) Ensure(ctx context.Context, admin string) (Ensured, error) {
	if !s.mu.TryLock() {
		return Ensured{}, &SetupError{Code: apitypes.CodeBusy, Msg: "The proxy is already being set up: try again in a moment."}
	}
	defer s.mu.Unlock()

	url, ours := s.adminOf(admin)
	d, err := s.inspect(ctx)
	if err != nil {
		return Ensured{}, err
	}
	answering := s.answers(ctx, url)
	switch {
	case !ours && answering:
		return Ensured{Action: External}, nil
	case !ours:
		return Ensured{}, &SetupError{Code: apitypes.CodeConflict, Reason: apitypes.ReasonProxyCustomAdmin,
			Msg: fmt.Sprintf("The server file points the proxy at %s, where nothing answers, and the agent only starts a Caddy for the default address (%s). Start that Caddy yourself, or remove \"admin\" from platform.proxy.", url, s.o.Admin)}
	case answering && (d == nil || !running(d)):
		// Somebody else's Caddy holds the admin address: the agent's own, when it exists, is stopped and stays so.
		return Ensured{Action: External}, nil
	case d != nil && running(d):
		if answering {
			return Ensured{Action: Nothing, Container: Container, Image: d.Image}, nil
		}
		if err := s.waitAnswering(ctx, url); err != nil {
			return Ensured{}, err
		}
		return Ensured{Action: Nothing, Container: Container, Image: d.Image}, nil
	}

	// A Caddy has to be started, and it needs ports 80 and 443.
	if err := s.checkPorts(ctx); err != nil {
		return Ensured{}, err
	}
	action := Started
	image := Image
	if d == nil {
		if err := s.create(ctx); err != nil {
			return Ensured{}, err
		}
		action = Created
	} else {
		image = d.Image
	}
	if err := s.eng.Start(ctx, Container); err != nil {
		if action == Created {
			s.undo(ctx)
		}
		return Ensured{}, engineFailure("start "+Container, err)
	}
	s.o.Log.Info("started the proxy container", "container", Container, "image", image, "created", action == Created)
	if err := s.waitAnswering(ctx, url); err != nil {
		if action == Created {
			// A container that never worked would restart in a loop; the volumes stay, so the next attempt starts clean.
			s.undo(ctx)
		}
		return Ensured{}, err
	}
	return Ensured{Action: action, Container: Container, Image: image}, nil
}

func running(d *docker.Detail) bool { return d.State.Running && !d.State.Restarting }

// inspect reads the agent's container: nil when there is none, a SetupError when a container of that name is somebody else's.
func (s *Setup) inspect(ctx context.Context) (*docker.Detail, error) {
	d, err := s.eng.Inspect(ctx, Container)
	if docker.IsNotFound(err) {
		return nil, nil
	}
	if err != nil {
		return nil, engineFailure("read "+Container, err)
	}
	if d.Labels[ownerLabel] != "true" {
		return nil, &SetupError{Code: apitypes.CodeConflict, Reason: apitypes.ReasonProxyForeignContainer,
			Msg: fmt.Sprintf("A container named %s exists and is not the agent's. Rename or remove it (docker rm -f %s), then enable the proxy again.", Container, Container)}
	}
	return d, nil
}

// answers asks the admin API for its configuration: a Caddy that is up gives it.
func (s *Setup) answers(ctx context.Context, admin string) bool {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, admin+"/config/", nil)
	if err != nil {
		return false
	}
	resp, err := s.http.Do(req)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 1<<20))
	return resp.StatusCode == http.StatusOK
}

// waitAnswering waits for the container to answer on the admin API, and explains it when it does not.
func (s *Setup) waitAnswering(ctx context.Context, admin string) error {
	deadline := time.Now().Add(s.o.Wait)
	for {
		if s.answers(ctx, admin) {
			return nil
		}
		d, err := s.eng.Inspect(ctx, Container)
		switch {
		case err != nil:
			return engineFailure("read "+Container, err)
		case d.State.Restarting || !d.State.Running:
			return s.crashed(ctx, d)
		}
		if !time.Now().Before(deadline) {
			return &SetupError{Code: apitypes.CodeUnavailable, Reason: apitypes.ReasonProxyCaddyFailed,
				Msg: fmt.Sprintf("The container %s runs and its admin API (%s) does not answer after %s. Look at \"docker logs %s\" for the reason.", Container, admin, s.o.Wait, Container)}
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(s.o.Poll):
		}
	}
}

var addressInUse = regexp.MustCompile(`:(\d+): bind: address already in use`)

// crashed explains a container that stopped or restarts in a loop: a port that is taken is the usual reason, and is read from
// what Caddy printed.
func (s *Setup) crashed(ctx context.Context, d *docker.Detail) error {
	var tail []string
	_ = s.eng.Logs(ctx, Container, docker.LogOptions{Tail: "40"}, func(l docker.LogLine) error {
		tail = append(tail, l.Line)
		return nil
	})
	var ports []int
	for _, line := range tail {
		if m := addressInUse.FindStringSubmatch(line); m != nil {
			if p, err := strconv.Atoi(m[1]); err == nil && !containsInt(ports, p) {
				ports = append(ports, p)
			}
		}
	}
	if len(ports) > 0 {
		sort.Ints(ports)
		return s.portsBusy(ctx, ports)
	}
	return &SetupError{Code: apitypes.CodeUnavailable, Reason: apitypes.ReasonProxyCaddyFailed,
		Msg: fmt.Sprintf("The container %s stopped right after it started (exit code %d). Look at \"docker logs %s\" for the reason.", Container, d.State.ExitCode, Container)}
}

func containsInt(list []int, n int) bool {
	for _, v := range list {
		if v == n {
			return true
		}
	}
	return false
}

// checkPorts refuses when something listens on port 80 or 443. Where the sockets cannot be read it lets Caddy find out: a
// port that is taken is then read from what Caddy printed (see crashed).
func (s *Setup) checkPorts(ctx context.Context) error {
	proc := s.o.ProcDir
	if proc == "" {
		proc = sysinfo.ProcDir()
	}
	busy := listening(proc, httpPort, httpsPort)
	if len(busy) == 0 {
		return nil
	}
	return s.portsBusy(ctx, busy)
}

// listening returns which of ports have a TCP socket in the listening state, read from /proc/net/tcp and tcp6. Nothing is
// returned for a machine whose sockets cannot be read.
func listening(proc string, ports ...int) []int {
	var found []int
	for _, name := range []string{"tcp", "tcp6"} {
		f, err := os.Open(filepath.Join(proc, "net", name))
		if err != nil {
			continue
		}
		sc := bufio.NewScanner(f)
		sc.Scan() // the header
		for sc.Scan() {
			fields := strings.Fields(sc.Text())
			if len(fields) < 4 || fields[3] != "0A" { // 0A is TCP_LISTEN
				continue
			}
			_, hexPort, ok := strings.Cut(fields[1], ":")
			if !ok {
				continue
			}
			p, err := strconv.ParseUint(hexPort, 16, 32)
			if err == nil && containsInt(ports, int(p)) && !containsInt(found, int(p)) {
				found = append(found, int(p))
			}
		}
		f.Close()
	}
	sort.Ints(found)
	return found
}

// portsBusy builds the refusal for ports that something else holds, naming the container that holds them when the engine
// says which: one that publishes the port, or else those on the host network, which could.
func (s *Setup) portsBusy(ctx context.Context, busy []int) error {
	what := "Port " + strconv.Itoa(busy[0]) + " is"
	if len(busy) > 1 {
		what = "Ports " + joinInts(busy) + " are"
	}
	var holders, suspects []string
	if list, err := s.eng.ListContainers(ctx, false); err == nil {
		for _, c := range list {
			if c.Name == Container {
				continue
			}
			published := false
			for _, p := range c.Ports {
				if containsInt(busy, int(p.PublicPort)) {
					published = true
				}
			}
			if published {
				holders = append(holders, c.Name)
				continue
			}
			if d, err := s.eng.Inspect(ctx, c.ID); err == nil && containsString(d.Networks, "host") {
				suspects = append(suspects, c.Name)
			}
		}
	}
	var msg string
	switch {
	case len(holders) > 0:
		msg = fmt.Sprintf("%s already in use by the %s. Stop it (docker stop %s), or free the port some other way, then enable the proxy again.", what, containerNoun(holders), strings.Join(holders, " "))
	case len(suspects) > 0:
		msg = fmt.Sprintf("%s already in use, probably by the %s, which runs on the host network. Stop it (docker stop %s), or free the port some other way, then enable the proxy again.", what, containerNoun(suspects), strings.Join(suspects, " "))
	default:
		msg = what + " already in use by another program on this server (\"sudo ss -ltnp\" shows which). Stop it, then enable the proxy again."
	}
	return &SetupError{Code: apitypes.CodeConflict, Reason: apitypes.ReasonProxyPortsBusy, Msg: msg}
}

func containerNoun(names []string) string {
	if len(names) == 1 {
		return "container " + names[0]
	}
	return "containers " + strings.Join(names, ", ")
}

func joinInts(list []int) string {
	parts := make([]string, len(list))
	for i, n := range list {
		parts[i] = strconv.Itoa(n)
	}
	return strings.Join(parts[:len(parts)-1], ", ") + " and " + parts[len(parts)-1]
}

func containsString(list []string, s string) bool {
	for _, v := range list {
		if v == s {
			return true
		}
	}
	return false
}

// create makes the container: the image (pulled when the engine does not have it), the volumes and the container itself.
func (s *Setup) create(ctx context.Context) error {
	if err := s.ensureImage(ctx); err != nil {
		return err
	}
	labels := map[string]string{ownerLabel: "true"}
	binds := []string{DataVolume + ":/data", ConfigVolume + ":/config", AccessLogDir + ":" + AccessLogDir}
	for _, v := range []string{DataVolume, ConfigVolume} {
		if _, err := s.eng.EnsureVolume(ctx, v, labels); err != nil {
			return engineFailure("create the volume "+v, err)
		}
	}
	if s.o.DataDir != "" {
		// Made by the agent, which can write in it: left to the engine, the directory would be the engine's (root's) and the
		// agent could not publish a site in it.
		sites := filepath.Join(s.o.DataDir, "sites")
		if err := os.MkdirAll(sites, 0o755); err != nil {
			return &SetupError{Code: apitypes.CodeInternal, Msg: "The agent could not create its sites directory.", Err: err}
		}
		binds = append(binds, sites+":"+sites+":ro")
	}
	spec := docker.ContainerSpec{
		Name: Container, Image: Image, Labels: labels,
		NetworkMode: "host", RestartPolicy: "unless-stopped", Binds: binds, StopTimeout: 10,
		LogDriver: "json-file", LogMaxSize: "10m", LogMaxFile: 3,
	}
	if _, err := s.eng.Create(ctx, spec); err != nil {
		return engineFailure("create "+Container, err)
	}
	return nil
}

// ensureImage pulls the image unless the engine has it.
func (s *Setup) ensureImage(ctx context.Context) error {
	repo, tag, _ := strings.Cut(Image, ":")
	if images, err := s.eng.ListImages(ctx, repo); err == nil {
		for _, img := range images {
			for _, t := range img.RepoTags {
				if t == Image {
					return nil
				}
			}
		}
	}
	s.o.Log.Info("pulling the proxy image", "image", Image)
	if err := s.eng.Pull(ctx, repo, tag, "", nil); err != nil {
		return &SetupError{Code: apitypes.CodeUnavailable, Reason: apitypes.ReasonProxyImagePull, Err: err,
			Msg: fmt.Sprintf("Docker could not pull %s (%s). Check that this server can reach Docker Hub, or pull the image by hand (docker pull %s), then enable the proxy again.", Image, pullReason(err), Image)}
	}
	return nil
}

// pullReason says in a few words why a pull failed, from what the engine reported: the registry's own text is long and says
// the same thing in the vocabulary of its transport.
func pullReason(err error) string {
	text := strings.ToLower(err.Error())
	var de *docker.Error
	if errors.As(err, &de) {
		text = strings.ToLower(de.Message)
	}
	for _, c := range []struct{ needle, reason string }{
		{"toomanyrequests", "Docker Hub's pull limit is reached"},
		{"rate limit", "Docker Hub's pull limit is reached"},
		{"no such host", "the registry's name does not resolve"},
		{"i/o timeout", "the registry does not answer in time"},
		{"deadline exceeded", "the registry does not answer in time"},
		{"connection refused", "the registry refuses the connection"},
		{"network is unreachable", "the network is unreachable"},
		{"tls", "the connection to the registry failed"},
		{"manifest unknown", "the image or its tag does not exist"},
		{"not found", "the image or its tag does not exist"},
		{"unauthorized", "the registry refuses access"},
		{"denied", "the registry refuses access"},
		{"no space left", "the disk is full"},
	} {
		if strings.Contains(text, c.needle) {
			return c.reason
		}
	}
	return "the engine says: " + brief(err)
}

// undo removes the container of a start that failed.
func (s *Setup) undo(ctx context.Context) {
	rm, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
	defer cancel()
	if err := s.eng.Remove(rm, Container); err != nil && !docker.IsNotFound(err) {
		s.o.Log.Warn("could not remove the proxy container that failed to start", "err", err)
	}
}

// engineFailure turns an error of the engine into a refusal that says what to check.
func engineFailure(doing string, err error) error {
	msg := "The container engine does not answer. Check that Docker runs and that the keelson account may use it (it must be in the docker group)."
	var de *docker.Error
	if errors.As(err, &de) {
		msg = fmt.Sprintf("The container engine refused to %s (%s). Check that Docker runs and that the keelson account may use it (it must be in the docker group).", doing, brief(err))
	}
	return &SetupError{Code: apitypes.CodeUnavailable, Reason: apitypes.ReasonProxyEngine, Msg: msg, Err: err}
}

// brief is the first line of what an error says, cut to a length a sentence can carry.
func brief(err error) string {
	var de *docker.Error
	text := err.Error()
	if errors.As(err, &de) {
		text = de.Message
	}
	text, _, _ = strings.Cut(strings.TrimSpace(text), "\n")
	if len(text) > 160 {
		text = text[:160] + "..."
	}
	return strings.TrimRight(text, ".")
}
