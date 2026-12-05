package store

import (
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

// counts adds requests that all took durationMs and answered status.
func counts(n int, status int, durationMs float64) TrafficCounts {
	var c TrafficCounts
	for range n {
		c.Add(status, durationMs, 100)
	}
	return c
}

func TestTrafficPercentilesComeFromTheHistogram(t *testing.T) {
	var c TrafficCounts
	if c.Percentile(0.95) != 0 {
		t.Errorf("no request, no latency")
	}
	// 90 fast requests (3 ms, in the 0-5 ms bucket) and 10 slow ones (800 ms, in the 600-1000 ms bucket).
	c.Merge(counts(90, 200, 3))
	c.Merge(counts(10, 503, 800))
	if p := c.Percentile(0.5); p <= 0 || p > 5 {
		t.Errorf("the median is in the fast bucket: %v", p)
	}
	// Rank 95 is the middle of the slow bucket: between its bounds, never above the slowest request.
	if p := c.Percentile(0.95); p <= 600 || p > 800 {
		t.Errorf("p95 must fall in the slow bucket, bounded by the slowest request: %v", p)
	}
	if p := c.Percentile(0.99); p < c.Percentile(0.95) || p > 800 {
		t.Errorf("p99 is at least p95 and at most the slowest request: %v", p)
	}
	if c.Requests != 100 || c.S2xx != 90 || c.S5xx != 10 || c.Bytes != 10000 || c.MaxMs != 800 {
		t.Errorf("counts: %+v", c)
	}

	// A request slower than every bound is in the last bucket, which the slowest request closes.
	slow := counts(1, 200, 42_000)
	if p := slow.Percentile(0.99); p <= 10_000 || p > 42_000 {
		t.Errorf("beyond the last bound the slowest request bounds the estimate: %v", p)
	}
	// A status that is not 2xx to 5xx (none, or 1xx) counts as a request and in no class.
	odd := counts(1, 0, 1)
	if odd.Requests != 1 || odd.S2xx+odd.S3xx+odd.S4xx+odd.S5xx != 0 {
		t.Errorf("a request without a status: %+v", odd)
	}
}

func TestAddTrafficAddsUpMinutesAndHoursAndKeepsTheCursorWithThem(t *testing.T) {
	st := open(t)
	web := model.Ref{Project: "shop", Service: "web", Env: "production"}
	row := func(at time.Time, c TrafficCounts) TrafficRow {
		return TrafficRow{Minute: at.Truncate(time.Minute), Host: "shop.example.com", Ref: web, TrafficCounts: c}
	}
	cur := TrafficCursor{Path: "/var/log/access.log", Inode: 42, Offset: 1000}
	// Two writes of the same minute (a minute is read in several cycles), and one of the next minute.
	must(t, st.AddTraffic(ctx, []TrafficRow{row(t0, counts(3, 200, 10))}, nil, cur))
	cur.Offset = 2000
	must(t, st.AddTraffic(ctx, []TrafficRow{row(t0.Add(20*time.Second), counts(2, 500, 20)), row(t0.Add(time.Minute), counts(5, 200, 10))}, nil, cur))

	got, err := st.ReadTrafficCursor(ctx)
	if err != nil || got != cur {
		t.Fatalf("the cursor is the last one written: %+v, %v", got, err)
	}
	minutes, err := st.TrafficSeries(ctx, TrafficFilter{}, t0, time.Minute, false)
	if err != nil {
		t.Fatal(err)
	}
	if len(minutes) != 2 || minutes[0].Requests != 5 || minutes[0].S5xx != 2 || minutes[1].Requests != 5 || minutes[0].Ref != web {
		t.Fatalf("two minutes, the first written twice and added up: %+v", minutes)
	}
	hours, err := st.TrafficSeries(ctx, TrafficFilter{}, t0, time.Hour, true)
	if err != nil {
		t.Fatal(err)
	}
	if len(hours) != 1 || hours[0].Requests != 10 || hours[0].S5xx != 2 || hours[0].MaxMs != 20 {
		t.Fatalf("one hour holding every request: %+v", hours)
	}
	if other, _ := st.TrafficSeries(ctx, TrafficFilter{Ref: &model.Ref{Project: "shop", Service: "api", Env: "production"}}, t0, time.Hour, true); len(other) != 0 {
		t.Errorf("a filter on another service keeps nothing: %+v", other)
	}
	windows, err := st.TrafficWindows(ctx, t0)
	if err != nil || len(windows) != 1 || windows[0].Requests != 10 || windows[0].Errors != 2 || windows[0].Ref != web {
		t.Fatalf("the window adds up the minutes: %+v, %v", windows, err)
	}
}

func TestTrafficErrorsKeepTheLatestPerHostAndArePrunedWithTheHours(t *testing.T) {
	st := open(t)
	var errs []TrafficError
	for i := range 30 {
		errs = append(errs, TrafficError{Host: "a.example.com", Time: t0.Add(time.Duration(i) * time.Second), Method: "GET", Path: "/x", Status: 502, DurationMs: 3})
	}
	errs = append(errs, TrafficError{Host: "b.example.com", Time: t0, Method: "POST", Path: "/y", Status: 500})
	must(t, st.AddTraffic(ctx, nil, errs, TrafficCursor{}))

	a, err := st.TrafficErrors(ctx, TrafficFilter{Host: "a.example.com"}, t0, 100)
	if err != nil {
		t.Fatal(err)
	}
	if len(a) != trafficErrorsKept || !a[0].Time.Equal(t0.Add(29*time.Second)) {
		t.Fatalf("the latest %d of a host, newest first: %d, first %v", trafficErrorsKept, len(a), a[0].Time)
	}
	if b, _ := st.TrafficErrors(ctx, TrafficFilter{Host: "b.example.com"}, t0, 100); len(b) != 1 || b[0].Ref != nil {
		t.Fatalf("another host keeps its own, without a service: %+v", b)
	}

	must(t, st.AddTraffic(ctx, []TrafficRow{{Minute: t0, Host: "a.example.com", TrafficCounts: counts(1, 200, 1)}}, nil, TrafficCursor{}))
	res, err := st.Prune(ctx, RetentionPolicy{TrafficMinutes: TrafficMinutesKept, TrafficHours: TrafficHoursKept}, t0.Add(TrafficMinutesKept+time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	if res.Traffic != 1 {
		t.Errorf("after two days only the minute goes: %+v", res)
	}
	res, err = st.Prune(ctx, RetentionPolicy{TrafficMinutes: TrafficMinutesKept, TrafficHours: TrafficHoursKept}, t0.Add(TrafficHoursKept+time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	if res.Traffic != 1+trafficErrorsKept+1 {
		t.Errorf("after a month the hour and the errors go: %+v", res)
	}
}
