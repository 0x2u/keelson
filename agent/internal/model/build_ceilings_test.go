package model

import (
	"strings"
	"testing"
)

func buildOf(t *testing.T, block string) *Build {
	t.Helper()
	ps, is := ParseProjects([]byte("schema: 2\nproject: p\nservices:\n  web:\n    kind: container\n    image: x/y\n    build: "+block+"\n"), "p.yaml")
	if ps == nil {
		t.Fatalf("project: %v", is)
	}
	return ps[0].Services["web"].Spec.(*Container).Build
}

func serverOf2(t *testing.T, doc string) *Server {
	t.Helper()
	srv, is := ParseServer([]byte(doc), "server.yaml")
	if srv == nil {
		t.Fatalf("server: %v", is)
	}
	return srv
}

func TestBuildCeilingsRefuseWhatIsAboveThemAndNeverClamp(t *testing.T) {
	cases := []struct {
		name, server, block, want string
	}{
		{"memory", "platform: {build_limits: {memory: 1g}}", "{memory: 2g}", "memory"},
		{"default memory counts", "platform: {build_limits: {memory: 1g}}", "{dockerfile: Dockerfile}", "memory"},
		{"cpus", "platform: {build_limits: {cpus: 1}}", "{cpus: 2}", "CPUs"},
		{"timeout", "platform: {build_limits: {timeout: 5m}}", "{timeout: 10m}", "timeout"},
		{"default timeout counts", "platform: {build_limits: {timeout: 5m}}", "{dockerfile: Dockerfile}", "timeout"},
		{"source size", "platform: {build_limits: {max_source: 100m}}", "{max_source: 200m}", "source"},
		{"source host", "platform: {build_limits: {source_hosts: [git.example.com]}}", "{dockerfile: Dockerfile}", "source_hosts"},
		{"host network", "", "{network: host}", "host network"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			err := serverOf2(t, "schema: 2\nserver: b\n"+c.server+"\n").BuildCeilings().Check(buildOf(t, c.block))
			if err == nil || !strings.Contains(err.Error(), c.want) {
				t.Errorf("error %v, want one that says %q", err, c.want)
			}
		})
	}
}

func TestBuildCeilingsLetWhatIsWithinThemThrough(t *testing.T) {
	srv := serverOf2(t, "schema: 2\nserver: b\nplatform: {build_limits: {memory: 3g, cpus: 3, timeout: 30m, max_source: 512m, host_network: true}}\n")
	for _, block := range []string{"{memory: 3g, cpus: 3, timeout: 30m}", "{network: host}", "{dockerfile: Dockerfile}"} {
		if err := srv.BuildCeilings().Check(buildOf(t, block)); err != nil {
			t.Errorf("%s: %v", block, err)
		}
	}
	// A server that says nothing keeps the defaults of the schema, and a build block of defaults is within them.
	if err := (*Server)(nil).BuildCeilings().Check(buildOf(t, "{dockerfile: Dockerfile}")); err != nil {
		t.Errorf("defaults: %v", err)
	}
}

func TestOnlyANamedServerIsNamed(t *testing.T) {
	if !serverOf2(t, "schema: 2\nserver: a\n").IsNamed("a") || serverOf2(t, "schema: 2\nserver: a\n").IsNamed("b") || (*Server)(nil).IsNamed("a") {
		t.Error("IsNamed")
	}
	if (&Server{}).IsNamed("") {
		t.Error("a server with no name is called nothing, not the empty name")
	}
}

func TestByteSizeIsWrittenForAPerson(t *testing.T) {
	for n, want := range map[ByteSize]string{512: "512 B", 2048: "2.0 KiB", 3 << 30: "3.0 GiB", 1536 << 20: "1.5 GiB"} {
		if got := n.String(); got != want {
			t.Errorf("%d: %q, want %q", int64(n), got, want)
		}
	}
}
