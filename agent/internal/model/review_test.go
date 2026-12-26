package model

import (
	"slices"
	"strings"
	"testing"
)

// found is what a review finds, as "rule service envs".
func found(t *testing.T, cfg *Config) []string {
	t.Helper()
	out := []string{}
	for _, r := range cfg.Review(cfg.Projects[0]) {
		if r.Title == "" || r.Detail == "" || r.Fix == "" {
			t.Errorf("%s says too little: %+v", r.Rule, r)
		}
		s := string(r.Rule) + " " + r.Service
		for _, e := range r.Envs {
			s += " " + e
		}
		out = append(out, s)
	}
	return out
}

func TestAReviewFindsWhatAFileLeavesOut(t *testing.T) {
	cfg := config(t, "schema: 2\nserver: node-a\nplatform: {allow: [docker_socket]}\n", `schema: 2
project: shop
environments:
  production: {}
  staging: {}
  previews: {from: production, per: pull_request, routes: [{host: "pr-{pr}.shop.example.com", to: web}]}
resources: {volumes: {uploads: {}, files: {}}}
services:
  web:
    kind: container
    image: ghcr.io/x/web
    run: {strategy: replace, port: 3000, publish: ["8080:3000", "127.0.0.1:8081:3000"], volumes: ["uploads:/up", "files:/files", "/var/run/docker.sock:/var/run/docker.sock"]}
  off: {kind: container, image: ghcr.io/x/off, enabled: false}
  files: {kind: database, engine: volume, volume: files}
routes: [{host: shop.example.com, to: web}]
`)
	want := []string{
		"open-port web production staging", "host-access web production staging", "no-backup files production", "nobody-told ",
		"no-health web production staging", "no-memory-limit web production staging", "volume-not-backed-up web production",
	}
	got := found(t, cfg)
	slices.Sort(got)
	slices.Sort(want)
	if !slices.Equal(got, want) {
		t.Errorf("found\n%q\nwant\n%q", got, want)
	}
	first := cfg.Review(cfg.Projects[0])
	if i := slices.IndexFunc(first, func(r ReviewItem) bool { return r.Severity == ReviewInfo }); slices.ContainsFunc(first[i:], func(r ReviewItem) bool { return r.Severity == ReviewWarning }) {
		t.Error("a warning comes after an info")
	}
}

func TestAReviewOfACompleteFileFindsNothing(t *testing.T) {
	const server = "schema: 2\nserver: node-a\nconnections: {telegram/ops: {type: telegram, chat_id: \"1\"}, s3/backups: {type: s3, endpoint: \"https://s3.example.com\", bucket: b, access_key_id: k}}\nnotifications: {channels: [telegram/ops]}\nplatform: {backups: {destinations: [{connection: s3/backups}], recipients: [age1ql3z7hjy54pw3hyww5ayyfg7zqgvc7w3j2elw8zmrj2kg5sfn9aqmcac8p]}}\n"
	const doc = `schema: 2
project: shop
services:
  web: {kind: container, image: ghcr.io/x/web, run: {port: 3000, health: {path: /healthz}, resources: {memory: 256m}}}
  db: {kind: database, engine: postgres, managed: true, backups: {schedule: "0 3 * * *"}}
routes: [{host: shop.example.com, to: web}]
`
	if got := found(t, config(t, server, doc)); len(got) != 0 {
		t.Errorf("found %q", got)
	}
	// Without the server's destinations, the same backups stay beside what they protect.
	if got := found(t, config(t, "schema: 2\nserver: node-a\nconnections: {telegram/ops: {type: telegram, chat_id: \"1\"}, s3/backups: {type: s3, endpoint: \"https://s3.example.com\", bucket: b, access_key_id: k}}\nnotifications: {channels: [telegram/ops]}\n", doc)); !slices.Equal(got, []string{"backup-on-this-server db production"}) {
		t.Errorf("found %q", got)
	}
}

func TestWhichPublishedPortsAreOpenToAll(t *testing.T) {
	for pub, want := range map[string]bool{
		"8080:80": true, "53:53/udp": true, "0.0.0.0:8080:80": true, "[::]:8080:80": true,
		"127.0.0.1:8080:80": false, "[::1]:8080:80": false, "10.0.0.4:8080:80/tcp": false,
	} {
		if publishedToAll(pub) != want {
			t.Errorf("%s: %v", pub, !want)
		}
	}
	if got := lastParts("[::]:8080:80/tcp"); got != "8080:80/tcp" {
		t.Error(got)
	}
}

func TestAReviewSaysAProjectSharesItsNetworkWithItsNeighbours(t *testing.T) {
	const server = "schema: 2\nserver: node-a\nconnections: {telegram/ops: {type: telegram, chat_id: \"1\"}}\nnotifications: {channels: [telegram/ops]}\n"
	const web = "services:\n  web: {kind: container, image: ghcr.io/x/web, run: {port: 3000, health: {path: /healthz}, resources: {memory: 256m}%s}}\n"
	for _, tc := range []struct {
		key, run  string
		neighbour bool
		want      []string
	}{
		{"", "", true, []string{"shared-network "}},
		{"", "", false, []string{}},
		{"network: private\n", "", true, []string{}},
		{"network: shared\n", "", true, []string{}},
		{"", ", network: edge", true, []string{}},
	} {
		cfg := config(t, server, "schema: 2\nproject: shop\n"+tc.key+strings.Replace(web, "%s", tc.run, 1))
		if tc.neighbour {
			cfg.Projects = append(cfg.Projects, &Project{Name: "blog"})
		}
		if got := found(t, cfg); !slices.Equal(got, tc.want) {
			t.Errorf("%+v: found %q", tc, got)
		}
	}
}

func TestTheNetworkOfAProjectIsPrivateOrShared(t *testing.T) {
	const rest = "services: {web: {kind: container, image: nginx}}\n"
	if ps, is := ParseProjects([]byte("schema: 2\nproject: shop\nnetwork: privat\n"+rest), "p.yaml"); ps != nil || len(is) != 1 || is[0].Line != 3 {
		t.Errorf("a typo passes, or its line is lost: %v", is)
	}
	for text, want := range map[string]string{"": "", "network: shared\n": "", "network: private\n": "keelson-net-shop"} {
		ps, is := ParseProjects([]byte("schema: 2\nproject: shop\n"+text+rest), "p.yaml")
		if ps == nil {
			t.Fatal(is)
		}
		if got := ps[0].PrivateNetwork(); got != want {
			t.Errorf("%q: %q", text, got)
		}
	}
}

func TestAReviewAdvisesToRehearseAMigration(t *testing.T) {
	const doc = `schema: 2
project: shop
network: private
services:
  db: {kind: database, engine: postgres, managed: %s}
  web:
    kind: container
    image: ghcr.io/x/web
    uses: [{database: db, env: DATABASE_URL}]
    before_activate: [{name: migrate, %srun: {command: [m]}}]
`
	for _, tc := range []struct {
		managed, key string
		want         bool
	}{
		{"true", "", true},
		{"true", "rehearse: true, ", false},
		{"true", "rehearse: false, ", false},
		{"false, host: h, user: u, database: x, uses: [{connection: postgres/main}]", "", false}, // only the platform's database can be copied for a step
	} {
		text := strings.Replace(strings.Replace(doc, "%s", tc.managed, 1), "%s", tc.key, 1)
		got := slices.Contains(found(t, config(t, "schema: 2\nserver: node-a\n", text)), "migration-not-rehearsed web production")
		if got != tc.want {
			t.Errorf("%+v: advised %v", tc, got)
		}
	}
}
