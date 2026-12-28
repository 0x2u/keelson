// Package traffic follows the proxy's access log: it reads the JSON lines Caddy writes for every request, counts them per
// minute and per host (requests by class of status, bytes, a latency histogram) and keeps the latest 5xx answers, into the
// store. Where the reading stands is written with the counts, so a restart of the agent or a rotation of the file counts
// no line twice. What is older than the retention is deleted by store.Prune, not here.
package traffic

import (
	"encoding/json"
	"math"
	"strings"
	"time"

	"github.com/0x2u/keelson/agent/internal/sitecheck"
)

// Entry is one request of the access log, with what the counts need.
type Entry struct {
	Time time.Time
	// Host is the name the client asked for, lowercase, without a port.
	Host   string
	Method string
	// Path is the URI without its query: a query often carries a token.
	Path       string
	Status     int
	DurationMs float64
	Size       int64
}

// accessLine is the part of Caddy's JSON access entry that is read. ts and duration are in seconds (the defaults of the
// JSON encoder the agent configures).
type accessLine struct {
	TS      float64 `json:"ts"`
	Request struct {
		Method string `json:"method"`
		Host   string `json:"host"`
		URI    string `json:"uri"`
		// ClientIP is RemoteIP, or what a trusted proxy in front of Caddy says it is.
		ClientIP string `json:"client_ip"`
		RemoteIP string `json:"remote_ip"`
		// Headers is read for the user agent alone.
		Headers struct {
			UserAgent []string `json:"User-Agent"`
		} `json:"headers"`
	} `json:"request"`
	Duration float64 `json:"duration"`
	Size     int64   `json:"size"`
	Status   int     `json:"status"`
}

// Parse reads one line of the access log. ok is false for a line that is not an access entry (a fragment, another
// logger's entry) and for a visit of Keelson's own check of the site, once a minute: it is skipped.
func Parse(line []byte) (e Entry, ok bool) {
	_, e, ok = parse(line)
	return e, ok
}

func parse(line []byte) (l accessLine, e Entry, ok bool) {
	if err := json.Unmarshal(line, &l); err != nil || l.TS <= 0 || l.Request.Method == "" {
		return l, Entry{}, false
	}
	if ua := l.Request.Headers.UserAgent; len(ua) == 1 && ua[0] == sitecheck.UserAgent {
		return l, Entry{}, false
	}
	sec, frac := math.Modf(l.TS)
	path, _, _ := strings.Cut(l.Request.URI, "?")
	return l, Entry{
		Time:       time.Unix(int64(sec), int64(frac*1e9)).UTC(),
		Host:       normalHost(l.Request.Host),
		Method:     l.Request.Method,
		Path:       path,
		Status:     l.Status,
		DurationMs: max(l.Duration, 0) * 1000,
		Size:       l.Size,
	}, true
}

// normalHost is a Host header as a route names it: lowercase, without a port or a trailing dot.
func normalHost(h string) string {
	h = strings.ToLower(h)
	if i := strings.LastIndexByte(h, ':'); i >= 0 && i > strings.LastIndexByte(h, ']') {
		h = h[:i]
	}
	return strings.TrimSuffix(h, ".")
}
