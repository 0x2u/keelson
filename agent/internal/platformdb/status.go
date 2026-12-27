package platformdb

import (
	"context"
	"strconv"
	"strings"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

// Status is what the API says about the instance. It holds no secret.
type Status struct {
	// Exists is false until the first managed database is created (or the container is lost).
	Exists bool `json:"exists"`
	// State is the container's: "missing", "created", "running", "restarting", "exited"...
	State   string `json:"state"`
	Running bool   `json:"running"`
	// Health is the container's HEALTHCHECK: "starting", "healthy", "unhealthy"; empty when it does not exist.
	Health    string `json:"health"`
	Container string `json:"container"`
	Image     string `json:"image"`
	// ImageID is the image the container was made of, which stays the same when the tag moves; empty when it does not exist.
	ImageID string `json:"image_id"`
	// Major is the major version of the image.
	Major int `json:"major"`
	// ServerVersion and SizeBytes are what the server itself says (the size is that of all its databases); empty
	// and zero while the instance does not answer. They are kept for a minute.
	ServerVersion string `json:"server_version"`
	SizeBytes     int64  `json:"size_bytes"`
	Volume        string `json:"volume"`
	Network       string `json:"network"`
	// Host and Port are what a service on a Docker network connects to.
	Host string `json:"host"`
	// Port is the loopback port the instance is published on, the one a service on the host network connects to; 0
	// when the container is not published.
	Port        int   `json:"port"`
	MemoryBytes int64 `json:"memory_bytes"`
	// SettingsCurrent is false when the server file asks for another port or memory than the container was created with,
	// which only apply to a new container, or for a later version, which takes an upgrade.
	SettingsCurrent bool `json:"settings_current"`
	// Newer are the versions the instance can be upgraded to, the latest first.
	Newer []int `json:"newer"`
	// Upgrade is the upgrade that runs, or the last one; Previous the data kept from before the last change of version.
	Upgrade  *Upgrade  `json:"upgrade,omitempty"`
	Previous *Previous `json:"previous,omitempty"`
	// Update is the update that runs, or the last one.
	Update *Update `json:"update,omitempty"`
	// Databases are the managed databases the projects declare.
	Databases []StatusDatabase `json:"databases"`
}

// StatusDatabase is a managed database in the status.
type StatusDatabase struct {
	model.Ref
	// Name is the name of its database and its role on the instance (see Identifier); empty when the reference has no
	// valid one.
	Name string `json:"name"`
}

// Status describes the instance. It never starts anything.
func (m *Manager) Status(ctx context.Context) (Status, error) {
	st0 := m.current()
	set := m.settings()
	rec := m.recorded()
	set.Version = m.Major()
	st := Status{
		State: "missing", Container: m.kind.Container, Volume: rec.Volume, Network: Network, Host: m.kind.Container, SettingsCurrent: true,
		Databases: []StatusDatabase{}, Image: m.kind.imageOf(set), Major: set.Version, MemoryBytes: set.Memory.Bytes(),
		Newer: []int{}, Upgrade: rec.Upgrade, Previous: rec.Previous, Update: m.currentUpdate(),
	}
	for _, ref := range st0.managed {
		id, _ := Identifier(ref)
		st.Databases = append(st.Databases, StatusDatabase{Ref: ref, Name: id})
	}
	d, err := m.inspect(ctx)
	if err != nil {
		return Status{}, err
	}
	if d == nil {
		return st, nil
	}
	in := m.instanceOf(d)
	st.Exists, st.State, st.Running, st.Health = true, d.State.Status, d.State.Running, d.State.Health
	st.Image, st.ImageID, st.Port, st.MemoryBytes = d.Image, d.ImageID, in.hostPort, d.MemoryLimit
	st.Major = majorOf(d.Image)
	set.Version = st.Major
	st.SettingsCurrent = d.Labels[m.kind.specLabel()] == m.kind.specHash(set) && !m.wantsNewer(st.Major)
	if m.kind.upgrades {
		st.Newer = newer(st.Major)
	}
	if d.State.Running && d.State.Health == "healthy" {
		st.ServerVersion, st.SizeBytes = m.live(ctx, d.Image)
	}
	return st, nil
}

// live returns the server's version and size, asking at most once a minute. A failure is an empty answer: the status
// is still worth showing.
func (m *Manager) live(ctx context.Context, image string) (string, int64) {
	m.mu.Lock()
	if p := m.probe; p != nil && m.now().Sub(p.at) < probeTTL {
		m.mu.Unlock()
		return p.version, p.size
	}
	m.mu.Unlock()
	// Taking the operation's place keeps the probe from running beside a change of the instance.
	end, err := m.begin()
	if err != nil {
		return "", 0
	}
	defer end()
	pw, err := readSecret(m.superFile())
	if err != nil {
		return "", 0
	}
	runCtx, cancel := context.WithTimeout(ctx, sqlTimeout)
	defer cancel()
	version, size, err := m.kind.serverInfo(m, runCtx, image, pw)
	if err != nil {
		m.log.Warn("the "+m.title()+" did not answer the status query", "err", m.scrub(err.Error(), pw))
		return "", 0
	}
	m.mu.Lock()
	m.probe = &probed{at: time.Now(), version: version, size: size}
	m.mu.Unlock()
	return version, size
}

// majorOf reads the major version from "postgres:16-alpine".
func majorOf(image string) int {
	i := strings.LastIndex(image, ":")
	if i < 0 {
		return 0
	}
	digits := image[i+1:]
	end := 0
	for end < len(digits) && digits[end] >= '0' && digits[end] <= '9' {
		end++
	}
	n, _ := strconv.Atoi(digits[:end])
	return n
}
