package api

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/traffic"
)

func TestLogsShowTheOutputTheVisitsOrBoth(t *testing.T) {
	r := newRig(t)
	t0 := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	r.docker.logLines = []docker.LogLine{{Time: t0.Add(time.Second), Stream: "stdout", Line: "hello"}, {Time: t0.Add(3 * time.Second), Stream: "stderr", Line: "oops"}}
	r.docker.block = true
	path := filepath.Join(t.TempDir(), "access.log")
	var log strings.Builder
	for _, s := range []int{0, 2} {
		fmt.Fprintf(&log, `{"ts":%d,"request":{"client_ip":"203.0.113.9","method":"GET","host":"shop.example","uri":"/p%d?token=x","headers":{"User-Agent":["Firefox"]}},"duration":0.012,"status":200}`+"\n", t0.Unix()+int64(s), s)
	}
	if err := os.WriteFile(path, []byte(log.String()), 0o644); err != nil {
		t.Fatal(err)
	}
	hosts := map[string]model.Ref{"shop.example": webRef}
	r.api.d.Traffic = traffic.New(traffic.Options{
		Path:  func() string { return path },
		Hosts: func(context.Context) (map[string]model.Ref, error) { return hosts, nil },
		Log:   slog.New(slog.NewTextHandler(io.Discard, nil)),
	})
	logs := func(query string) string {
		var out []string
		for _, f := range frames(r.sseGet("/v2/services/shop%2Fweb/logs"+query, "", 300*time.Millisecond)) {
			if f.event == "error" {
				out = append(out, f.data)
			}
			for _, what := range []string{"hello", "oops", "/p0", "/p2"} {
				if f.event == "log" && strings.Contains(f.data, what) {
					out = append(out, what)
				}
			}
			if strings.Contains(f.data, "token") {
				t.Errorf("the query of the address is not shown: %s", f.data)
			}
		}
		return strings.Join(out, " ")
	}
	for query, want := range map[string]string{
		"":                        "hello oops",
		"?show=output":            "hello oops",
		"?show=visits":            "/p0 /p2",
		"?show=all":               "/p0 hello /p2 oops",
		"?show=all&tail=2":        "/p2 oops",
		"?show=all&stream=stderr": "oops",
		"?show=visits&since=" + t0.Add(time.Second).Format(time.RFC3339): "/p2",
	} {
		if got := logs(query); got != want {
			t.Errorf("%q: got %q, want %q", query, got, want)
		}
	}
	if text := r.sseGet("/v2/services/shop%2Fweb/logs?show=visits&tail=1", "", 300*time.Millisecond); !strings.Contains(text, `"stream":"visit","line":"200 GET shop.example/p2 12ms 203.0.113.9 \"Firefox\""`) {
		t.Errorf("a visit is a line: %s", text)
	}

	// The file is not where the agent looks, as with a Caddy in a container that keeps it to itself.
	there := path
	path += ".absent"
	if got := logs("?show=visits"); !strings.Contains(got, "is not read: the file does not exist") {
		t.Errorf("without the file: %q", got)
	}
	if got := logs("?show=all"); got != "hello oops" {
		t.Errorf("both, without the file: %q", got)
	}
	path = there

	// Without a domain, the visits say so and both are the output.
	clear(hosts)
	if got := logs("?show=visits"); !strings.Contains(got, "no domain leads to this service") {
		t.Errorf("without a domain: %q", got)
	}
	if text := r.sseGet("/v2/services/shop%2Fweb/logs?show=all", "", 300*time.Millisecond); !strings.Contains(text, "event: show\ndata: {\"show\":\"output\",\"why\":\"no domain leads") {
		t.Errorf("both, without a domain, says what is missing: %s", text)
	}
	if got := logs("?show=all"); got != "hello oops" {
		t.Errorf("both, without a domain: %q", got)
	}
	if res := r.get("/v2/services/shop%2Fweb/logs?show=x"); res.status != http.StatusBadRequest {
		t.Errorf("an unknown choice: %d", res.status)
	}
}
