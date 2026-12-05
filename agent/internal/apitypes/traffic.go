package apitypes

import (
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

// TrafficRange is a window of the traffic.
type TrafficRange string

// The windows of the traffic: the last hour and day are read per minute, the week and the month per hour.
const (
	TrafficRange1h  TrafficRange = "1h"
	TrafficRange24h TrafficRange = "24h"
	TrafficRange7d  TrafficRange = "7d"
	TrafficRange30d TrafficRange = "30d"
)

// TrafficQuery is the query of GET /v2/traffic. The filters narrow together; none is every host.
type TrafficQuery struct {
	// Range is how far back to look; 24h when absent.
	Range TrafficRange `json:"range,omitempty"`
	// Host keeps one host, as the proxy answers for it ("*.example.com" for a wildcard; empty for every host).
	Host string `json:"host,omitempty"`
	// Project keeps the hosts whose route sends visitors to a service of this project.
	Project string `json:"project,omitempty"`
	// Service keeps the hosts whose route sends visitors to this service: "project/service@env".
	Service string `json:"service,omitempty"`
}

// Traffic is GET /v2/traffic: what the proxy served, from its access log, per host and in total.
type Traffic struct {
	Source TrafficSource `json:"source"`
	Range  TrafficRange  `json:"range"`
	// StepSeconds is the width of a point.
	StepSeconds int64 `json:"step_seconds"`
	// AlertPercent is the share of 5xx answers over 5 minutes from which a host raises traffic.errors.
	AlertPercent int `json:"alert_percent"`
	// Totals are the selected hosts together over the range.
	Totals TrafficTotals `json:"totals"`
	// Points are the selected hosts together, oldest first, one per step from the first one recorded in the range to now:
	// a step without a request is a point of zero.
	Points []TrafficPoint `json:"points"`
	// Hosts are the selected hosts, the busiest first.
	Hosts []TrafficHost `json:"hosts"`
	// Errors are the latest requests of the selected hosts answered with a 5xx in the range, newest first (at most 20).
	Errors []store.TrafficError `json:"errors"`
}

// TrafficSource says where the traffic comes from and whether it is being read.
type TrafficSource struct {
	// AccessLog is platform.proxy.access_log; absent when the server has none, and then there is no traffic.
	AccessLog string `json:"access_log,omitempty"`
	// Reading is true while the agent follows the file.
	Reading bool `json:"reading"`
	// Error says why the file is not read, or why the last read failed.
	Error string `json:"error,omitempty"`
	// LastLine is when the agent last read a request from the file.
	LastLine *time.Time `json:"last_line,omitempty"`
}

// TrafficTotals is what was served over a span: requests by class of status, bytes sent, the share of 5xx and the latency
// percentiles (milliseconds, estimated from a histogram).
type TrafficTotals struct {
	Requests  int64 `json:"requests"`
	Status2xx int64 `json:"status_2xx"`
	Status3xx int64 `json:"status_3xx"`
	Status4xx int64 `json:"status_4xx"`
	Status5xx int64 `json:"status_5xx"`
	Bytes     int64 `json:"bytes"`
	// ErrorPercent is the share of requests answered with a 5xx, in percent.
	ErrorPercent float64 `json:"error_percent"`
	P50Ms        float64 `json:"p50_ms"`
	P95Ms        float64 `json:"p95_ms"`
	P99Ms        float64 `json:"p99_ms"`
}

// TrafficPoint is what was served over one step.
type TrafficPoint struct {
	Time time.Time `json:"time"`
	TrafficTotals
}

// TrafficHost is one host of the proxy.
type TrafficHost struct {
	// Host is the name the proxy answers for; empty for the requests to a name no route answers for (scanners, a name
	// whose route is gone), counted together.
	Host string `json:"host"`
	// Service is the service its route sends visitors to; absent for a redirect, an address, or no route.
	Service *model.Ref    `json:"service,omitempty"`
	Totals  TrafficTotals `json:"totals"`
	// Points are as Traffic.Points, for this host alone.
	Points []TrafficPoint `json:"points"`
}
