package platformdb

import (
	"cmp"
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"net/http"
	"os"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
)

// host is a Docker engine that keeps its containers and volumes, and fails the test when two servers run on the same data.
type host struct {
	t  *testing.T
	mu sync.Mutex
	// containers are those that exist; volumes maps each volume to the major version of the data in it, 0 while empty.
	containers map[string]*box
	volumes    map[string]int
	// log is what was done, in order: "start keelson-postgres on keelson-postgres-data (16)".
	log []string
	// answer says what a throwaway container prints and its exit code; nil answers as a healthy server.
	answer func(spec docker.ContainerSpec) ([]string, int, bool)
	// images is the version each tag names on this machine, 16.4 for one it does not say; registry what a pull brings; sick
	// the versions that exit as soon as they start.
	images, registry map[string]string
	sick             map[string]bool
}

type box struct {
	spec    docker.ContainerSpec
	running bool
	// version is the image it was made of.
	version string
}

// version is what a tag names. The caller holds the lock.
func (h *host) version(image string) string { return cmp.Or(h.images[image], "16.4") }

func (b *box) volume() string {
	for _, bind := range b.spec.Binds {
		if v, ok := strings.CutSuffix(bind, ":"+dataMount); ok {
			return v
		}
	}
	return ""
}

func newHost(t *testing.T) *host {
	return &host{t: t, containers: map[string]*box{}, volumes: map[string]int{}, images: map[string]string{}}
}

func missing() error { return &docker.Error{Status: http.StatusNotFound, Message: "no such container"} }

func (h *host) Create(_ context.Context, spec docker.ContainerSpec) (string, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.containers[spec.Name] != nil {
		return "", fmt.Errorf("the name %s is taken", spec.Name)
	}
	h.containers[spec.Name] = &box{spec: spec, version: h.version(spec.Image)}
	return spec.Name, nil
}

func (h *host) Start(_ context.Context, id string) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	b := h.containers[id]
	if b == nil {
		return missing()
	}
	v := b.volume()
	if v == "" {
		return nil
	}
	for name, other := range h.containers {
		if name != id && other.running && other.volume() == v {
			h.t.Errorf("%s starts on %s while %s runs on it", id, v, name)
		}
	}
	major := majorOf(b.spec.Image)
	if h.volumes[v] == 0 {
		h.volumes[v] = major
	}
	if h.volumes[v] != major {
		return fmt.Errorf("the data are of version %d, not %d", h.volumes[v], major)
	}
	b.running = !h.sick[b.version]
	h.log = append(h.log, fmt.Sprintf("start %s on %s (%d)", id, strings.TrimPrefix(v, Volume), major))
	return nil
}

func (h *host) Stop(_ context.Context, id string, _ int) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.containers[id] == nil {
		return missing()
	}
	h.containers[id].running = false
	h.log = append(h.log, "stop "+id)
	return nil
}

func (h *host) Remove(ctx context.Context, id string) error { return h.RemoveThrowaway(ctx, id) }

func (h *host) RemoveThrowaway(_ context.Context, id string) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.containers[id] == nil {
		return missing()
	}
	delete(h.containers, id)
	return nil
}

func (h *host) run(id string) ([]string, int) {
	h.mu.Lock()
	spec := h.containers[id].spec
	h.mu.Unlock()
	if h.answer != nil {
		if lines, code, ok := h.answer(spec); ok {
			return lines, code
		}
	}
	cmd := strings.Join(spec.Cmd, " ")
	switch {
	case strings.HasPrefix(cmd, "df "):
		return []string{"Filesystem 1024-blocks Used Available Capacity Mounted on", "/dev/sda 100000000 1 90000000 1% /target"}, 0
	case strings.Contains(cmd, "PG_VERSION"):
		h.mu.Lock()
		defer h.mu.Unlock()
		volume, _, _ := strings.Cut(spec.Binds[0], ":")
		return []string{fmt.Sprint(h.volumes[volume])}, 0
	case strings.Contains(cmd, "server_version"):
		h.mu.Lock()
		defer h.mu.Unlock()
		b := h.containers[Container]
		if b == nil || !b.running {
			return []string{"psql: error: connection refused"}, 2
		}
		return []string{b.version + "|1000000"}, 0
	case strings.Contains(cmd, "FROM pg_database WHERE NOT datistemplate"):
		return []string{hex.EncodeToString([]byte("shop-db"))}, 0
	case strings.Contains(cmd, "count(*)"):
		return []string{"public.orders 3"}, 0
	}
	return nil, 0
}

func (h *host) Wait(_ context.Context, id string) (int, error) {
	_, code := h.run(id)
	return code, nil
}

func (h *host) Logs(_ context.Context, id string, _ docker.LogOptions, fn func(docker.LogLine) error) error {
	lines, _ := h.run(id)
	for _, l := range lines {
		if err := fn(docker.LogLine{Line: l}); err != nil {
			return err
		}
	}
	return nil
}

func (h *host) ListImages(context.Context, string) ([]docker.Image, error) { return nil, nil }
func (h *host) Pull(_ context.Context, repo, tag, _ string, _ func(string)) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	if v := h.registry[repo+":"+tag]; v != "" {
		h.images[repo+":"+tag] = v
	}
	return nil
}
func (h *host) ImageID(_ context.Context, ref string) (string, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	return "sha256:" + h.version(ref), nil
}
func (h *host) Rename(_ context.Context, id, name string) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.containers[id] == nil {
		return missing()
	}
	if h.containers[name] != nil {
		return fmt.Errorf("the name %s is taken", name)
	}
	h.containers[name], h.containers[id] = h.containers[id], nil
	delete(h.containers, id)
	return nil
}
func (h *host) EnsureNetwork(context.Context, string, map[string]string) (bool, error) {
	return false, nil
}
func (h *host) ConnectNetwork(context.Context, string, string) error { return nil }
func (h *host) PutFile(context.Context, string, string, string, []byte, int, int, int64) error {
	return nil
}

func (h *host) EnsureVolume(_ context.Context, name string, _ map[string]string) (bool, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if _, ok := h.volumes[name]; ok {
		return false, nil
	}
	h.volumes[name] = 0
	return true, nil
}

func (h *host) VolumeExists(_ context.Context, name string) (bool, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	_, ok := h.volumes[name]
	return ok, nil
}

func (h *host) RemoveVolume(_ context.Context, name string) (bool, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, b := range h.containers {
		if b.volume() == name {
			return false, errors.New("the volume is in use")
		}
	}
	_, ok := h.volumes[name]
	delete(h.volumes, name)
	return ok, nil
}

func (h *host) Inspect(_ context.Context, id string) (*docker.Detail, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	b := h.containers[id]
	if b == nil {
		return nil, missing()
	}
	d := &docker.Detail{Image: b.spec.Image, ImageID: "sha256:" + b.version, MemoryLimit: b.spec.Memory, Labels: b.spec.Labels, State: docker.State{Status: "exited"}}
	for _, p := range b.spec.Ports {
		private, _ := strconv.Atoi(p.ContainerPort)
		public, _ := strconv.Atoi(p.HostPort)
		d.ConfiguredPorts = append(d.ConfiguredPorts, docker.Port{PrivatePort: uint16(private), PublicPort: uint16(public)})
	}
	if b.running {
		d.State = docker.State{Status: "running", Running: true, Health: "healthy"}
	}
	return d, nil
}

// served is the version and the volume the instance runs on, "" when it does not run.
func (h *host) served() string {
	h.mu.Lock()
	defer h.mu.Unlock()
	b := h.containers[Container]
	if b == nil || !b.running {
		return ""
	}
	return fmt.Sprintf("%d on %s", majorOf(b.spec.Image), b.volume())
}

func (h *host) names() (containers, volumes []string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	return slices.Sorted(maps.Keys(h.containers)), slices.Sorted(maps.Keys(h.volumes))
}

const before = "16 on " + Volume

// upgradeManager is a manager of the host, with one managed database declared.
func upgradeManager(t *testing.T, h *host, dir string, server *model.Server) *Manager {
	t.Helper()
	m := New(Options{Engine: h, DataDir: dir, Log: slog.New(slog.DiscardHandler)})
	m.pollEvery = time.Millisecond
	m.Reload([]model.Instance{databaseInstance(shopDB, &model.Database{Engine: "postgres", Managed: true})}, server)
	return m
}

// upgradeTo upgrades and waits for the end.
func upgradeTo(t *testing.T, m *Manager, to int, tryOnly bool) *Upgrade {
	t.Helper()
	if err := m.StartUpgrade(t.Context(), to, tryOnly); err != nil {
		t.Fatal(err)
	}
	end, err := m.beginWhenFree(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	end()
	return m.recorded().Upgrade
}

func TestAnUpgradeMovesTheInstanceAndKeepsTheOldData(t *testing.T) {
	h := newHost(t)
	m := upgradeManager(t, h, t.TempDir(), nil)
	var told []int
	m.moved = func(v int) { told = append(told, v) }
	m.Reconcile(t.Context())
	if got := h.served(); got != before {
		t.Fatalf("the instance runs %q", got)
	}
	u := upgradeTo(t, m, 18, false)
	if u.Phase != UpgradeDone || u.Error != "" || u.EndedAt.IsZero() {
		t.Fatalf("%+v", u)
	}
	r := m.recorded()
	if !slices.Equal(told, []int{18}) {
		t.Errorf("the server file is told %v", told)
	}
	if h.served() != "18 on "+r.Volume || r.Volume == Volume || r.Version != 18 || m.Major() != 18 {
		t.Errorf("served %q, record %+v", h.served(), r)
	}
	if _, volumes := h.names(); !slices.Equal(volumes, []string{Volume, r.Volume}) || r.Previous == nil || r.Previous.Volume != Volume || r.Previous.Version != 16 {
		t.Errorf("volumes %v, previous %+v", volumes, r.Previous)
	}

	// The server file still says 16, and the agent starts again: the data decide.
	m = upgradeManager(t, h, m.dir, nil)
	m.Reconcile(t.Context())
	if h.served() != "18 on "+r.Volume {
		t.Errorf("after a restart: %q", h.served())
	}
	// Another upgrade would have nowhere to keep a second set of old data.
	var clash *ConflictError
	if err := m.StartUpgrade(t.Context(), 19, false); !errors.As(err, &clash) {
		t.Errorf("with old data kept: %v", err)
	}

	if err := m.Revert(t.Context(), 16); err != nil || h.served() != before {
		t.Fatalf("revert: %v, %q", err, h.served())
	}
	if err := m.DropPrevious(t.Context()); err != nil {
		t.Fatal(err)
	}
	if _, volumes := h.names(); !slices.Equal(volumes, []string{Volume}) || h.served() != before {
		t.Errorf("volumes %v, served %q", volumes, h.served())
	}
}

func TestATrialInterruptsNothing(t *testing.T) {
	for name, fails := range map[string]bool{"works": false, "fails": true} {
		t.Run(name, func(t *testing.T) {
			h := newHost(t)
			m := upgradeManager(t, h, t.TempDir(), nil)
			m.Reconcile(t.Context())
			h.answer = func(spec docker.ContainerSpec) ([]string, int, bool) {
				if fails && strings.Contains(strings.Join(spec.Cmd, " "), "pg_dump -h") {
					return []string{`psql:<stdin>:12: ERROR:  extension "old" is not available`}, 3, true
				}
				return nil, 0, false
			}
			// One that fails never gets past the trial, whatever was asked.
			u := upgradeTo(t, m, 17, !fails)
			if fails != (u.Phase == UpgradeFailed && strings.Contains(u.Error, `extension "old" is not available`)) {
				t.Errorf("%+v", u)
			}
			if slices.Contains(h.log, "stop "+Container) || h.served() != before {
				t.Errorf("the instance was touched: %v", h.log)
			}
			if containers, volumes := h.names(); !slices.Equal(containers, []string{Container}) || !slices.Equal(volumes, []string{Volume}) {
				t.Errorf("left behind: %v %v", containers, volumes)
			}
		})
	}
}

func TestAnUpgradeThatFailsWithTheInstanceStoppedStartsItAgainOnItsData(t *testing.T) {
	for name, breaks := range map[string]func(spec docker.ContainerSpec) ([]string, int, bool){
		"the copy": func(spec docker.ContainerSpec) ([]string, int, bool) {
			return []string{"pg_dump: error: could not read"}, 1, slices.Contains(spec.Env, "FROM_HOST="+upgradeSource)
		},
		"the rows": func(spec docker.ContainerSpec) ([]string, int, bool) {
			cmd := strings.Join(spec.Cmd, " ")
			return []string{"public.orders 2"}, 0, strings.Contains(cmd, "count(*)") && strings.Contains(cmd, upgradeTarget)
		},
	} {
		t.Run(name, func(t *testing.T) {
			h := newHost(t)
			m := upgradeManager(t, h, t.TempDir(), nil)
			m.Reconcile(t.Context())
			h.answer = breaks
			if u := upgradeTo(t, m, 17, false); u.Phase != UpgradeFailed || u.Error == "" {
				t.Errorf("%+v", u)
			}
			if h.served() != before || m.Major() != 16 {
				t.Errorf("served %q, version %d", h.served(), m.Major())
			}
			if containers, volumes := h.names(); !slices.Equal(containers, []string{Container}) || !slices.Equal(volumes, []string{Volume}) {
				t.Errorf("left behind: %v %v", containers, volumes)
			}
		})
	}
}

// The new version was chosen, and does not start: the instance goes back to the old one.
func TestANewVersionThatDoesNotStartGivesWayToTheOld(t *testing.T) {
	h := newHost(t)
	m := upgradeManager(t, h, t.TempDir(), nil)
	m.Reconcile(t.Context())
	h.answer = func(spec docker.ContainerSpec) ([]string, int, bool) {
		// Once the rows are compared, the copy gets damaged.
		if strings.Contains(strings.Join(spec.Cmd, " "), "count(*)") {
			h.mu.Lock()
			for v := range h.volumes {
				if v != Volume {
					h.volumes[v] = 99
				}
			}
			h.mu.Unlock()
		}
		return nil, 0, false
	}
	if u := upgradeTo(t, m, 17, false); u.Phase != UpgradeFailed {
		t.Errorf("%+v", u)
	}
	r := m.recorded()
	if h.served() != before || r.Version != 16 || r.Volume != Volume || r.Previous != nil {
		t.Errorf("served %q, record %+v", h.served(), r)
	}
	if _, volumes := h.names(); !slices.Equal(volumes, []string{Volume}) {
		t.Errorf("left behind: %v", volumes)
	}
}

// The agent dies while the old data are being read: the next one must not start a second server on them.
func TestAnAgentThatStartsAfterACutUpgradeCleansUpFirst(t *testing.T) {
	h := newHost(t)
	dir := t.TempDir()
	m := upgradeManager(t, h, dir, nil)
	m.Reconcile(t.Context())
	pending := Volume + "-17-abc"
	if err := m.saveRecord(func(r *record) {
		r.Pending = pending
		r.Upgrade = &Upgrade{From: 16, To: 17, Phase: UpgradeCopying, StartedAt: time.Now()}
	}); err != nil {
		t.Fatal(err)
	}
	_ = h.Stop(t.Context(), Container, 1)
	for name, on := range map[string]struct {
		major  int
		volume string
	}{upgradeSource: {16, Volume}, upgradeTarget: {17, pending}} {
		if _, err := h.Create(t.Context(), m.serverSpec(name, versionImage(on.major), on.volume, 1<<29)); err != nil {
			t.Fatal(err)
		}
		if err := h.Start(t.Context(), name); err != nil {
			t.Fatal(err)
		}
	}

	m = upgradeManager(t, h, dir, nil)
	m.Reconcile(t.Context())
	if u := m.recorded().Upgrade; h.served() != before || u.Phase != UpgradeFailed || u.Error == "" || u.EndedAt.IsZero() {
		t.Errorf("served %q, upgrade %+v", h.served(), u)
	}
	if containers, volumes := h.names(); !slices.Equal(containers, []string{Container}) || !slices.Equal(volumes, []string{Volume}) {
		t.Errorf("left behind: %v %v", containers, volumes)
	}
}

func serverWithVersion(v int) *model.Server {
	return &model.Server{Platform: &model.Platform{Postgres: &model.PostgresPlatform{Version: &v}}}
}

// Data that exist decide of the version: the server file only chooses it for a new instance.
func TestTheServerFileDoesNotChangeTheVersionOfExistingData(t *testing.T) {
	h := newHost(t)
	dir := t.TempDir()
	m := upgradeManager(t, h, dir, nil)
	m.Reconcile(t.Context())
	// An agent from before the record, whose container is gone, on a server whose file now says 17.
	_ = h.Remove(t.Context(), Container)
	if err := os.Remove(m.recordFile()); err != nil {
		t.Fatal(err)
	}
	m = upgradeManager(t, h, dir, serverWithVersion(17))
	m.Reconcile(t.Context())
	if h.served() != before {
		t.Fatalf("served %q", h.served())
	}
	st, err := m.Status(t.Context())
	if err != nil || st.Major != 16 || st.SettingsCurrent || !slices.Equal(st.Newer, []int{19, 18, 17}) {
		t.Errorf("%+v %v", st, err)
	}
	// A new server gets the version it asks for.
	h = newHost(t)
	m = upgradeManager(t, h, t.TempDir(), serverWithVersion(18))
	m.Reconcile(t.Context())
	if h.served() != "18 on "+Volume || m.Major() != 18 {
		t.Errorf("new: %q %d", h.served(), m.Major())
	}
}

func TestAnUpgradeNeedsRoom(t *testing.T) {
	h := newHost(t)
	m := upgradeManager(t, h, t.TempDir(), nil)
	m.Reconcile(t.Context())
	h.answer = func(spec docker.ContainerSpec) ([]string, int, bool) {
		return []string{"/dev/sda 100 1 1000 1% /target"}, 0, spec.Cmd[0] == "df"
	}
	if u := upgradeTo(t, m, 17, false); !strings.Contains(u.Error, "not enough room") || h.served() != before {
		t.Errorf("%+v %q", u, h.served())
	}
}

func TestAnUnreadableRecordStopsEverything(t *testing.T) {
	h := newHost(t)
	dir := t.TempDir()
	m := upgradeManager(t, h, dir, nil)
	if err := writeSecret(m.recordFile(), "{"); err != nil {
		t.Fatal(err)
	}
	m = upgradeManager(t, h, dir, nil)
	m.Reconcile(t.Context())
	if len(h.log) != 0 || m.StartUpgrade(t.Context(), 17, false) == nil {
		t.Errorf("a server started on data nobody knows: %v", h.log)
	}
}

func TestConninfoQuotesTheName(t *testing.T) {
	if got := conninfo(`a'b\c host=evil`); got != `dbname='a\'b\\c host=evil'` {
		t.Error(got)
	}
}
