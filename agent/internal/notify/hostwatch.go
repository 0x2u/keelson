package notify

import (
	"context"
	"fmt"
	"log/slog"
	"time"

	"github.com/0x2u/keelson/agent/internal/store"
	"github.com/0x2u/keelson/agent/internal/sysinfo"
)

const (
	engineEvery     = 15 * time.Second
	engineThreshold = 3 // observations in a row, so a restart of the engine (an upgrade) stays quiet
	engineTimeout   = 10 * time.Second
	hostEvery       = time.Minute
	// AlertHysteresis is how many points away from its threshold a disk or the memory must move before its alert ends,
	// so that a value hovering around the threshold does not alert every minute.
	AlertHysteresis = 5
)

// EngineProbe asks the container engine whether it answers. It returns the directory where the engine keeps its
// data ("/var/lib/docker"), which the disk check measures.
type EngineProbe func(ctx context.Context) (rootDir string, err error)

// EngineWatcher turns an engine that stops answering into engine.down and engine.recovered. Nothing else the agent
// does works without the engine, and nothing else says so: the service watcher only fails to observe.
type EngineWatcher struct {
	probe     EngineProbe
	emit      func(Event)
	threshold int
	log       *slog.Logger
	now       func() time.Time
	// onRoot receives the engine's data directory whenever the engine answers.
	onRoot func(string)

	bad   int
	down  bool
	since time.Time
}

// NewEngineWatcher returns a watcher: threshold failed probes in a row make the engine "down".
func NewEngineWatcher(probe EngineProbe, emit func(Event), threshold int, onRoot func(string), log *slog.Logger) *EngineWatcher {
	if log == nil {
		log = slog.Default()
	}
	return &EngineWatcher{probe: probe, emit: emit, threshold: threshold, onRoot: onRoot, log: log, now: time.Now}
}

// Check makes one observation.
func (w *EngineWatcher) Check(ctx context.Context) {
	ctx, cancel := context.WithTimeout(ctx, engineTimeout)
	defer cancel()
	root, err := w.probe(ctx)
	if err != nil {
		if ctx.Err() != nil && ctx.Err() != context.DeadlineExceeded {
			return // the agent is stopping: that says nothing about the engine
		}
		w.bad++
		if w.bad >= w.threshold && !w.down {
			w.down, w.since = true, w.now()
			w.emit(Event{
				Type: EventEngineDown, Severity: SeverityCritical,
				Title:   "The Docker engine does not answer",
				Message: fmt.Sprintf("%d probes in a row failed. Services keep running but nothing can be deployed, restarted or watched until it is back.", w.bad),
			})
		}
		return
	}
	w.bad = 0
	if w.onRoot != nil && root != "" {
		w.onRoot(root)
	}
	if w.down {
		w.down = false
		w.emit(Event{
			Type: EventEngineRecovered, Severity: SeverityInfo,
			Title:   "The Docker engine answers again",
			Message: fmt.Sprintf("It did not answer for %s.", w.now().Sub(w.since).Round(time.Second)),
		})
	}
}

// Run checks every 15 seconds until ctx ends, starting at once.
func (w *EngineWatcher) Run(ctx context.Context) {
	t := time.NewTicker(engineEvery)
	defer t.Stop()
	for {
		w.Check(ctx)
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// HostReader reads the machine's memory and the disks under the given paths; sysinfo.Read in production.
type HostReader func(diskPaths ...string) sysinfo.Host

// HostMonitor raises disk.high and memory.low. Each alert has hysteresis: it ends (and disk.recovered is sent) only
// AlertHysteresis points away from the threshold.
type HostMonitor struct {
	read  HostReader
	paths func() []string
	emit  func(Event)
	// thresholds returns the shares, in percent, of a filesystem and of the memory in use from which the alerts are
	// raised. It is asked at every check, so that a reload of the configuration takes effect without a restart.
	thresholds func() (disk, memory int)
	log        *slog.Logger

	diskHigh map[uint64]bool // by filesystem
	memLow   bool

	// forecast says when the disk will be full if it keeps filling as it does (nil: no such trend); a nil func turns
	// disk.filling off.
	forecast   func(context.Context) (*store.DiskForecast, error)
	now        func() time.Time
	filling    bool
	forecastAt time.Time // when it was last asked
}

// NewHostMonitor returns a monitor. paths lists what to measure on each check: the filesystems holding the engine's
// data and the agent's data, which are often the same one (it is then measured once).
func NewHostMonitor(read HostReader, paths func() []string, emit func(Event), thresholds func() (disk, memory int), log *slog.Logger) *HostMonitor {
	if log == nil {
		log = slog.Default()
	}
	return &HostMonitor{read: read, paths: paths, emit: emit, thresholds: thresholds, log: log, diskHigh: map[uint64]bool{}, now: time.Now}
}

// FillingDays is how close the day the disk is full must be to be said (disk.filling, and the health page).
const FillingDays = 7

// forecastEvery is the time between two looks at the trend of the disk: it is worked out from one reading an hour.
const forecastEvery = time.Hour

// checkForecast raises disk.filling once, and is armed again when the disk has twice that time or no trend.
func (m *HostMonitor) checkForecast(ctx context.Context) {
	now := m.now()
	if m.forecast == nil || now.Sub(m.forecastAt) < forecastEvery {
		return
	}
	m.forecastAt = now
	f, err := m.forecast(ctx)
	if err != nil {
		m.log.Warn("could not work out when the disk is full", "err", err)
		return
	}
	switch {
	case f == nil || f.FullAt.Sub(now) > 2*FillingDays*24*time.Hour:
		m.filling = false
	case !m.filling && f.FullAt.Sub(now) <= FillingDays*24*time.Hour:
		m.filling = true
		m.emit(Event{
			Type: EventDiskFilling, Severity: SeverityWarning,
			Title:   "The disk will be full " + f.In(now),
			Message: fmt.Sprintf("It has filled by %s a day over the last days, and %s are free. Clean up, or add disk before then.", bytesText(f.BytesPerDay), bytesText(f.Free)),
		})
	}
}

// Check makes one pass.
func (m *HostMonitor) Check() {
	disk, memory := m.thresholds()
	seen := map[uint64]bool{}
	for _, p := range m.paths() {
		d := m.read(p).Disk
		if d == nil || d.Total == 0 || seen[d.Dev] {
			continue // not measurable here, or the same filesystem as a path already measured
		}
		seen[d.Dev] = true
		m.checkDisk(p, d, disk)
	}
	if mem := m.read().Memory; mem != nil && mem.Total > 0 {
		m.checkMemory(mem, memory)
	}
}

func (m *HostMonitor) checkDisk(path string, d *sysinfo.Disk, threshold int) {
	used := float64(d.Total-min(d.Free, d.Total)) / float64(d.Total) * 100
	switch high := m.diskHigh[d.Dev]; {
	case !high && used >= float64(threshold):
		m.diskHigh[d.Dev] = true
		m.emit(Event{
			Type: EventDiskHigh, Severity: SeverityWarning,
			Title:   fmt.Sprintf("The disk of %s is %.0f%% full", path, used),
			Message: fmt.Sprintf("%s free of %s. Alert threshold: %d%%. Old images, build cache and logs are the usual suspects.", bytesText(d.Free), bytesText(d.Total), threshold),
		})
	case high && used <= float64(threshold-AlertHysteresis):
		m.diskHigh[d.Dev] = false
		m.emit(Event{
			Type: EventDiskRecovered, Severity: SeverityInfo,
			Title:   fmt.Sprintf("The disk of %s is down to %.0f%%", path, used),
			Message: fmt.Sprintf("%s free of %s.", bytesText(d.Free), bytesText(d.Total)),
		})
	}
}

// checkMemory compares the share of memory in use (what the kernel could not give back without killing something: the
// total less what is available) with the threshold, like a disk.
func (m *HostMonitor) checkMemory(mem *sysinfo.Memory, threshold int) {
	used := float64(mem.Total-min(mem.Available, mem.Total)) / float64(mem.Total) * 100
	switch {
	case !m.memLow && used >= float64(threshold):
		m.memLow = true
		m.emit(Event{
			Type: EventMemoryLow, Severity: SeverityWarning,
			Title:   fmt.Sprintf("Memory is low: %.0f%% in use", used),
			Message: fmt.Sprintf("%s available of %s. Alert threshold: %d%% in use. The kernel may start killing containers.", bytesText(mem.Available), bytesText(mem.Total), threshold),
		})
	case m.memLow && used <= float64(threshold-AlertHysteresis):
		m.memLow = false // armed again, without a message of its own
	}
}

// Run checks every minute until ctx ends, starting at once.
func (m *HostMonitor) Run(ctx context.Context) {
	t := time.NewTicker(hostEvery)
	defer t.Stop()
	for {
		m.Check()
		m.checkForecast(ctx)
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

func bytesText(n uint64) string {
	const unit = 1024
	if n < unit {
		return fmt.Sprintf("%d B", n)
	}
	div, exp := uint64(unit), 0
	for v := n / unit; v >= unit; v /= unit {
		div *= unit
		exp++
	}
	return fmt.Sprintf("%.1f %ciB", float64(n)/float64(div), "KMGTPE"[exp])
}
