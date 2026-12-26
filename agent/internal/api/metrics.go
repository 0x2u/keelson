package api

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/0x2u/keelson/agent/internal/databases"
	"github.com/0x2u/keelson/agent/internal/deploy"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

// GET /v2/metrics: what this agent knows, in the Prometheus text exposition format, so the team that already runs Prometheus
// and Grafana can alert on a failed deployment, a dead service, a job that stopped running, a backup that is too old or a restore
// that was never tried, without a second tool. It is the same data as the JSON routes, read at the moment of the scrape: the
// agent keeps no registry and adds no dependency. It is authenticated like every other read (the bearer token, and the client
// certificate when mutual TLS is on): Prometheus sends the token with `authorization.credentials_file`.
//
// A part that cannot be read (the engine does not answer, the database is locked) leaves its series out and says so in
// keelson_collector_success, instead of failing the scrape: the rest is still worth having, and a missing series is what an
// alert on `absent()` is for.

const metricsContentType = "text/plain; version=0.0.4; charset=utf-8"

type sample struct {
	suffix string // _bucket, _sum or _count for a series of a histogram, else empty
	labels string // already formatted: {a="b",c="d"}, or empty
	value  float64
}

type family struct {
	name, help, typ string
	samples         []sample
}

// exposition collects the series of one scrape, grouped by name so each family is written once, with its help and type.
type exposition struct {
	order []*family
	byKey map[string]*family
}

func newExposition() *exposition { return &exposition{byKey: map[string]*family{}} }

// add records one series. labels are name, value pairs.
func (e *exposition) add(name, typ, help string, value float64, labels ...string) {
	e.addSuffixed(name, "", typ, help, value, labels...)
}

func (e *exposition) addSuffixed(name, suffix, typ, help string, value float64, labels ...string) {
	f := e.byKey[name]
	if f == nil {
		f = &family{name: name, help: help, typ: typ}
		e.byKey[name] = f
		e.order = append(e.order, f)
	}
	f.samples = append(f.samples, sample{suffix: suffix, labels: formatLabels(labels), value: value})
}

// histogram records one histogram: counts[i] are the observations at most bounds[i] and above the bound before, the last
// count those above every bound.
func (e *exposition) histogram(name, help string, bounds []float64, counts []int64, sum float64, labels ...string) {
	const typ = "histogram"
	var seen int64
	for i, n := range counts {
		seen += n
		le := "+Inf"
		if i < len(bounds) {
			le = strconv.FormatFloat(bounds[i], 'f', -1, 64)
		}
		e.addSuffixed(name, "_bucket", typ, help, float64(seen), append(slices.Clip(labels), "le", le)...)
	}
	e.addSuffixed(name, "_sum", typ, help, sum, labels...)
	e.addSuffixed(name, "_count", typ, help, float64(seen), labels...)
}

func (e *exposition) gauge(name, help string, value float64, labels ...string) {
	e.add(name, "gauge", help, value, labels...)
}

func (e *exposition) flag(name, help string, on bool, labels ...string) {
	v := 0.0
	if on {
		v = 1
	}
	e.add(name, "gauge", help, v, labels...)
}

func (e *exposition) write(w io.Writer) {
	for _, f := range e.order {
		fmt.Fprintf(w, "# HELP %s %s\n# TYPE %s %s\n", f.name, strings.NewReplacer(`\`, `\\`, "\n", `\n`).Replace(f.help), f.name, f.typ)
		if f.typ != "histogram" { // whose buckets go in the order of their bounds, not of their text
			sort.SliceStable(f.samples, func(i, j int) bool { return f.samples[i].labels < f.samples[j].labels })
		}
		for _, s := range f.samples {
			// Plain decimals: a Unix time reads as 1794315600, not 1.7943156e+09.
			fmt.Fprintf(w, "%s%s%s %s\n", f.name, s.suffix, s.labels, strconv.FormatFloat(s.value, 'f', -1, 64))
		}
	}
}

var labelEscaper = strings.NewReplacer(`\`, `\\`, `"`, `\"`, "\n", `\n`)

// formatLabels writes name, value pairs as {name="value",...}, in the order given. A pair with an empty value is left out:
// Prometheus treats an empty label as an absent one.
func formatLabels(pairs []string) string {
	var b strings.Builder
	for i := 0; i+1 < len(pairs); i += 2 {
		if pairs[i+1] == "" {
			continue
		}
		if b.Len() == 0 {
			b.WriteByte('{')
		} else {
			b.WriteByte(',')
		}
		b.WriteString(pairs[i])
		b.WriteString(`="`)
		b.WriteString(labelEscaper.Replace(pairs[i+1]))
		b.WriteByte('"')
	}
	if b.Len() == 0 {
		return ""
	}
	b.WriteByte('}')
	return b.String()
}

func seconds(t time.Time) float64 { return float64(t.UnixMilli()) / 1000 }

// subject is what a proof is about: the database, empty for the alert channel.
func subject(p store.Proof) string {
	if p.Ref == (model.Ref{}) {
		return ""
	}
	return p.Ref.String()
}

func (s *Server) metrics(w http.ResponseWriter, r *http.Request) {
	start := s.now()
	ctx, cancel := context.WithTimeout(r.Context(), requestTimeout)
	defer cancel()
	e := newExposition()

	collect := func(name string, fn func() error) {
		err := fn()
		if err != nil {
			s.log.Warn("metrics collector failed", "collector", name, "err", err)
		}
		e.flag("keelson_collector_success", "1 when the part of the answer named by collector could be read, 0 when its series are missing from this scrape.", err == nil, "collector", name)
	}

	e.gauge("keelson_agent_info", "The agent: its version, and whether it is read-only (no engine to act with).", 1, "version", s.d.Version, "read_only", strconv.FormatBool(s.d.Engine == nil))
	if s.d.Docker != nil {
		collect("engine", func() error { return s.engineMetrics(ctx, e) })
	}
	if s.d.Engine != nil {
		collect("services", func() error { return s.serviceMetrics(ctx, e) })
		s.durationMetrics(e)
	}
	collect("usage", func() error { return s.usageMetrics(ctx, e) })
	if s.d.Counters != nil {
		s.counterMetrics(e)
	}
	if s.d.Traffic != nil {
		s.trafficMetrics(e)
	}
	if s.d.Images != nil {
		imageMetrics(e, s.d.Images.State())
	}
	if s.d.ImageUpdates != nil {
		imageUpdateMetrics(e, s.d.ImageUpdates.State())
	}
	if s.d.Jobs != nil {
		collect("jobs", func() error { return s.jobMetrics(ctx, e) })
	}
	if s.d.Databases != nil {
		collect("backups", func() error { return s.backupMetrics(ctx, e) })
	}
	collect("proofs", func() error { return s.proofMetrics(ctx, e) })
	collect("delivery", func() error { return s.deliveryMetrics(ctx, e) })
	e.gauge("keelson_scrape_duration_seconds", "How long this answer took to collect.", s.now().Sub(start).Seconds())

	w.Header().Set("Content-Type", metricsContentType)
	w.Header().Set("Cache-Control", "no-store")
	e.write(w)
}

// engineMetrics is the engine and the machine: the engine's answer, and what the host reports about itself. The host's
// numbers are written even when the engine does not answer.
func (s *Server) engineMetrics(ctx context.Context, e *exposition) error {
	info, err := s.d.Docker.Info(ctx)
	e.flag("keelson_engine_up", "1 when the Docker engine answers.", err == nil)
	root := ""
	if err == nil {
		root = info.RootDir
		e.gauge("keelson_engine_containers", "Containers on the engine, by state.", float64(info.Running), "state", "running")
		e.gauge("keelson_engine_containers", "Containers on the engine, by state.", float64(info.Containers), "state", "total")
		e.gauge("keelson_engine_images", "Images on the engine.", float64(info.Images))
	}
	h := s.host(root, "/")
	e.gauge("keelson_host_cpus", "Logical CPUs of the machine.", float64(h.CPUs))
	if h.UptimeSeconds != nil {
		e.gauge("keelson_host_uptime_seconds", "Seconds since the machine booted.", float64(*h.UptimeSeconds))
	}
	if l := h.Load; l != nil {
		e.gauge("keelson_host_load", "Load average, by window.", l.One, "window", "1m")
		e.gauge("keelson_host_load", "Load average, by window.", l.Five, "window", "5m")
		e.gauge("keelson_host_load", "Load average, by window.", l.Fifteen, "window", "15m")
	}
	if m := h.Memory; m != nil {
		e.gauge("keelson_host_memory_bytes", "Memory of the machine: the total and what is available without swapping.", float64(m.Total), "kind", "total")
		e.gauge("keelson_host_memory_bytes", "Memory of the machine: the total and what is available without swapping.", float64(m.Available), "kind", "available")
	}
	if d := h.Disk; d != nil {
		e.gauge("keelson_host_disk_bytes", "The disk the engine keeps its data on (else the root): its size and what is free.", float64(d.Total), "path", d.Path, "kind", "total")
		e.gauge("keelson_host_disk_bytes", "The disk the engine keeps its data on (else the root): its size and what is free.", float64(d.Free), "path", d.Path, "kind", "free")
	}
	if f, ferr := s.d.Store.DiskForecast(ctx, s.now()); ferr == nil && f != nil {
		e.gauge("keelson_host_disk_full_timestamp_seconds", "When the disk is full if it keeps filling as it did over the last week; absent when it does not.", float64(f.FullAt.Unix()))
	}
	return err
}

func (s *Server) serviceMetrics(ctx context.Context, e *exposition) error {
	list, err := s.d.Engine.Status(ctx)
	if err != nil {
		return err
	}
	for _, st := range list {
		l := []string{"service", st.Ref.Service, "project", st.Ref.Project, "environment", st.Ref.Env, "kind", st.Kind}
		stopped := st.State == deploy.StateStopped
		e.flag("keelson_service_enabled", "0 when the file stops the service (enabled: false), 1 otherwise.", !stopped, l...)
		if !stopped { // a stopped service is not down: no series, so that an alert on keelson_service_up == 0 stays quiet
			up := st.State == deploy.StateLive || st.State == deploy.StateStale || st.ServingReplicas() > 0
			e.flag("keelson_service_up", "1 when the service serves and is healthy. Absent while the service is stopped (enabled: false).", up, l...)
			if n := len(st.Replicas); n > 0 {
				e.gauge("keelson_service_replicas", "The containers of a service that runs several replicas: all of them, and those that serve. Absent for a service with one.", float64(n), append(l, "kind", "total")...)
				e.gauge("keelson_service_replicas", "The containers of a service that runs several replicas: all of them, and those that serve. Absent for a service with one.", float64(st.ServingReplicas()), append(l, "kind", "serving")...)
			}
		}
		e.flag("keelson_service_stale", "1 when a secret or a connection the service uses changed since its last deployment.", st.Stale, l...)
		e.flag("keelson_service_deploying", "1 while a deployment or an action holds the service.", st.Deploying, l...)
		if d := st.LastDeployment; d != nil && store.Final(d.Status) {
			e.flag("keelson_service_last_deployment_success", "1 when the service's last deployment succeeded, 0 when it failed, was rolled back or could not roll back.", d.Status == store.StatusSucceeded, l...)
			at := d.CreatedAt
			if d.StartedAt != nil {
				at = *d.StartedAt
			}
			e.gauge("keelson_service_last_deployment_timestamp_seconds", "When the service's last finished deployment started (Unix seconds), by how it ended.", seconds(at), append(l, "status", d.Status)...)
		}
	}
	return nil
}

// usageFresh is how old the latest sample of the containers may be (they are sampled every 30 seconds).
const usageFresh = 2 * time.Minute

// usageMetrics is what the containers of each service use, from the samples the agent takes for its charts.
func (s *Server) usageMetrics(ctx context.Context, e *exposition) error {
	list, err := s.d.Store.LatestUsage(ctx, s.now().Add(-usageFresh))
	if err != nil {
		return err
	}
	for _, u := range list {
		l := []string{"service", u.Service, "project", u.Project, "environment", u.Env}
		e.gauge("keelson_service_cpu_cores", "CPU the containers of the service use, in cores, at the latest sample (one every 30 seconds).", u.CPUPercent/100, l...)
		e.gauge("keelson_service_memory_bytes", "Memory of the containers of the service: what they use, at the latest sample, and their limit (the memory of the machine without one).", float64(u.MemUsage), append(l, "kind", "used")...)
		e.gauge("keelson_service_memory_bytes", "Memory of the containers of the service: what they use, at the latest sample, and their limit (the memory of the machine without one).", float64(u.MemLimit), append(l, "kind", "limit")...)
	}
	return nil
}

// counterMetrics is what the containers of each service counted since the agent started: the agent sums them over the
// containers a service has had, so that a deployment does not set a counter back, and only a restart of the agent does.
func (s *Server) counterMetrics(e *exposition) {
	for _, c := range s.d.Counters.Counters(s.now().Add(-usageFresh)) {
		l := []string{"service", c.Service, "project", c.Project, "environment", c.Env}
		e.add("keelson_service_restarts_total", "counter", "Restarts the engine's restart policy made of the service's containers since the agent started.", float64(c.Restarts), l...)
		if !c.Network { // on the host's network: it has no figures of its own, which zeros would not say
			continue
		}
		e.add("keelson_service_network_receive_bytes_total", "counter", "Bytes the containers of the service received since the agent started. Absent for a service on the host's network.", float64(c.RxBytes), l...)
		e.add("keelson_service_network_transmit_bytes_total", "counter", "Bytes the containers of the service sent since the agent started. Absent for a service on the host's network.", float64(c.TxBytes), l...)
	}
}

// durationMetrics is how long the agent's deployments took since it started, by how they ended.
func (s *Server) durationMetrics(e *exposition) {
	for _, d := range s.d.Engine.Durations() {
		e.histogram("keelson_deployment_duration_seconds", "How long the deployments that ran took since the agent started, by how they ended. A rollback is one.", deploy.DurationBounds, d.Buckets, d.Seconds, "status", d.Status)
	}
}

// latencyBounds are store.LatencyBoundsMs in seconds, the unit of Prometheus.
var latencyBounds = func() []float64 {
	out := make([]float64, len(store.LatencyBoundsMs))
	for i, b := range store.LatencyBoundsMs {
		out[i] = b / 1000
	}
	return out
}()

// trafficMetrics is the rate, the errors and the duration of the requests of each host, counted from the proxy's access
// log since the agent started: a restart sets them back to zero, which rate() expects of a counter. There is nothing to
// say on a server whose proxy writes no access log.
func (s *Server) trafficMetrics(e *exposition) {
	st := s.d.Traffic.Status()
	if st.Path == "" {
		return
	}
	e.flag("keelson_proxy_access_log_up", "1 while the agent reads the proxy's access log, which the keelson_http series are counted from. Absent when the server file names none.", st.Reading && st.Error == "")
	for _, t := range s.d.Traffic.Totals() {
		l := []string{"host", t.Host, "service", t.Service, "project", t.Project, "environment", t.Env}
		// Every class from the first request on, at zero: a rate needs the series to exist before it grows.
		for _, c := range []struct {
			code string
			n    int64
		}{
			{"2xx", t.S2xx}, {"3xx", t.S3xx}, {"4xx", t.S4xx}, {"5xx", t.S5xx},
			{"other", t.Requests - t.S2xx - t.S3xx - t.S4xx - t.S5xx},
		} {
			e.add("keelson_http_requests_total", "counter", "Requests the proxy answered since the agent started, by host and class of status. Without a host: names no route answers for.", float64(c.n), append(l, "code", c.code)...)
		}
		e.add("keelson_http_response_bytes_total", "counter", "Bytes of the bodies the proxy sent since the agent started, by host.", float64(t.Bytes), l...)
		e.histogram("keelson_http_request_duration_seconds", "How long the proxy took to answer, by host.", latencyBounds, t.Latency[:], t.DurationMs/1000, l...)
	}
}

func (s *Server) jobMetrics(ctx context.Context, e *exposition) error {
	list, err := s.d.Jobs.Jobs(ctx)
	if err != nil {
		return err
	}
	for _, j := range list {
		l := []string{"job", j.Ref.Service, "project", j.Ref.Project, "environment", j.Ref.Env}
		e.flag("keelson_job_paused", "1 when the job is paused and will not run on its schedule.", j.Paused, l...)
		e.flag("keelson_job_running", "1 while a run of the job is in progress.", j.Running, l...)
		if j.NextRun != nil {
			e.gauge("keelson_job_next_run_timestamp_seconds", "When the job runs next (Unix seconds); absent when it is paused.", seconds(*j.NextRun), l...)
		}
		if r := j.LastRun; r != nil {
			e.gauge("keelson_job_last_run_timestamp_seconds", "When the job's latest run started (Unix seconds).", seconds(r.StartedAt), l...)
			// A run still going, or dropped because the previous one was, says nothing about whether the job works.
			switch r.Status {
			case store.JobSucceeded:
				e.flag("keelson_job_last_run_success", "1 when the job's latest finished run succeeded, 0 when it failed or was missed.", true, l...)
			case store.JobFailed, store.JobMissed:
				e.flag("keelson_job_last_run_success", "1 when the job's latest finished run succeeded, 0 when it failed or was missed.", false, l...)
			}
		}
		if run, ok, err := s.lastSuccess(ctx, j.Ref); err != nil {
			return err
		} else if ok {
			e.gauge("keelson_job_last_success_timestamp_seconds", "When the job last succeeded (Unix seconds), within its recent runs; absent when none did.", seconds(run.StartedAt), l...)
		}
	}
	return nil
}

// recentRuns is how far back a job's history is searched for its last success.
const recentRuns = 50

// lastSuccess is the latest successful run of a job, among its recent runs. A restore is recorded under its database's
// reference without being a run of its backup.
func (s *Server) lastSuccess(ctx context.Context, ref model.Ref) (store.JobRun, bool, error) {
	page, err := s.d.Jobs.Runs(ctx, ref, "", recentRuns)
	if err != nil {
		return store.JobRun{}, false, err
	}
	for _, r := range page.Items { // newest first
		if r.Status == store.JobSucceeded && r.Trigger != databases.TriggerRestore {
			return r, true, nil
		}
	}
	return store.JobRun{}, false, nil
}

// backupMetrics is what an operator wants to be woken for: a database that has a backup section and no recent success.
func (s *Server) backupMetrics(ctx context.Context, e *exposition) error {
	if st := s.d.Databases.ServerBackupState(); st.Scheduled {
		if st.LastRun != nil {
			e.flag("keelson_server_backup_last_run_success", "1 when the latest backup of the server itself succeeded, 0 when it failed.", st.LastRun.OK)
		}
		if st.LastSuccess != nil {
			e.gauge("keelson_server_backup_last_success_timestamp_seconds", "When the server itself was last backed up (Unix seconds); absent when it never was.", seconds(st.LastSuccess.StartedAt))
		}
	}
	dbs, err := s.d.Databases.Databases(ctx)
	if err != nil {
		return err
	}
	for _, d := range dbs {
		b := d.Backup
		if b == nil {
			continue
		}
		l := []string{"database", d.Ref.Service, "project", d.Ref.Project, "environment", d.Ref.Env}
		e.flag("keelson_backup_scheduled", "1 when the database has a backup schedule that is not paused.", !b.Paused, l...)
		if b.LastRun != nil {
			switch b.LastRun.Status {
			case store.JobSucceeded:
				e.flag("keelson_backup_last_run_success", "1 when the database's latest finished backup run succeeded, 0 when it failed or was missed.", true, l...)
			case store.JobFailed, store.JobMissed:
				e.flag("keelson_backup_last_run_success", "1 when the database's latest finished backup run succeeded, 0 when it failed or was missed.", false, l...)
			}
		}
		if s.d.Jobs != nil {
			if run, ok, err := s.lastSuccess(ctx, d.Ref); err != nil {
				return err
			} else if ok {
				e.gauge("keelson_backup_last_success_timestamp_seconds", "When the database's last backup run succeeded (Unix seconds), within its recent runs; absent when none did.", seconds(run.StartedAt), l...)
				if run.FinishedAt != nil {
					e.gauge("keelson_backup_last_success_duration_seconds", "How long the database's last successful backup run took.", run.FinishedAt.Sub(run.StartedAt).Seconds(), l...)
				}
			}
		}
	}
	return nil
}

// proofMetrics are the proofs the agent has seen: a key that opened a backup, a restore tried into a scratch database, a
// delivered test notification. A backup is only worth what has been proven about it.
func (s *Server) proofMetrics(ctx context.Context, e *exposition) error {
	proofs, err := s.d.Store.Proofs(ctx)
	if err != nil {
		return err
	}
	for _, p := range proofs {
		e.gauge("keelson_proof_timestamp_seconds", "When the agent last saw this proven (Unix seconds): kind is restore (a backup restored into a scratch database), key (a private key opened a backup) or alert (a test notification was delivered); subject is what it was proven for.", seconds(p.At), "kind", p.Kind, "subject", subject(p))
	}
	return nil
}

// deliveryMetrics is the delivery performance of the server over the last 30 days: the numbers of GET /v2/delivery, so
// that a Grafana dashboard shows the same figures as Keelson's own. They are windowed gauges, not counters: the agent
// keeps no registry, and the window is the one the outage record covers.
func (s *Server) deliveryMetrics(ctx context.Context, e *exposition) error {
	now := s.now()
	d, err := s.d.Store.Delivery(ctx, store.Scope{}, now.Add(-store.MaxDeliveryWindow), now)
	if err != nil {
		return err
	}
	const window = "30d"
	const restoreHelp = "How long the outages of the window lasted; quantile 0.5 is the median, 1 the longest. An outage that is still going is counted up to now."
	const leadHelp = "How long a commit took to reach production, over the deployments of the window that carry the time of their commit."
	for status, n := range map[string]int{
		"succeeded": d.Deployments.Succeeded, "failed": d.Deployments.Failed,
		"rolled_back": d.Deployments.RolledBack, "rollback_failed": d.Deployments.RollbackFailed,
	} {
		e.gauge("keelson_delivery_deployments", "Deployments that finished in the window, by outcome.", float64(n), "window", window, "status", status)
	}
	e.gauge("keelson_delivery_deploys_per_day", "Successful deployments a day over the window (the deployment frequency).", d.PerDay, "window", window)
	if d.ChangeFailureRatio != nil {
		e.gauge("keelson_delivery_change_failure_ratio", "Share of the finished deployments of the window that did not leave the new version serving, from 0 to 1.", *d.ChangeFailureRatio, "window", window)
	}
	e.gauge("keelson_delivery_incidents", "Outages of the services that touch the window (a service down, as the service watcher judges it).", float64(d.Restore.Incidents), "window", window)
	if d.Restore.MedianSeconds != nil {
		e.gauge("keelson_delivery_restore_seconds", restoreHelp, *d.Restore.MedianSeconds, "window", window, "quantile", "0.5")
		e.gauge("keelson_delivery_restore_seconds", restoreHelp, *d.Restore.LongestSeconds, "window", window, "quantile", "1")
	}
	if d.LeadTime.MedianSeconds != nil {
		e.gauge("keelson_delivery_lead_time_seconds", leadHelp, *d.LeadTime.MedianSeconds, "window", window, "quantile", "0.5")
		e.gauge("keelson_delivery_lead_time_seconds", leadHelp, *d.LeadTime.P90Seconds, "window", window, "quantile", "0.9")
	}
	e.gauge("keelson_delivery_lead_time_deployments", "Successful deployments of the window whose commit time is known, which is what the lead time is measured over.", float64(d.LeadTime.Deployments), "window", window)
	return nil
}
