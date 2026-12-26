package api

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/hostcheck"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/notify"
	"github.com/0x2u/keelson/agent/internal/store"
)

const (
	// The engine measures every layer and volume for its disk accounting: give it more than an ordinary request.
	diskUsageTimeout = 30 * time.Second
	diskUsageTTL     = 30 * time.Second
	// eventsPoll is how often the stream of the server looks for new events in the store.
	eventsPoll = 500 * time.Millisecond
	// eventsBatch is how many events one read of the store takes.
	eventsBatch = 500
)

func (s *Server) serverRoutes(h map[string]http.HandlerFunc) {
	h["GET /v2/health"] = s.health
	h["GET /v2/info"] = s.info
	h["GET /v2/system"] = s.system
	h["GET /v2/system/disk"] = s.systemDisk
	h["POST /v2/system/cleanup"] = s.systemCleanup
	h["GET /v2/system/health"] = s.systemHealth
	h["GET /v2/system/history"] = s.systemHistory
	h["GET /v2/system/image-updates"] = s.systemImageUpdates
	h["GET /v2/system/images"] = s.systemImages
	h["GET /v2/system/images/{id}"] = s.systemImage
	h["GET /v2/server/backups"] = s.serverBackups
	h["PUT /v2/server/dashboard-backup"] = s.storeDashboardBackup
	h["POST /v2/server/backups"] = s.backupServer
	h["POST /v2/server/backups/restore"] = s.restoreServer
	h["GET /v2/server/recovery-drill"] = s.recoveryDrill
	h["POST /v2/server/recovery-drill"] = s.startRecoveryDrill
	h["GET /v2/capabilities"] = s.capabilities
	h["GET /v2/metrics"] = s.metrics
	h["GET /v2/events"] = s.events
	// The redemption of a code is answered by the front gate before the mux is reached, when enrolment is enabled; this is
	// the answer when it is not.
	h["POST /v2/enroll"] = func(w http.ResponseWriter, _ *http.Request) {
		writeError(w, apitypes.CodeNotFound, "enrolment is not enabled on this agent")
	}
}

func (s *Server) health(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, r, http.StatusOK, apitypes.Health{OK: true})
}

func (s *Server) info(w http.ResponseWriter, r *http.Request) {
	c, cancel := reqCtx(r)
	defer cancel()
	cfg := s.d.Config.Current()
	out := apitypes.ServerInfo{Name: cfg.Server.Name, Version: s.d.Version, API: "v2", Schema: model.SchemaVersion, ReadOnly: s.d.Engine == nil,
		StartedAt: s.started.UTC(), Labels: map[string]string{}}
	if cfg.Server.Platform != nil {
		for k, v := range cfg.Server.Platform.Labels {
			out.Labels[k] = v
		}
	}
	if f, err := s.d.Config.Server(); err == nil {
		out.ConfigHash = s.appliedHash(c, "", f.Hash)
	}
	seq, err := s.d.Store.LastEventSeq(c)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	out.LastEventSeq = seq
	if s.d.Certificates != nil {
		out.Certificates = s.d.Certificates()
	}
	writeJSON(w, r, http.StatusOK, out)
}

// system is GET /v2/system: the machine and the engine, both cheap to read. A broken engine does not hide the machine: it is
// reported as engine_error next to the host's own numbers.
func (s *Server) system(w http.ResponseWriter, r *http.Request) {
	c, cancel := reqCtx(r)
	defer cancel()
	cfg := s.d.Config.Current()
	out := apitypes.System{Time: s.now().UTC()}
	root := ""
	if s.d.Docker != nil {
		info, err := s.d.Docker.Info(c)
		if err != nil {
			s.log.Error("docker info failed", "err", err)
			out.EngineError = "docker engine error"
		} else {
			out.Engine = engineOf(info)
			out.OS, out.Arch = info.OSType, info.Arch
			root = info.RootDir
		}
	}
	out.Host = s.host(root, "/")

	parallel, queue := cfg.Server.BuildQueue()
	ceil := cfg.Server.BuildCeilings()
	out.Build = apitypes.Build{Parallel: parallel, QueueCapacity: queue, Limits: apitypes.BuildLimits{
		MemoryBytes: ceil.Memory, CPUs: ceil.CPUs, TimeoutSeconds: int64(ceil.Timeout.Seconds()), MaxSourceBytes: ceil.MaxSource,
		SourceHosts: nonNil(ceil.SourceHosts), HostNetwork: ceil.HostNetwork, KeepImages: ceil.KeepImages,
	}}
	if s.d.Builds != nil {
		// The builder counts the builds waiting for a slot; the ones that hold a slot are not told apart.
		out.Build.Queued = s.d.Builds.QueueLength()
	}

	ret := cfg.Server.RetentionPolicy()
	out.Storage = apitypes.Storage{Retention: apitypes.Retention{
		Deployments: ret.Deployments, LogsSeconds: int64(ret.Logs.Seconds()), ArtifactsSeconds: int64(ret.Artifacts.Seconds()), StatsSeconds: int64(ret.Stats.Seconds()),
		BuildCacheBytes: ret.BuildCache,
	}}
	tables, err := s.d.Store.TableSizes(c)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	out.Storage.Tables = tables
	if out.Storage.Tables == nil {
		out.Storage.Tables = tables[:0:0]
	}
	for _, t := range tables {
		out.Storage.DatabaseBytes += t.Bytes
	}
	if s.d.DataDir != "" {
		out.Storage.ArtifactsBytes = dirSize(filepath.Join(s.d.DataDir, "sites"))
	}
	writeJSON(w, r, http.StatusOK, out)
}

// dirSize is the room the files under dir take; a directory that does not exist takes none.
func dirSize(dir string) int64 {
	var n int64
	_ = filepath.WalkDir(dir, func(_ string, d fs.DirEntry, err error) error {
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				return nil
			}
			return nil
		}
		if d.Type().IsRegular() {
			if info, err := d.Info(); err == nil {
				n += info.Size()
			}
		}
		return nil
	})
	return n
}

// systemDisk is GET /v2/system/disk: the engine's disk accounting, shared between callers for a short while.
func (s *Server) systemDisk(w http.ResponseWriter, r *http.Request) {
	if s.d.Docker == nil {
		unavailable(w, "the container engine")
		return
	}
	s.dfMu.Lock()
	defer s.dfMu.Unlock()
	if s.dfData != nil && s.now().Sub(s.dfAt) < diskUsageTTL {
		writeJSON(w, r, http.StatusOK, s.dfData)
		return
	}
	c, cancel := contextWithTimeout(r, diskUsageTimeout)
	defer cancel()
	du, err := s.d.Docker.DiskUsage(c)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	out := diskOf(du)
	out.Cleanup = s.cleanupPlan(c, du)
	s.dfData, s.dfAt = out, s.now()
	writeJSON(w, r, http.StatusOK, s.dfData)
}

// historyRanges are the windows of the host's and the services' histories, with the width of a point (about 300 points).
var historyRanges = map[apitypes.HistoryRange]struct{ span, step time.Duration }{
	apitypes.Range24h: {24 * time.Hour, 5 * time.Minute},
	apitypes.Range7d:  {7 * 24 * time.Hour, 35 * time.Minute},
	apitypes.Range30d: {30 * 24 * time.Hour, 2*time.Hour + 30*time.Minute},
}

// rangeArg reads ?range=, 24h when absent.
func rangeArg(w http.ResponseWriter, r *http.Request) (name apitypes.HistoryRange, span, step time.Duration, ok bool) {
	name = apitypes.HistoryRange(r.URL.Query().Get("range"))
	if name == "" {
		name = apitypes.Range24h
	}
	hr, found := historyRanges[name]
	if !found {
		writeError(w, apitypes.CodeInvalid, "range must be 24h, 7d or 30d")
		return "", 0, 0, false
	}
	return name, hr.span, hr.step, true
}

func (s *Server) systemHistory(w http.ResponseWriter, r *http.Request) {
	_, span, step, ok := rangeArg(w, r)
	if !ok {
		return
	}
	c, cancel := reqCtx(r)
	defer cancel()
	points, err := s.d.Store.HostHistory(c, s.now().Add(-span), step)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	if points == nil {
		points = points[:0:0]
	}
	forecast, err := s.d.Store.DiskForecast(c, s.now())
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, r, http.StatusOK, apitypes.HostHistory{CPUs: s.host().CPUs, StepSeconds: int64(step.Seconds()), Points: points, DiskForecast: forecast})
}

func (s *Server) capabilities(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, r, http.StatusOK, apitypes.Capabilities{Capabilities: model.Capabilities(), ConnectionTypes: model.ConnectionTypes(), Events: model.KnownEvents()})
}

// events is GET /v2/events: what happened to services, deployments, configuration and secrets, from the store. A client
// resumes with Last-Event-ID; when what it missed was pruned, or the agent's database is another one, the stream starts with
// a resync event and the client re-reads its snapshots.
func (s *Server) events(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	var after int64
	resuming := false
	for _, v := range []string{r.Header.Get(apitypes.HeaderLastEventID), q.Get("after")} {
		if v == "" {
			continue
		}
		n, err := strconv.ParseInt(v, 10, 64)
		if err != nil || n < 0 {
			writeError(w, apitypes.CodeInvalid, "the last event id is a sequence number")
			return
		}
		after, resuming = n, true
		break
	}
	c, cancel := reqCtx(r)
	newest, err := s.d.Store.LastEventSeq(c)
	cancel()
	if err != nil {
		s.fail(w, r, err)
		return
	}
	release, ok := s.acquire(w)
	if !ok {
		return
	}
	defer release()

	sse := newSSE(w)
	defer sse.keepAlive(r.Context(), apitypes.SSEKeepAlive)()

	last := newest // without a position, a client wants only what happens from now on
	if resuming {
		last = after
		if after > newest {
			// The client holds a position of another history (the database was replaced): nothing of it can be resumed.
			last = newest
			if sse.sendID(newest, string(apitypes.EventResync), apitypes.ServerEvent{Seq: newest, Time: s.now().UTC(), Type: apitypes.EventResync}) != nil {
				return
			}
		}
	}
	checkGap := resuming && after <= newest
	tick := time.NewTicker(eventsPoll)
	defer tick.Stop()
	for {
		batch, err := s.d.Store.EventsAfter(r.Context(), last, eventsBatch)
		if err != nil {
			if r.Context().Err() == nil {
				s.log.Error("read server events", "err", err)
				_ = sse.send("error", map[string]string{"error": "stream interrupted"})
			}
			return
		}
		if checkGap && len(batch) > 0 {
			// Sequence numbers never repeat and are never skipped: a hole is what pruning left of the history the client missed.
			if batch[0].Seq != last+1 {
				if sse.sendID(batch[0].Seq-1, string(apitypes.EventResync), apitypes.ServerEvent{Seq: batch[0].Seq - 1, Time: s.now().UTC(), Type: apitypes.EventResync}) != nil {
					return
				}
			}
		}
		checkGap = false
		for _, e := range batch {
			last = e.Seq
			if !wantedEvent(q.Get("project"), q.Get("service"), q.Get("env"), e.Ref) {
				continue
			}
			if sse.sendID(e.Seq, e.Type, serverEventOf(e)) != nil {
				return
			}
		}
		if len(batch) == eventsBatch {
			continue
		}
		select {
		case <-r.Context().Done():
			return
		case <-tick.C:
		}
	}
}

// wantedEvent applies the filters of the stream: an event about the server (no project) always passes, one about a project
// passes for that project's filter, and so on down to the service and the environment.
func wantedEvent(project, service, env string, ref model.Ref) bool {
	if ref.Project == "" {
		return true
	}
	if project != "" && ref.Project != project {
		return false
	}
	if service != "" && ref.Service != "" && ref.Service != service {
		return false
	}
	if env != "" && ref.Env != "" && ref.Env != env {
		return false
	}
	return true
}

// systemHealth is what the agent can see of the machine's own condition. It reads only; the answer is kept for a few minutes.
func (s *Server) systemHealth(w http.ResponseWriter, r *http.Request) {
	c, cancel := reqCtx(r)
	defer cancel()
	root := ""
	if s.d.Docker != nil {
		if info, err := s.d.Docker.Info(c); err == nil {
			root = info.RootDir
		}
	}
	report := s.hostCheck.Report(c, s.host(root, "/"))
	if s.d.Images != nil {
		st := s.d.Images.State()
		if check, ok := imagesCheck(st, s.acceptedFixable(c, st.Images)); ok {
			report.Checks = append(slices.Clip(report.Checks), check)
		}
	}
	if f, err := s.d.Store.DiskForecast(c, s.now()); err == nil && f != nil {
		report.Checks = append(slices.Clip(report.Checks), diskForecastCheck(f, s.now()))
	}
	if s.d.Databases != nil {
		report.Checks = append(slices.Clip(report.Checks), serverBackupCheck(s.d.Databases.ServerBackupState(), len(s.d.Config.Current().Projects)))
	}
	writeJSON(w, r, http.StatusOK, report)
}

// diskForecastCheck says when the disk is full if it keeps filling as it does: a warning when that is close.
func diskForecastCheck(f *store.DiskForecast, now time.Time) apitypes.HostCheck {
	c := apitypes.HostCheck{ID: "disk-forecast", Category: apitypes.HostCategoryResources, Title: "Disk space ahead", Status: apitypes.HostCheckInfo,
		Detail: fmt.Sprintf("The disk that holds the agent's data fills by %.1f GiB a day and will be full %s.", float64(f.BytesPerDay)/(1<<30), f.In(now))}
	if f.FullAt.Sub(now) <= notify.FillingDays*24*time.Hour {
		c.Status, c.Fix = apitypes.HostCheckWarn, "Clean the disk up, look for what grows (logs, volumes, backups kept here), or add disk."
	}
	return c
}

// containerFacts is what the host checks need of each running container: what it publishes, and what lets it reach past itself.
func (s *Server) containerFacts(ctx context.Context) ([]hostcheck.Container, error) {
	list, err := s.d.Docker.ListContainers(ctx, false)
	if err != nil {
		return nil, err
	}
	out := make([]hostcheck.Container, 0, len(list))
	for _, c := range list {
		ct := hostcheck.Container{Name: c.Name}
		for _, p := range c.Ports {
			if p.PublicPort != 0 {
				ct.Published = append(ct.Published, hostcheck.Published{IP: p.IP, Port: p.PublicPort, Proto: p.Type})
			}
		}
		d, err := s.d.Docker.Inspect(ctx, c.ID)
		if err != nil {
			continue // gone between the list and the look: nothing to say about it
		}
		ct.Privileged, ct.HostPID, ct.Caps = d.Privileged, d.PidMode == "host", d.CapAdd
		for _, m := range d.Mounts {
			if m.Type == "bind" && (m.Source == "/var/run/docker.sock" || m.Source == "/run/docker.sock") {
				ct.DockerSocket = true
			}
		}
		out = append(out, ct)
	}
	return out, nil
}
