package api

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/databases"
	"github.com/0x2u/keelson/agent/internal/deploy"
	"github.com/0x2u/keelson/agent/internal/jobs"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
	"github.com/0x2u/keelson/agent/internal/sysinfo"
	"github.com/0x2u/keelson/agent/internal/traffic"
)

const examples = "../../../docs/examples"

var metricName = regexp.MustCompile(`\bkeelson_[a-z0-9_]+`)

// ranJobs and ranDatabases are the fakes with a last run to tell of.
type ranJobs struct{ *fakeJobs }

func (f ranJobs) Jobs(ctx context.Context) ([]jobs.Status, error) {
	list, err := f.fakeJobs.Jobs(ctx)
	for i := range list {
		list[i].LastRun = &store.JobRun{Status: store.JobSucceeded, StartedAt: time.Now()}
	}
	return list, err
}

type ranDatabases struct{ *fakeDatabases }

func (f ranDatabases) Databases(ctx context.Context) ([]databases.View, error) {
	list, err := f.fakeDatabases.Databases(ctx)
	for i := range list {
		list[i].Backup.LastRun = &databases.LastRun{Status: store.JobSucceeded, StartedAt: time.Now()}
	}
	return list, err
}

// everySeries is the answer of an agent that has something to say about everything it measures.
func everySeries(t *testing.T) map[string]string {
	t.Helper()
	r := newRig(t)
	ctx, now := context.Background(), time.Now().UTC()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	r.api.host = func(...string) sysinfo.Host {
		uptime := int64(60)
		return sysinfo.Host{CPUs: 4, UptimeSeconds: &uptime, Load: &sysinfo.Load{One: 1}, Memory: &sysinfo.Memory{Total: 2, Available: 1}, Disk: &sysinfo.Disk{Path: "/", Total: 2, Free: 1}}
	}
	r.api.d.Jobs, r.api.d.Databases = ranJobs{&fakeJobs{st: r.st}}, ranDatabases{&fakeDatabases{st: r.st}}
	host := traffic.HostTotals{Host: "shop.example", Ref: webRef}
	host.Add(200, 2, 100)
	r.api.d.Traffic = fakeTraffic{traffic.Status{Path: "/log", Reading: true}, []traffic.HostTotals{host}}
	r.api.d.Images, r.api.d.ImageUpdates = &fakeImages{}, fakeImageUpdates{}
	r.api.d.Counters = fakeCounters{{Ref: webRef, Network: true, RxBytes: 1, TxBytes: 1, Restarts: 1}}
	r.eng.durations = []deploy.DurationCounts{{Status: store.StatusSucceeded, Buckets: make([]int64, len(deploy.DurationBounds)+1)}}
	must(r.st.AddStats(ctx, []store.StatSample{{Time: now, Ref: webRef, Container: "shop-web", CPUPercent: 1, MemUsage: 1, MemLimit: 2}}))
	for _, ref := range []model.Ref{tickRef, dbRef} {
		id := store.NewID()
		must(r.st.CreateJobRun(ctx, store.JobRun{ID: id, Ref: ref, Trigger: jobs.TriggerSchedule, Status: store.JobRunning, StartedAt: now.Add(-time.Hour)}))
		must(r.st.FinishJobRun(ctx, id, store.JobSucceeded, "", "", now))
	}
	must(r.st.RecordProof(ctx, store.ProofRestore, dbRef, now))
	id, committed := store.NewID(), now.Add(-2*time.Hour)
	must(r.st.CreateDeployment(ctx, store.Deployment{ID: id, Ref: webRef, Kind: "container", Version: "nginx:1", Trigger: "api", CreatedAt: now.Add(-time.Hour), CommittedAt: &committed}))
	must(r.st.StartDeployment(ctx, id, now.Add(-time.Hour)))
	must(r.st.Finish(ctx, id, store.StatusSucceeded, "", "nginx:1", now.Add(-time.Minute)))
	must(r.st.RecordTransition(ctx, webRef, true, now.Add(-30*time.Minute)))
	must(r.st.RecordTransition(ctx, webRef, false, now.Add(-20*time.Minute)))

	types := map[string]string{}
	for _, line := range strings.Split(string(r.get("/v2/metrics").body), "\n") {
		if rest, ok := strings.CutPrefix(line, "# TYPE "); ok {
			name, kind, _ := strings.Cut(rest, " ")
			types[name] = kind
		}
	}
	return types
}

// A dashboard or an alert on a metric the agent does not have shows nothing and fires never: every name in the examples is
// one the agent answers.
func TestEveryMetricOfTheExamplesExists(t *testing.T) {
	types := everySeries(t)
	exists := func(name string) bool {
		if _, ok := types[name]; ok {
			return true
		}
		for _, suffix := range []string{"_bucket", "_sum", "_count"} {
			if base, ok := strings.CutSuffix(name, suffix); ok && types[base] == "histogram" {
				return true
			}
		}
		return false
	}
	check := func(file, text string) {
		t.Helper()
		names := metricName.FindAllString(text, -1)
		if len(names) == 0 {
			t.Errorf("%s: no metric in %q", file, text)
		}
		for _, name := range names {
			if !exists(name) {
				t.Errorf("%s: the agent does not answer %s", file, name)
			}
		}
	}

	rules, err := os.ReadFile(filepath.Join(examples, "prometheus", "keelson.rules.yml"))
	if err != nil {
		t.Fatal(err)
	}
	check("keelson.rules.yml", string(rules))

	dashboards, err := filepath.Glob(filepath.Join(examples, "grafana", "*.json"))
	if err != nil || len(dashboards) != 2 {
		t.Fatalf("dashboards %v %v", dashboards, err)
	}
	for _, path := range dashboards {
		b, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		var d struct {
			Panels []struct {
				Targets []struct {
					Expr string `json:"expr"`
				} `json:"targets"`
			} `json:"panels"`
			Templating struct {
				List []struct {
					Definition string `json:"definition"`
				} `json:"list"`
			} `json:"templating"`
		}
		if err := json.Unmarshal(b, &d); err != nil {
			t.Fatalf("%s: %v", path, err)
		}
		for _, v := range d.Templating.List {
			if v.Definition != "" {
				check(filepath.Base(path), v.Definition)
			}
		}
		for _, p := range d.Panels {
			for _, target := range p.Targets {
				check(filepath.Base(path), target.Expr)
			}
		}
	}
}
