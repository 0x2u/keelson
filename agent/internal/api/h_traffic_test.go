package api

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

func TestTrafficAnswersSeriesPerHostAlignedFromTheFirstRecordedStep(t *testing.T) {
	r := newRig(t)
	now := time.Now().UTC().Truncate(time.Minute)
	web := model.Ref{Project: "shop", Service: "web", Env: "production"}
	row := func(ago time.Duration, host string, ref model.Ref, ok, fail int64) store.TrafficRow {
		c := store.TrafficCounts{Requests: ok + fail, S2xx: ok, S5xx: fail, Bytes: 1000 * (ok + fail)}
		c.Latency[0] = ok + fail
		return store.TrafficRow{Minute: now.Add(-ago), Host: host, Ref: ref, TrafficCounts: c}
	}
	rows := []store.TrafficRow{
		row(3*time.Minute, "shop.example", web, 90, 10),
		row(time.Minute, "shop.example", web, 50, 0),
		row(2*time.Minute, "", model.Ref{}, 5, 0),
	}
	if err := r.st.AddTraffic(context.Background(), rows, nil, store.TrafficCursor{Path: "/var/log/caddy/access.log", Inode: 1, Offset: 10}); err != nil {
		t.Fatal(err)
	}

	a := r.get("/v2/traffic?range=1h")
	if a.status != http.StatusOK {
		t.Fatalf("status %d: %s", a.status, a.body)
	}
	var got apitypes.Traffic
	if err := json.Unmarshal(a.body, &got); err != nil {
		t.Fatal(err)
	}
	if got.Totals.Requests != 155 || got.Totals.Status5xx != 10 || got.StepSeconds != 60 {
		t.Fatalf("totals = %+v, step %d", got.Totals, got.StepSeconds)
	}
	if len(got.Hosts) != 2 || got.Hosts[0].Host != "shop.example" || got.Hosts[0].Service == nil || *got.Hosts[0].Service != web || got.Hosts[1].Service != nil {
		t.Fatalf("hosts = %+v", got.Hosts)
	}
	if n := len(got.Points); n != 4 || len(got.Hosts[0].Points) != n || len(got.Hosts[1].Points) != n {
		t.Fatalf("every series runs from the first step recorded to now: %d, %d, %d points", n, len(got.Hosts[0].Points), len(got.Hosts[1].Points))
	}
	if got.Hosts[0].Totals.ErrorPercent != 6.67 || got.Points[0].Requests != 100 || got.Points[2].Requests != 50 {
		t.Fatalf("host totals %+v, points %+v", got.Hosts[0].Totals, got.Points)
	}

	one := r.get("/v2/traffic?range=1h&service=" + "shop%2Fweb%40production")
	var only apitypes.Traffic
	if err := json.Unmarshal(one.body, &only); err != nil || len(only.Hosts) != 1 || only.Totals.Requests != 150 {
		t.Fatalf("a service keeps its hosts: %s", one.body)
	}
	if bad := r.get("/v2/traffic?range=2d"); bad.status != http.StatusBadRequest {
		t.Fatalf("an unknown range is refused: %d", bad.status)
	}
}
