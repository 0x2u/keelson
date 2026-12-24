package traffic

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"path/filepath"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

var (
	ctx = context.Background()
	// t0 is a minute boundary, so that the lines below fall in known minutes.
	t0  = time.Date(2026, 12, 5, 10, 0, 0, 0, time.UTC)
	web = model.Ref{Project: "shop", Service: "web", Env: "production"}
	pr  = model.Ref{Project: "shop", Service: "web", Env: "pr-7"}
)

// line is an access entry at, for host, answered with status after ms milliseconds.
func line(at time.Time, host, uri string, status int, ms float64) string {
	return fmt.Sprintf(`{"level":"info","ts":%f,"logger":"http.log.access.access","msg":"handled request","request":{"method":"GET","host":%q,"uri":%q},"duration":%f,"size":10,"status":%d}`+"\n",
		float64(at.UnixMilli())/1000, host, uri, ms/1000, status)
}

// flakySink is the store, refusing writes while down is set.
type flakySink struct {
	*store.Store
	down bool
}

func (f *flakySink) AddTraffic(ctx context.Context, rows []store.TrafficRow, errs []store.TrafficError, cur store.TrafficCursor) error {
	if f.down {
		return errors.New("disk full")
	}
	return f.Store.AddTraffic(ctx, rows, errs, cur)
}

func newRecorder(path string, sink Sink) *Recorder {
	hosts := map[string]model.Ref{"shop.example.com": web, "*.preview.example.com": pr, "old.example.com": {}}
	return New(Options{
		Path:  func() string { return path },
		Hosts: func(context.Context) (map[string]model.Ref, error) { return hosts, nil },
		Sink:  sink,
		Log:   slog.New(slog.NewTextHandler(io.Discard, nil)),
	})
}

func openStore(t *testing.T) *store.Store {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "agent.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	return st
}

// byHost reads back what was recorded per host since t0, in one bucket per host.
func byHost(t *testing.T, st *store.Store) map[string]store.TrafficBucket {
	t.Helper()
	buckets, err := st.TrafficSeries(ctx, store.TrafficFilter{}, t0, 24*time.Hour, false)
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]store.TrafficBucket{}
	for _, b := range buckets {
		out[b.Host] = b
	}
	return out
}

func TestRecorderCountsPerHostAndPutsEachHostOnItsService(t *testing.T) {
	st := openStore(t)
	l := newLog(t)
	r := newRecorder(l.path, st)
	l.write(line(t0, "shop.example.com", "/", 200, 12) +
		line(t0.Add(10*time.Second), "SHOP.example.com:443", "/checkout?card=4111", 502, 30) +
		line(t0.Add(time.Minute), "shop.example.com", "/", 404, 5) +
		line(t0, "pr-7.preview.example.com", "/", 200, 1) +
		line(t0, "old.example.com", "/", 301, 1) +
		line(t0, "scanner.invalid", "/wp-login.php", 404, 1) +
		"garbage\n")
	r.Cycle(ctx)

	got := byHost(t, st)
	if s := got["shop.example.com"]; s.Requests != 3 || s.S2xx != 1 || s.S4xx != 1 || s.S5xx != 1 || s.Ref != web {
		t.Errorf("the shop's requests, on its service: %+v", s)
	}
	if p := got["*.preview.example.com"]; p.Requests != 1 || p.Ref != pr {
		t.Errorf("a name under a wildcard counts for the wildcard: %+v", p)
	}
	if o := got["old.example.com"]; o.Requests != 1 || o.Ref != (model.Ref{}) {
		t.Errorf("a redirect has no service: %+v", o)
	}
	if u := got[""]; u.Requests != 1 {
		t.Errorf("a name no route answers for is counted under no name: %+v", u)
	}
	if len(got) != 4 {
		t.Errorf("hosts: %v", got)
	}
	minutes, _ := st.TrafficSeries(ctx, store.TrafficFilter{Host: "shop.example.com"}, t0, time.Minute, false)
	if len(minutes) != 2 || minutes[0].Requests != 2 || minutes[1].Requests != 1 {
		t.Errorf("one row per minute, by the time of the request: %+v", minutes)
	}
	errs, _ := st.TrafficErrors(ctx, store.TrafficFilter{}, t0, 10)
	if len(errs) != 1 || errs[0].Path != "/checkout" || errs[0].Status != 502 || errs[0].DurationMs != 30 || errs[0].Ref == nil || *errs[0].Ref != web {
		t.Errorf("the 5xx is kept without its query: %+v", errs)
	}
	if s := r.Status(); !s.Reading || s.Path != l.path || s.Error != "" || s.LastLine.IsZero() {
		t.Errorf("status: %+v", s)
	}
}

func TestRecorderNeverCountsALineTwiceAcrossARestartOrARefusedWrite(t *testing.T) {
	st := openStore(t)
	sink := &flakySink{Store: st}
	l := newLog(t)
	r := newRecorder(l.path, sink)
	l.write(line(t0, "shop.example.com", "/", 200, 1))
	r.Cycle(ctx)

	// The store refuses a write: what was read waits in memory, and the cursor does not move without it.
	l.write(line(t0, "shop.example.com", "/", 200, 1))
	sink.down = true
	r.Cycle(ctx)
	if c, _ := st.ReadTrafficCursor(ctx); c.Offset == 0 {
		t.Fatal("the first write recorded where the reading stood")
	}
	sink.down = false
	l.write(line(t0, "shop.example.com", "/", 200, 1))
	r.Cycle(ctx)
	if n := byHost(t, st)["shop.example.com"].Requests; n != 3 {
		t.Fatalf("every line once after the store came back: %d", n)
	}

	// A new agent on the same database goes on from the cursor, across a rotation that happened while it was down.
	l.write(line(t0, "shop.example.com", "/", 200, 1))
	l.rotate("access-1.log")
	l.write(line(t0, "shop.example.com", "/", 200, 1))
	again := newRecorder(l.path, st)
	again.Cycle(ctx)
	again.Cycle(ctx)
	if n := byHost(t, st)["shop.example.com"].Requests; n != 5 {
		t.Errorf("each line once across the restart: %d", n)
	}
}

func TestRecorderWithoutAnAccessLogDoesNothing(t *testing.T) {
	st := openStore(t)
	r := newRecorder("", st)
	r.Cycle(ctx)
	if s := r.Status(); s != (Status{}) {
		t.Errorf("no access log, no status: %+v", s)
	}
	if c, err := st.ReadTrafficCursor(ctx); err != nil || c != (store.TrafficCursor{}) {
		t.Errorf("nothing written: %+v, %v", c, err)
	}

	missing := newRecorder(filepath.Join(t.TempDir(), "not-yet.log"), st)
	missing.Cycle(ctx)
	if s := missing.Status(); s.Reading || s.Error == "" {
		t.Errorf("a file that does not exist yet is said: %+v", s)
	}
}

func TestLatestPerHostKeepsTheNewestOfEachHostInOrder(t *testing.T) {
	var errs []store.TrafficError
	for i := range 5 {
		errs = append(errs, store.TrafficError{Host: "a", Status: 500 + i}, store.TrafficError{Host: "b", Status: 500 + i})
	}
	got := latestPerHost(errs, 2)
	var seen []string
	for _, e := range got {
		seen = append(seen, fmt.Sprintf("%s%d", e.Host, e.Status))
	}
	if fmt.Sprint(seen) != "[a503 b503 a504 b504]" {
		t.Errorf("got %v", seen)
	}
}

func TestRecorderTotalsOnlyGrowAndFollowTheServiceOfTheHost(t *testing.T) {
	st := openStore(t)
	sink := &flakySink{Store: st}
	l := newLog(t)
	r := newRecorder(l.path, sink)
	l.write(line(t0, "shop.example.com", "/", 200, 12) + line(t0.Add(time.Minute), "shop.example.com", "/", 502, 30) + line(t0, "scanner.invalid", "/", 404, 1))
	r.Cycle(ctx)

	got := r.Totals()
	if len(got) != 2 || got[0].Host != "" || got[1].Host != "shop.example.com" {
		t.Fatalf("one total per host, the unknown names together: %+v", got)
	}
	if s := got[1]; s.Ref != web || s.Requests != 2 || s.S2xx != 1 || s.S5xx != 1 || s.DurationMs != 42 {
		t.Errorf("both minutes of the host, on its service: %+v", s)
	}

	// A write the store refuses is written again later: the lines are counted once all the same.
	sink.down = true
	l.write(line(t0, "shop.example.com", "/", 200, 1))
	r.Cycle(ctx)
	sink.down = false
	r.Cycle(ctx)
	// The host moves to another service: what it served before stays on the first one.
	r.hosts = map[string]model.Ref{"shop.example.com": pr}
	l.write(line(t0, "shop.example.com", "/", 200, 1))
	r.Cycle(ctx)
	byRef := map[model.Ref]int64{}
	for _, h := range r.Totals() {
		if h.Host != "" {
			byRef[h.Ref] = h.Requests
		}
	}
	if byRef[web] != 3 || byRef[pr] != 1 {
		t.Errorf("requests per service of the host: %+v", byRef)
	}
}
