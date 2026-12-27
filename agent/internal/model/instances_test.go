package model

import (
	"maps"
	"slices"
	"strings"
	"testing"
)

// config reads a server named node-a and the given project documents.
func config(t *testing.T, server string, projects ...string) *Config {
	t.Helper()
	srv, is := ParseServer([]byte(server), "server.yaml")
	if srv == nil {
		t.Fatalf("server: %v", is)
	}
	cfg := &Config{Server: srv}
	for _, doc := range projects {
		ps, is := ParseProjects([]byte(doc), "p.yaml")
		if ps == nil {
			t.Fatalf("project: %v", is)
		}
		cfg.Projects = append(cfg.Projects, ps...)
	}
	return cfg
}

const nodeA = "schema: 2\nserver: node-a\n"

func refs(in []Instance) []string {
	var out []string
	for _, i := range in {
		out = append(out, i.Ref.String())
	}
	return out
}

const shopDoc = `schema: 2
project: shop
secrets: [KEY]
environments:
  production: {server: node-a}
  staging:
    server: node-b
    services:
      worker: {server: node-a}
  previews:
    from: production
    per: pull_request
    routes: [{host: "pr-{pr}.shop.example.com", to: web}]
    services:
      web: {env: {PREVIEW: "1"}}
resources: {volumes: {data: {}}}
uses: [{connection: variables/shared}]
services:
  web:
    kind: container
    image: ghcr.io/x/web
    env: {MODE: production}
    secrets: [KEY]
    uses: [{connection: variables/own}]
    self: true
    run:
      port: 3000
      volumes: ["data:/data"]
      soak: 20s
      verify: [{path: /, status: 200}]
      canary: {steps: [10]}
      health: {path: /healthz}
    before_activate:
      - {name: hook, host: [true]}
  worker: {kind: container, image: ghcr.io/x/worker, run: {strategy: replace}}
  cron: {kind: job, host: [true]}
  db: {kind: database, engine: postgres, managed: true}
routes: [{host: shop.example.com, to: web}]
`

func TestInstancesAreThoseOfThisServer(t *testing.T) {
	cfg := config(t, nodeA+"platform: {allow: [host_steps]}\n", shopDoc)
	got := strings.Join(refs(cfg.Instances()), " ")
	// production lives here (all four services); staging lives on node-b except the worker, which a patch brings here;
	// the template is never an instance.
	want := "shop/cron@production shop/db@production shop/web@production shop/worker@production shop/worker@staging"
	if got != want {
		t.Fatalf("instances:\n got %s\nwant %s", got, want)
	}
	for _, in := range cfg.Instances() {
		if in.Project.Name != "shop" || in.Env.Name != in.Ref.Env || in.Service.Name != in.Ref.Service {
			t.Errorf("%s: inconsistent instance %+v", in.Ref, in)
		}
	}
}

func TestInstancesOnAnotherServer(t *testing.T) {
	cfg := config(t, "schema: 2\nserver: node-b\n", shopDoc)
	got := strings.Join(refs(cfg.Instances()), " ")
	want := "shop/cron@staging shop/db@staging shop/web@staging"
	if got != want {
		t.Fatalf("node-b: got %s, want %s", got, want)
	}
}

func TestInstancesWithoutPlacement(t *testing.T) {
	doc := "schema: 2\nproject: b\nservices:\n  z: {kind: container, image: x}\n  a: {kind: container, image: x}\n"
	other := "schema: 2\nproject: a\nenvironments: {staging: {}, production: {}}\nservices:\n  s: {kind: container, image: x}\n"
	for _, server := range []string{nodeA, "schema: 2\n"} {
		cfg := config(t, server, doc, other)
		got := strings.Join(refs(cfg.Instances()), " ")
		want := "a/s@production a/s@staging b/a@production b/z@production"
		if got != want {
			t.Errorf("server %q: got %s, want %s", server, got, want)
		}
	}
}

func TestStoppedInstancesAreListed(t *testing.T) {
	doc := `schema: 2
project: p
environments:
  production: {}
  staging: {enabled: false}
services:
  a: {kind: container, image: x}
  b: {kind: container, image: x, enabled: false}
`
	cfg := config(t, nodeA, doc)
	state := map[string]bool{}
	for _, in := range cfg.Instances() {
		state[in.Ref.String()] = in.Enabled()
	}
	want := map[string]bool{"p/a@production": true, "p/b@production": false, "p/a@staging": false, "p/b@staging": false}
	if len(state) != len(want) {
		t.Fatalf("got %v", state)
	}
	for k, v := range want {
		if got, ok := state[k]; !ok || got != v {
			t.Errorf("%s: enabled=%v listed=%v, want %v", k, got, ok, v)
		}
	}
}

func TestInstantiate(t *testing.T) {
	cfg := config(t, nodeA, shopDoc)
	p := cfg.Projects[0]
	env, err := p.Instantiate("previews", 12)
	if err != nil {
		t.Fatal(err)
	}
	if env.Name != "pr-12" || env.Generated || env.Template != "previews" || env.PullRequest != 12 {
		t.Errorf("identity: %+v", env)
	}
	if len(env.Routes) != 1 || env.Routes[0].Host != "pr-12.shop.example.com" {
		t.Errorf("routes: %+v", env.Routes)
	}
	if len(env.Uses) != 0 || len(env.Secrets) != 0 {
		t.Errorf("a preview inherits no use or secret of its source: %v %v", env.Uses, env.Secrets)
	}
	if got := strings.Join(sortedKeys(env.Services), " "); got != "web worker" {
		t.Errorf("a preview holds containers, static and files services only: %s", got)
	}
	web := env.Services["web"].Spec.(*Container)
	if len(web.Env) != 1 || web.Env["PREVIEW"] != "1" {
		t.Errorf("a preview has its own variables only: %v", web.Env)
	}
	if len(web.Secrets) != 0 || len(web.Uses) != 0 || len(web.BeforeActivate) != 0 || web.Self {
		t.Errorf("secrets, uses, release steps and self are not inherited: %+v", web)
	}
	r := web.Run
	if len(r.Volumes) != 0 || r.Soak != nil || len(r.Verify) != 0 || r.Canary != nil {
		t.Errorf("volumes, soak, verify and canary are not inherited: %+v", r)
	}
	if r.Port.Container != 3000 || r.Health == nil || r.Health.Path != "/healthz" || web.Image != "ghcr.io/x/web" {
		t.Errorf("image, port and health are: %+v", web)
	}
	if got := env.Services["web"].Name; got != "web" {
		t.Errorf("name: %q", got)
	}

	// The project and its production are untouched, and the instances do not share what they edit.
	prod, _ := p.Effective(EnvProduction)
	pw := prod.Services["web"].Spec.(*Container)
	if pw.Env["MODE"] != "production" || len(pw.Secrets) != 1 || len(pw.Run.Volumes) != 1 || pw.Run.Soak == nil {
		t.Errorf("production changed: %+v", pw)
	}
	if prod.Routes[0].Host != "shop.example.com" {
		t.Errorf("production routes: %+v", prod.Routes)
	}
	again, err := p.Instantiate("previews", 345)
	if err != nil || again.Routes[0].Host != "pr-345.shop.example.com" || env.Routes[0].Host != "pr-12.shop.example.com" {
		t.Errorf("a second instance: %v %+v / %+v", err, again.Routes, env.Routes)
	}

	in := cfg.EnvInstances(p, env)
	if got := strings.Join(refs(in), " "); got != "shop/web@pr-12 shop/worker@pr-12" {
		t.Errorf("EnvInstances: %s", got)
	}
}

func TestInstantiateRefusals(t *testing.T) {
	cfg := config(t, nodeA, shopDoc)
	p := cfg.Projects[0]
	for _, c := range []struct {
		name string
		env  string
		pr   int
	}{{"zero", "previews", 0}, {"negative", "previews", -3}, {"too large", "previews", MaxPreviewNumber + 1}, {"not a template", "staging", 1}, {"unknown", "nope", 1}} {
		if _, err := p.Instantiate(c.env, c.pr); err == nil {
			t.Errorf("%s: accepted", c.name)
		}
	}
	if _, err := p.Instantiate("previews", MaxPreviewNumber); err != nil {
		t.Errorf("the largest number: %v", err)
	}
}

func TestPreviewBringsBackWhatItAsksFor(t *testing.T) {
	doc := `schema: 2
project: p
secrets: [KEY]
environments:
  production: {}
  previews:
    from: production
    per: pull_request
    secrets: [KEY]
    uses: [{connection: variables/shared}]
    routes: [{host: "{pr}-p.example.com", to: web}]
    services:
      web: {secrets: [KEY], run: {soak: 5s}}
services:
  web: {kind: container, image: x, run: {port: 80, soak: 30s}}
routes: [{host: p.example.com, to: web}]
`
	cfg := config(t, nodeA, doc)
	env, err := cfg.Projects[0].Instantiate("previews", 7)
	if err != nil {
		t.Fatal(err)
	}
	web := env.Services["web"].Spec.(*Container)
	if len(web.Secrets) != 1 || web.Run.Soak == nil || web.Run.Soak.Std().Seconds() != 5 {
		t.Errorf("a patch of the template is the preview's own: %+v", web)
	}
	if len(env.Secrets) != 1 || len(env.Uses) != 1 {
		t.Errorf("env level: %v %v", env.Secrets, env.Uses)
	}
	if env.Routes[0].Host != "7-p.example.com" {
		t.Errorf("host: %s", env.Routes[0].Host)
	}
}

// hostNetworkDoc is a project whose production alternates between two ports of the host, with what the template says of web.
func hostNetworkDoc(web string) string {
	return `schema: 2
project: p
environments:
  production: {}
  previews:
    from: production
    per: pull_request
    routes: [{host: "{pr}-p.example.com", to: web}]
    services: {web: {` + web + `}}
services:
  web:
    kind: container
    image: x
    env: {MODE: production}
    run: {network: host, port: {host: [3000, 3001], env: LISTEN}, health: {path: /healthz}}
  worker: {kind: container, image: y, run: {network: host}}
routes: [{host: p.example.com, to: web}]
`
}

// On the host network a preview would listen on a port of production, and the visitors of one would reach the other.
func TestAPreviewLeavesTheHostNetwork(t *testing.T) {
	for _, c := range []struct {
		web, network string
		container    int
		host         []int
		env          map[string]string
	}{
		{"", "", 3000, nil, map[string]string{"LISTEN": "3000"}},
		{"env: {A: b}", "", 3000, nil, map[string]string{"LISTEN": "3000", "A": "b"}},
		{"env: {LISTEN: '8080'}, run: {port: 8080}", "", 8080, nil, map[string]string{"LISTEN": "8080"}},
		{"run: {port: {host: [3010, 3011]}}", "host", 0, []int{3010, 3011}, nil},
		{"run: {network: host, port: {host: [3010, 3011]}}", "host", 0, []int{3010, 3011}, nil},
	} {
		cfg := config(t, nodeA, hostNetworkDoc(c.web))
		env, err := cfg.Projects[0].Instantiate("previews", 7)
		if err != nil {
			t.Errorf("%q: %v", c.web, err)
			continue
		}
		web := env.Services["web"].Spec.(*Container)
		if web.Run.Network != c.network || web.Run.Port.Container != c.container || !slices.Equal(web.Run.Port.Host, c.host) || !maps.Equal(web.Env, c.env) {
			t.Errorf("%q: network %q, port %+v, env %v", c.web, web.Run.Network, web.Run.Port, web.Env)
		}
		if worker := env.Services["worker"].Spec.(*Container); worker.Run.Network != "" {
			t.Errorf("a service without a port leaves it too: %q", worker.Run.Network)
		}
		prod, _ := cfg.Projects[0].Effective(EnvProduction)
		if run := prod.Services["web"].Spec.(*Container).Run; run.Network != "host" || len(run.Port.Host) != 2 {
			t.Errorf("production changed: %+v", run)
		}
	}
}

func TestAPreviewCannotListenOnAPortOfProduction(t *testing.T) {
	for _, web := range []string{"run: {network: host}", "run: {port: {host: [3001, 3002]}}"} {
		_, is := ParseProjects([]byte(hostNetworkDoc(web)), "p.yaml")
		if is.Errors() == 0 || !strings.Contains(is.Error(), "which production uses") {
			t.Errorf("%q: %v", web, is)
		}
	}
}

// databaseDoc is a project whose service migrates a managed database, with what the template says of the previews.
func databaseDoc(template string) string {
	return `schema: 2
project: p
secrets: [KEY, DATABASE_URL]
environments:
  production: {}
  previews: {from: production, per: pull_request, routes: [{host: "{pr}-p.example.com", to: web}]` + template + `}
services:
  web:
    kind: container
    image: x
    run: {port: 80}
    secrets: [KEY]
    env: {MODE: production}
    uses: [{database: db, env: DATABASE_URL}, {database: legacy, env: LEGACY_URL}, {connection: variables/shared}]
    before_activate:
      - {name: backup, backup: db}
      - {name: migrate, rehearse: true, secrets: [KEY], run: {command: [migrate], env: {TARGET: production}}}
      - {name: tell, http: {url: "https://p.example.com/hook"}}
  db: {kind: database, engine: postgres, managed: true}
  legacy: {kind: database, engine: postgres, host: db.example.com, database: l, user: l}
`
}

// projectUses moves the use of the database from the service to the project.
func projectUses(doc string) string {
	doc = strings.Replace(doc, "{database: db, env: DATABASE_URL}, ", "", 1)
	return strings.Replace(doc, "\nenvironments:", "\nuses: [{database: db, env: DB}]\nenvironments:", 1)
}

func TestAPreviewCannotUseTheDatabaseOfAnotherServer(t *testing.T) {
	_, is := ParseProjects([]byte(databaseDoc(`, services: {web: {uses: [{database: legacy, env: LEGACY_URL}]}}`)), "p.yaml")
	if len(is) != 1 || is[0].Code != CodeReference || !strings.Contains(is[0].Message, "managed") {
		t.Errorf("%v", is)
	}
}

func TestAPreviewKeepsItsManagedDatabaseAndMigrations(t *testing.T) {
	uses := func(env *Env) string {
		var out []string
		for _, u := range env.Services["web"].Common().Uses {
			out = append(out, u.Database+u.Connection+"="+u.AddressVariables()["url"])
		}
		return strings.Join(out, " ")
	}
	for name, tc := range map[string]struct {
		doc         string
		uses, steps string
		databases   int
	}{
		"its own database":              {databaseDoc(""), "db=DATABASE_URL", "migrate", 1},
		"the template opts out":         {databaseDoc(", services: {web: {uses: []}}"), "", "", 0},
		"the template has another one":  {databaseDoc(`, services: {web: {env: {DATABASE_URL: "postgres://staging/p"}}}`), "", "", 0},
		"or as a secret":                {databaseDoc(`, secrets: [DATABASE_URL], services: {web: {secrets: [DATABASE_URL]}}`), "", "", 0},
		"another variable":              {databaseDoc(`, services: {web: {env: {PREVIEW: "1"}}}`), "db=DATABASE_URL", "migrate", 1},
		"the template asks for it":      {databaseDoc(`, services: {web: {uses: [{database: db, env: DB}]}}`), "db=DB", "", 1},
		"the project uses it":           {projectUses(databaseDoc("")), "db=DB", "migrate", 1},
		"the project, not its previews": {projectUses(databaseDoc(", uses: []")), "", "", 0},
	} {
		t.Run(name, func(t *testing.T) {
			cfg := config(t, nodeA, tc.doc)
			env, err := cfg.Projects[0].Instantiate("previews", 7)
			if err != nil {
				t.Fatal(err)
			}
			web := env.Services["web"].Spec.(*Container)
			if got := uses(env); got != tc.uses || len(env.Uses) != 0 {
				t.Errorf("uses %q and %v, want %q", got, env.Uses, tc.uses)
			}
			var steps []string
			for _, s := range web.BeforeActivate {
				steps = append(steps, s.Name)
				if len(s.Secrets) != 0 || s.Rehearse != nil || len(s.Run.Env) != 0 || strings.Join(s.Run.Command, " ") != "migrate" {
					t.Errorf("the step has something of production: %+v %+v", s, s.Run)
				}
			}
			if got := strings.Join(steps, " "); got != tc.steps {
				t.Errorf("steps %q, want %q", got, tc.steps)
			}
			if _, inherited := web.Env["MODE"]; inherited || len(web.Secrets) > 1 {
				t.Errorf("production's variables: %v %v", web.Env, web.Secrets)
			}
			if env.Services["db"] != nil {
				t.Error("the database is no service of the preview")
			}
			dbs := cfg.PreviewDatabases()
			if len(dbs) != tc.databases || len(dbs) == 1 && (dbs[0].Ref != Of("p", "db", "previews") || !dbs[0].Env.Generated) {
				t.Errorf("databases of the previews: %v", refs(dbs))
			}
			// Production is as it was.
			prod, _ := cfg.Projects[0].Effective(EnvProduction)
			if w := prod.Services["web"].Spec.(*Container); len(w.BeforeActivate) != 3 || len(w.BeforeActivate[1].Secrets) != 1 || w.BeforeActivate[1].Run.Env["TARGET"] != "production" {
				t.Errorf("production changed: %+v", w.BeforeActivate)
			}
		})
	}
}

func TestPreviewEnvName(t *testing.T) {
	if PreviewEnvName(12) != "pr-12" {
		t.Fatal(PreviewEnvName(12))
	}
	for name, want := range map[string]int{"pr-1": 1, "pr-12": 12, "pr-999999": 999999} {
		if n, ok := ParsePreviewEnv(name); !ok || n != want {
			t.Errorf("%s: %d %v", name, n, ok)
		}
	}
	for _, name := range []string{"pr-", "pr-0", "pr-01", "pr-1000000", "pr--1", "pr-1a", "staging", "x-pr-1", ""} {
		if n, ok := ParsePreviewEnv(name); ok {
			t.Errorf("%q parsed as %d", name, n)
		}
	}
}

func TestCheckRefusesTwoReferencesWithTheSameBase(t *testing.T) {
	proj := func(name, service string, extra string) string {
		return "schema: 2\nproject: " + name + "\n" + extra + "services:\n  " + service + ": {kind: container, image: x}\n"
	}
	cases := []struct {
		name     string
		docs     []string
		server   string
		conflict []string // the two references named, empty for none
	}{
		{"project and service", []string{proj("a-b", "c", ""), proj("a", "b-c", "")}, nodeA, []string{"a-b/c@production", "a/b-c@production"}},
		{"within a project", []string{"schema: 2\nproject: a\nenvironments: {staging: {}, production: {}}\nservices:\n  b: {kind: container, image: x}\n  b-staging: {kind: container, image: x}\n"}, nodeA,
			[]string{"a/b-staging@production", "a/b@staging"}},
		{"on different servers", []string{proj("a-b", "c", "environments: {production: {server: node-b}}\n"), proj("a", "b-c", "")}, nodeA, nil},
		{"distinct", []string{proj("a", "b", ""), proj("z", "b", "")}, nodeA, nil},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			cfg := config(t, c.server, c.docs...)
			var got Issues
			for _, is := range cfg.Check() {
				if is.Code == CodeConflict {
					got = append(got, is)
				}
			}
			if len(c.conflict) == 0 {
				if len(got) > 0 {
					t.Fatalf("unexpected conflict: %v", got)
				}
				return
			}
			if len(got) != 1 || got[0].Severity != SeverityError {
				t.Fatalf("want one conflict, got %v", got)
			}
			for _, ref := range c.conflict {
				if !strings.Contains(got[0].Message, ref) {
					t.Errorf("the message must name %s: %s", ref, got[0].Message)
				}
			}
		})
	}
}

func TestCheckGateFollowsServicePlacement(t *testing.T) {
	// A service placed on this server inside an environment that lives elsewhere is this server's to check.
	doc := `schema: 2
project: p
environments:
  production:
    server: node-b
    services:
      s: {server: node-a, run: {strategy: replace}, before_activate: [{name: x, host: [true]}]}
services:
  s: {kind: container, image: x}
`
	cfg := config(t, nodeA, doc)
	if is := cfg.Check(); !has(is, CodePrivilege, "host_steps") {
		t.Fatalf("the host step of a service placed here must be checked: %v", is)
	}
}
