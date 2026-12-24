package api

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
	"github.com/0x2u/keelson/agent/internal/traffic"
)

type fakeTraffic struct {
	status traffic.Status
	totals []traffic.HostTotals
}

func (f fakeTraffic) Status() traffic.Status       { return f.status }
func (f fakeTraffic) Totals() []traffic.HostTotals { return f.totals }

func TestMetricsOfTheProxyAndOfWhatServicesUse(t *testing.T) {
	r := newRig(t)
	web := model.Ref{Project: "shop", Service: "web", Env: "production"}
	h := traffic.HostTotals{Host: "shop.example", Ref: web, DurationMs: 20062}
	h.Add(200, 2, 100)
	h.Add(200, 60, 100)
	h.Add(503, 20000, 0)
	unknown := traffic.HostTotals{}
	unknown.Add(404, 1, 0)
	r.api.d.Traffic = fakeTraffic{traffic.Status{Path: "/var/log/caddy/access.log", Reading: true}, []traffic.HostTotals{unknown, h}}
	if err := r.st.AddStats(context.Background(), []store.StatSample{{Time: time.Now(), Ref: web, Container: "shop-web", CPUPercent: 150, MemUsage: 1 << 20, MemLimit: 1 << 30}}); err != nil {
		t.Fatal(err)
	}

	body := string(r.get("/v2/metrics").body)
	const l = `host="shop.example",service="web",project="shop",environment="production"`
	for _, want := range []string{
		"# TYPE keelson_http_requests_total counter",
		`keelson_http_requests_total{` + l + `,code="2xx"} 2`,
		`keelson_http_requests_total{` + l + `,code="4xx"} 0`,
		`keelson_http_requests_total{` + l + `,code="5xx"} 1`,
		`keelson_http_requests_total{code="4xx"} 1`,
		`keelson_http_response_bytes_total{` + l + `} 200`,
		"# TYPE keelson_http_request_duration_seconds histogram",
		// Cumulative, in the order of the bounds, up to the count.
		`keelson_http_request_duration_seconds_bucket{` + l + `,le="0.005"} 1` + "\n" + `keelson_http_request_duration_seconds_bucket{` + l + `,le="0.01"} 1`,
		`keelson_http_request_duration_seconds_bucket{` + l + `,le="0.075"} 2`,
		`keelson_http_request_duration_seconds_bucket{` + l + `,le="10"} 2` + "\n" + `keelson_http_request_duration_seconds_bucket{` + l + `,le="+Inf"} 3`,
		`keelson_http_request_duration_seconds_sum{` + l + `} 20.062`,
		`keelson_http_request_duration_seconds_count{` + l + `} 3`,
		"keelson_proxy_access_log_up 1",
		`keelson_service_cpu_cores{service="web",project="shop",environment="production"} 1.5`,
		`keelson_service_memory_bytes{service="web",project="shop",environment="production",kind="used"} 1048576`,
	} {
		if !strings.Contains(body, want+"\n") {
			t.Errorf("missing %q", want)
		}
	}
	if t.Failed() {
		t.Log(body)
	}

	// No access log: no series rather than zeros, which would read as a site nobody visits.
	r.api.d.Traffic = fakeTraffic{}
	if body := string(r.get("/v2/metrics").body); strings.Contains(body, "keelson_http_") || strings.Contains(body, "keelson_proxy_access_log_up") {
		t.Error("a server whose proxy writes no access log has nothing to say about its requests")
	}
}
