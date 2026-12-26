package traffic

import (
	"strings"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/sitecheck"
)

// caddyLine is an access entry as Caddy 2 writes it with the JSON encoder (shortened headers).
const caddyLine = `{"level":"info","ts":1764930000.25,"logger":"http.log.access.access","msg":"handled request","request":{"remote_ip":"203.0.113.9","remote_port":"51234","client_ip":"203.0.113.9","proto":"HTTP/2.0","method":"POST","host":"Shop.Example.com:443","uri":"/api/login?token=secret&x=1","headers":{"User-Agent":["curl/8"]},"tls":{"resumed":false}},"bytes_read":42,"user_id":"","duration":0.0625,"size":1234,"status":502,"resp_headers":{"Server":["Caddy"]}}`

func TestParseReadsWhatTheCountsNeedAndDropsTheQuery(t *testing.T) {
	e, ok := Parse([]byte(caddyLine))
	if !ok {
		t.Fatal("a Caddy access entry is read")
	}
	want := Entry{
		Time: time.Unix(1764930000, 250_000_000).UTC(), Host: "shop.example.com", Method: "POST", Path: "/api/login",
		Status: 502, DurationMs: 62.5, Size: 1234,
	}
	if e != want {
		t.Errorf("got %+v\nwant %+v", e, want)
	}
}

func TestParseSkipsWhatIsNotAnAccessEntry(t *testing.T) {
	for _, line := range []string{
		``,
		`not json`,
		`{"level":"info","ts":1764930000,"logger":"tls","msg":"certificate obtained"}`,
		caddyLine[:80], // a fragment
	} {
		if _, ok := Parse([]byte(line)); ok {
			t.Errorf("%q must be skipped", line)
		}
	}
}

func TestTheChecksOfASiteAreNoTraffic(t *testing.T) {
	line := strings.Replace(caddyLine, "curl/8", sitecheck.UserAgent, 1)
	if _, ok := Parse([]byte(line)); ok {
		t.Error("a visit of the site check was counted")
	}
}

func TestNormalHost(t *testing.T) {
	for in, want := range map[string]string{
		"WWW.Example.com":    "www.example.com",
		"example.com:8443":   "example.com",
		"example.com.":       "example.com",
		"[2001:db8::1]:443":  "[2001:db8::1]",
		"[2001:db8::1]":      "[2001:db8::1]",
		"shop.example.com":   "shop.example.com",
		"shop.example.com.:": "shop.example.com",
	} {
		if got := normalHost(in); got != want {
			t.Errorf("normalHost(%q) = %q, want %q", in, got, want)
		}
	}
}
