package api

import (
	"cmp"
	"math"
	"net/http"
	"slices"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

func (s *Server) trafficRoutes(h map[string]http.HandlerFunc) {
	h["GET /v2/traffic"] = s.traffic
}

// trafficRanges are the windows of the traffic with the width of a point (60 to 288 points) and whether the hourly table
// answers.
var trafficRanges = map[apitypes.TrafficRange]struct {
	span, step time.Duration
	hourly     bool
}{
	apitypes.TrafficRange1h:  {time.Hour, time.Minute, false},
	apitypes.TrafficRange24h: {24 * time.Hour, 5 * time.Minute, false},
	apitypes.TrafficRange7d:  {7 * 24 * time.Hour, time.Hour, true},
	apitypes.TrafficRange30d: {30 * 24 * time.Hour, 4 * time.Hour, true},
}

// trafficErrorsShown is how many of the latest 5xx answers an answer carries.
const trafficErrorsShown = 20

// traffic is GET /v2/traffic: what the proxy served, read from the store the access log fills.
func (s *Server) traffic(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	name := apitypes.TrafficRange(q.Get("range"))
	if name == "" {
		name = apitypes.TrafficRange24h
	}
	tr, ok := trafficRanges[name]
	if !ok {
		writeError(w, apitypes.CodeInvalid, "range must be 1h, 24h, 7d or 30d")
		return
	}
	f := store.TrafficFilter{Host: q.Get("host"), Project: q.Get("project")}
	if v := q.Get("service"); v != "" {
		ref, err := model.ParseRef(v)
		if err != nil {
			writeError(w, apitypes.CodeInvalid, err.Error())
			return
		}
		f.Ref = &ref
	}
	cfg := s.d.Config.Current()
	out := apitypes.Traffic{
		Range: name, StepSeconds: int64(tr.step.Seconds()), AlertPercent: cfg.Server.Notifications.TrafficErrorPercent(),
		Points: []apitypes.TrafficPoint{}, Hosts: []apitypes.TrafficHost{},
	}
	if s.d.Traffic != nil {
		st := s.d.Traffic.Status()
		out.Source = apitypes.TrafficSource{AccessLog: st.Path, Reading: st.Reading, Error: st.Error}
		if !st.LastLine.IsZero() {
			at := st.LastLine.UTC()
			out.Source.LastLine = &at
		}
	} else {
		out.Source.AccessLog = cfg.Server.ProxyAccessLog()
	}

	now := s.now()
	since := now.Add(-tr.span).Truncate(tr.step)
	c, cancel := reqCtx(r)
	defer cancel()
	buckets, err := s.d.Store.TrafficSeries(c, f, since, tr.step, tr.hourly)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	if out.Errors, err = s.d.Store.TrafficErrors(c, f, since, trafficErrorsShown); err != nil {
		s.fail(w, r, err)
		return
	}
	if len(buckets) == 0 {
		writeJSON(w, r, http.StatusOK, out)
		return
	}

	// Every series starts at the first step anything was recorded in, the same for every host so that they line up: before
	// it the access log was not read, which is not the same as no request.
	first := buckets[0].Time
	for _, b := range buckets {
		if b.Time.Before(first) {
			first = b.Time
		}
	}
	steps := int(now.Sub(first)/tr.step) + 1
	var all store.TrafficCounts
	allSteps := make([]store.TrafficCounts, steps)
	for i := 0; i < len(buckets); {
		host := buckets[i].Host
		var total store.TrafficCounts
		perStep := make([]store.TrafficCounts, steps)
		latest := buckets[i].Ref
		for ; i < len(buckets) && buckets[i].Host == host; i++ {
			b := buckets[i]
			n := int(b.Time.Sub(first) / tr.step)
			if n < 0 || n >= steps {
				continue
			}
			perStep[n].Merge(b.TrafficCounts)
			allSteps[n].Merge(b.TrafficCounts)
			total.Merge(b.TrafficCounts)
			latest = b.Ref
		}
		all.Merge(total)
		th := apitypes.TrafficHost{Host: host, Totals: totalsOf(total), Points: pointsOf(perStep, first, tr.step)}
		if latest != (model.Ref{}) {
			th.Service = &latest
		}
		out.Hosts = append(out.Hosts, th)
	}
	slices.SortStableFunc(out.Hosts, func(a, b apitypes.TrafficHost) int { return cmp.Compare(b.Totals.Requests, a.Totals.Requests) })
	out.Totals = totalsOf(all)
	out.Points = pointsOf(allSteps, first, tr.step)
	writeJSON(w, r, http.StatusOK, out)
}

func pointsOf(steps []store.TrafficCounts, first time.Time, step time.Duration) []apitypes.TrafficPoint {
	out := make([]apitypes.TrafficPoint, len(steps))
	for i, c := range steps {
		out[i] = apitypes.TrafficPoint{Time: first.Add(time.Duration(i) * step).UTC(), TrafficTotals: totalsOf(c)}
	}
	return out
}

func totalsOf(c store.TrafficCounts) apitypes.TrafficTotals {
	t := apitypes.TrafficTotals{
		Requests: c.Requests, Status2xx: c.S2xx, Status3xx: c.S3xx, Status4xx: c.S4xx, Status5xx: c.S5xx, Bytes: c.Bytes,
		P50Ms: c.Percentile(0.5), P95Ms: c.Percentile(0.95), P99Ms: c.Percentile(0.99),
	}
	if c.Requests > 0 {
		t.ErrorPercent = math.Round(float64(c.S5xx)/float64(c.Requests)*10000) / 100
	}
	return t
}
