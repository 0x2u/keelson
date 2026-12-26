package model

import (
	"strings"
	"testing"
	"time"

	"filippo.io/age"
)

func has(is Issues, code, fragment string) bool {
	for _, i := range is {
		if i.Code == code && strings.Contains(i.Message, fragment) {
			return true
		}
	}
	return false
}

const head = "schema: 2\nproject: t\n"

func TestProjectRefusals(t *testing.T) {
	cases := []struct {
		name, doc, code, want string
	}{
		{"no schema", "project: t\n", CodeSchema, "no `schema: 2`"},
		{"old schema", "schema: 1\nproject: t\n", CodeSchema, "not supported"},
		{"no name", "schema: 2\nservices: {}\n", CodeRequired, "project: <name>"},
		{"bad name", "schema: 2\nproject: Bad Name\n", CodeBadValue, "must be lowercase"},
		{"unknown key", head + "servces: {}\n", CodeUnknownKey, `unknown key "servces"`},
		{"unknown nested key", head + "services:\n  a: {kind: container, image: x, run: {helth: {path: /}}}\n", CodeUnknownKey, `"helth"`},
		{"no kind", head + "services:\n  a: {image: x}\n", CodeRequired, "needs a kind"},
		{"unknown kind", head + "services:\n  a: {kind: lambda}\n", CodeUnknown, `unknown kind "lambda"`},
		{"reserved kind", head + "services:\n  a: {kind: process}\n", CodeReserved, "planned but not implemented"},
		{"reserved key", head + "services:\n  a: {kind: container, image: x, extends: web}\n", CodeReserved, `"service.extends"`},
		{"replicas zero", head + "services:\n  a: {kind: container, image: x, replicas: 0}\n", CodeBadValue, "between 1 and 20"},
		{"replicas too many", head + "services:\n  a: {kind: container, image: x, replicas: 21}\n", CodeBadValue, "between 1 and 20"},
		{"replicas on fixed ports", head + "services:\n  a: {kind: container, image: x, replicas: 2, run: {publish: [\"80:80\"]}}\n", CodeConflict, "several containers cannot share"},
		{"replicas on the host network", head + "services:\n  a: {kind: container, image: x, replicas: 2, run: {network: host, port: {host: [3000, 3001]}}}\n", CodeConflict, "same port of the host"},
		{"replicas stop first", head + "services:\n  a: {kind: container, image: x, replicas: 2, run: {order: stop_first}}\n", CodeConflict, "two containers of the service at once"},
		{"replicas of the dashboard", head + "services:\n  a: {kind: container, image: x, self: true, replicas: 2}\n", CodeConflict, "one container"},
		{"replicas of a site", head + "services:\n  a: {kind: static, from: [\"a/**\"], replicas: 2}\n", CodeUnknownKey, "replicas"},
		{"balance unknown", head + "services:\n  a: {kind: container, image: x, replicas: 2, run: {balance: random}}\n", CodeBadValue, "least_conn, round_robin or sticky"},
		{"container without image", head + "services:\n  a: {kind: container}\n", CodeRequired, "`image` or a `build`"},
		{"image digest", head + "services:\n  a: {kind: container, image: \"x@sha256:abc\"}\n", CodeBadValue, "repository"},
		{"switch without port", head + "services:\n  a: {kind: container, image: x, run: {strategy: switch}}\n", CodeRequired, "run.port"},
		{"routed without port", head + "services:\n  a: {kind: container, image: x}\nroutes: [{host: a.example.com, to: a}]\n", CodeRequired, "give its port"},
		{"publish with switch", head + "services:\n  a: {kind: container, image: x, run: {strategy: switch, port: 80, publish: [\"80:80\"]}}\n", CodeConflict, "fixed host ports"},
		{"start_first with publish", head + "services:\n  a: {kind: container, image: x, run: {strategy: replace, order: start_first, publish: [\"80:80\"]}}\n", CodeConflict, "fixed host ports"},
		{"canary on replace", head + "services:\n  a: {kind: container, image: x, run: {strategy: replace, canary: {steps: [10]}}}\n", CodeConflict, "need strategy switch"},
		{"health two probes", head + "services:\n  a: {kind: container, image: x, run: {health: {path: /, tcp: {port: 1}}}}\n", CodeConflict, "exactly one probe"},
		{"health empty", head + "services:\n  a: {kind: container, image: x, run: {health: {timeout: 5s}}}\n", CodeRequired, "needs a probe"},
		{"heartbeat reserved", head + "services:\n  a: {kind: container, image: x, run: {health: {heartbeat: {every: 1m}}}}\n", CodeReserved, "heartbeat"},
		{"undeclared volume", head + "services:\n  a: {kind: container, image: x, run: {volumes: [\"data:/d\"]}}\n", CodeReference, `volume "data" is not declared`},
		{"undeclared secret", head + "services:\n  a: {kind: container, image: x, secrets: [TOKEN]}\n", CodeReference, "not declared"},
		{"bad secret name", head + "secrets: [lower]\n", CodeBadValue, "upper case"},
		{"duplicate secret", head + "secrets: [A, A]\n", CodeDuplicate, "declared twice"},
		{"env conflict", head + "secrets: [X]\nservices:\n  a: {kind: container, image: x, secrets: [X], env: {X: \"1\"}}\n", CodeConflict, "comes from"},
		{"connection env conflict", head + "services:\n  a:\n    kind: container\n    image: x\n    uses:\n      - {connection: telegram/a}\n      - {connection: telegram/b}\n", CodeConflict, "TELEGRAM_BOT_TOKEN"},
		{"use with both", head + "services:\n  a: {kind: container, image: x, uses: [{connection: telegram/a, database: db}]}\n", CodeConflict, "names one thing"},
		{"use unknown type", head + "services:\n  a: {kind: container, image: x, uses: [{connection: nope/a}]}\n", CodeUnknown, "unknown connection type"},
		{"use bad connection name", head + "services:\n  a: {kind: container, image: x, uses: [{connection: telegram}]}\n", CodeBadValue, "<type>/<name>"},
		{"use dashboard connection", head + "services:\n  a: {kind: container, image: x, uses: [{connection: github/a}]}\n", CodeBadValue, "cannot be used by a service"},
		{"use missing database", head + "services:\n  a: {kind: container, image: x, uses: [{database: db, env: DATABASE_URL}]}\n", CodeReference, "not a service"},
		{"use database without env", head + "services:\n  db: {kind: database, engine: postgres, managed: true}\n  a: {kind: container, image: x, uses: [{database: db}]}\n", CodeRequired, "DATABASE_URL"},
		{"route target missing", head + "routes: [{host: a.example.com, to: nope}]\n", CodeReference, "not a service"},
		{"route to job", head + "services:\n  j: {kind: job, http: {url: \"https://a.example.com\"}}\nroutes: [{host: a.example.com, to: j}]\n", CodeReference, "a job service"},
		{"route list with container", head + "services:\n  a: {kind: container, image: x, run: {port: 1}}\n  s: {kind: static, from: [\"a/**\"]}\nroutes: [{host: a.example.com, to: [s, a]}]\n", CodeConflict, "static and files services only"},
		{"route two forms", head + "routes: [{host: a.example.com, upstream: \"http://x:1\", redirect: {to: \"https://b\"}}]\n", CodeConflict, "one of"},
		{"route no form", head + "routes: [{host: a.example.com}]\n", CodeRequired, "one of"},
		{"route bad host", head + "routes: [{host: Not_A_Host, upstream: \"http://x:1\"}]\n", CodeBadValue, "not a host name"},
		{"route duplicate host", head + "routes:\n  - {host: a.example.com, upstream: \"http://x:1\"}\n  - {host: a.example.com, upstream: \"http://y:1\"}\n", CodeDuplicate, "already routed"},
		{"route bad redirect code", head + "routes: [{host: a.example.com, redirect: {to: \"https://b\", code: 200}}]\n", CodeBadValue, "301, 302"},
		{"route bad cidr", head + "routes: [{host: a.example.com, upstream: \"http://x:1\", access: {allow: [nope]}}]\n", CodeBadValue, "CIDR"},
		{"route dns reserved", head + "routes: [{host: a.example.com, upstream: \"http://x:1\", dns: {proxied: true}}]\n", CodeReserved, "route.dns"},
		{"route tcp reserved", head + "routes: [{tcp: {listen: 1}, to: a}]\n", CodeReserved, "route.tcp"},
		{"static without from", head + "services:\n  s: {kind: static}\n", CodeRequired, "`from`"},
		{"files without publish", head + "services:\n  f: {kind: files}\n", CodeRequired, "`publish`"},
		{"publish target reserved", head + "services:\n  f: {kind: files, publish: [{target: s3}]}\n", CodeReserved, `"s3"`},
		{"publish target unknown", head + "services:\n  f: {kind: files, publish: [{target: carrier_pigeon}]}\n", CodeUnknown, "unknown publish target"},
		{"local publish without from", head + "services:\n  f: {kind: files, publish: [{target: local}]}\n", CodeRequired, "`from`"},
		{"job no action", head + "services:\n  j: {kind: job, schedule: \"@daily\"}\n", CodeRequired, "one action"},
		{"job two actions", head + "services:\n  j: {kind: job, http: {url: \"https://a.example.com\"}, host: [ls]}\n", CodeConflict, "one action"},
		{"job bad schedule", head + "services:\n  j: {kind: job, schedule: \"nope\", host: [ls]}\n", CodeBadValue, "schedule"},
		{"job triggers", head + "services:\n  j: {kind: job, host: [ls], on: {push: {branches: [main]}}}\n", CodeBadValue, "only one with a `build` has triggers"},
		{"built job with an image", head + "services:\n  j: {kind: job, build: {preset: node}, run: {image: x, command: [ls]}}\n", CodeConflict, "runs in the image it builds"},
		{"built job that calls a page", head + "services:\n  j: {kind: job, build: {preset: node}, http: {url: \"https://a.example.com\"}}\n", CodeConflict, "one action"},
		{"built job of a website", head + "services:\n  j: {kind: job, build: {preset: nextjs}}\n", CodeConflict, "makes a website"},
		{"built job elsewhere", head + "services:\n  j: {kind: job, build: {preset: go, on: builder}}\n", CodeConflict, "on the server that runs it"},
		{"built job in a directory", head + "services:\n  j: {kind: job, build: {preset: go}, run: {dir: a}}\n", CodeConflict, "where its image says"},
		{"job backup of a container", head + "services:\n  a: {kind: container, image: x}\n  j: {kind: job, backup: a}\n", CodeReference, "a container service"},
		{"job bearer both", head + "services:\n  j: {kind: job, http: {url: \"https://a.example.com\", bearer: {secret: S, from: a}}}\n", CodeConflict, "not both"},
		{"step two actions", head + "services:\n  a:\n    kind: container\n    image: x\n    before_activate:\n      - {name: s, host: [ls], backup: db}\n", CodeConflict, "one action"},
		{"step unnamed", head + "services:\n  a:\n    kind: container\n    image: x\n    before_activate: [{host: [ls]}]\n", CodeRequired, "needs a name"},
		{"step reserved needs", head + "services:\n  a:\n    kind: container\n    image: x\n    before_activate: [{name: s, host: [ls], needs: [x]}]\n", CodeReserved, "step.needs"},
		{"step run needs image", head + "services:\n  s:\n    kind: static\n    from: [\"a\"]\n    before_build: [{name: b, run: {command: [ls]}}]\n", CodeRequired, "`image`"},
		{"step retry too many", head + "services:\n  a:\n    kind: container\n    image: x\n    before_activate: [{name: s, run: {command: [ls]}, retry: {attempts: 99}}]\n", CodeBadValue, "between 1 and"},
		{"database no engine", head + "services:\n  d: {kind: database}\n", CodeRequired, "an engine"},
		{"database engine reserved", head + "services:\n  d: {kind: database, engine: redis}\n", CodeReserved, "redis"},
		{"database managed and host", head + "services:\n  d: {kind: database, engine: postgres, managed: true, host: h}\n", CodeConflict, "not both"},
		{"database external incomplete", head + "services:\n  d: {kind: database, engine: postgres, host: h}\n", CodeRequired, "`database` and `user`"},
		{"sqlite needs volume", head + "services:\n  d: {kind: database, engine: sqlite}\n", CodeRequired, "volume"},
		{"sqlite relative path without volume", head + "services:\n  d: {kind: database, engine: sqlite, path: data/app.db}\n", CodeBadValue, "is relative"},
		{"sqlite absolute path in a volume", head + "resources: {volumes: {data: {}}}\nservices:\n  d: {kind: database, engine: sqlite, volume: data, path: /app.db}\n", CodeBadValue, "inside the volume, relative"},
		{"sqlite undeclared volume", head + "services:\n  d: {kind: database, engine: sqlite, volume: data, path: app.db}\n", CodeReference, `volume "data" is not declared`},
		{"sqlite path climbs out", head + "resources: {volumes: {data: {}}}\nservices:\n  d: {kind: database, engine: sqlite, volume: data, path: ../etc/app.db}\n", CodeBadValue, "'..'"},
		{"sqlite absolute path climbs out", head + "services:\n  d: {kind: database, engine: sqlite, path: /srv/../etc/app.db}\n", CodeBadValue, "'..'"},
		{"sqlite path is a directory", head + "services:\n  d: {kind: database, engine: sqlite, path: /srv/data/}\n", CodeBadValue, "names a directory"},
		{"sqlite file at the root", head + "services:\n  d: {kind: database, engine: sqlite, path: /app.db}\n", CodeBadValue, "root of the server"},
		{"sqlite path with a colon", head + "services:\n  d: {kind: database, engine: sqlite, path: \"/srv/a:b/app.db\"}\n", CodeBadValue, "':'"},
		{"sqlite with a host", head + "services:\n  d: {kind: database, engine: sqlite, path: /srv/app.db, host: h}\n", CodeConflict, "is a file"},
		{"volume database without a volume", head + "services:\n  d: {kind: database, engine: volume}\n", CodeRequired, "volume"},
		{"volume database of an undeclared volume", head + "services:\n  d: {kind: database, engine: volume, volume: data}\n", CodeReference, `volume "data" is not declared`},
		{"volume database with a path", head + "resources: {volumes: {data: {}}}\nservices:\n  d: {kind: database, engine: volume, volume: data, path: app.db}\n", CodeConflict, "files of the volume"},
		{"backup destination both", head + "services:\n  d: {kind: database, engine: postgres, managed: true, backups: {schedule: \"@daily\", destinations: [{local: /a, connection: s3/x}]}}\n", CodeConflict, "not both"},
		{"backup to telegram", head + "services:\n  d: {kind: database, engine: postgres, managed: true, backups: {schedule: \"@daily\", destinations: [{connection: telegram/x}]}}\n", CodeBadValue, "cannot receive backups"},
		{"trigger schedule reserved", head + "services:\n  a: {kind: container, image: x, on: {schedule: \"0 3 * * 1\"}}\n", CodeReserved, "schedule"},
		{"watch on a container", head + "source: {dir: /srv/t}\nservices:\n  a: {kind: container, image: x, on: {watch: true}}\n", CodeBadValue, "static or files"},
		{"watch without source dir", head + "source: {repo: a/b}\nservices:\n  s: {kind: static, from: [\"**\"], on: {watch: true}}\n", CodeRequired, "set source.dir"},
		{"watch with build steps", head + "source: {dir: /srv/t}\nservices:\n  s: {kind: static, from: [\"**\"], on: {watch: true}, before_build: [{name: b, host: [make]}]}\n", CodeConflict, "as they are"},
		{"watch with files steps", head + "source: {dir: /srv/t}\nservices:\n  f: {kind: files, steps: [{name: m, host: [make]}], publish: [{target: local, from: [\"*\"]}], on: {watch: true}}\n", CodeConflict, "as they are"},
		{"pipeline cache reserved", head + "services:\n  a: {kind: container, image: x, cache: [{key: k}]}\n", CodeReserved, "pipeline.cache"},
		{"approvals without a gate", head + "services:\n  a: {kind: container, image: x, approvals: 2}\n", CodeConflict, "gate: manual"},
		{"self approval without a gate", head + "environments:\n  production: {self_approval: false}\nservices:\n  a: {kind: container, image: x}\n", CodeConflict, "gate: manual"},
		{"no approvals", head + "services:\n  a: {kind: container, image: x, gate: manual, approvals: 0}\n", CodeBadValue, "between 1 and 10"},
		{"gate value", head + "services:\n  a: {kind: container, image: x, gate: sometimes}\n", CodeBadValue, "manual"},
		{"source reserved provider", head + "source: {provider: gitlab, repo: a/b}\n", CodeReserved, "gitlab"},
		{"source nothing", head + "source: {branch: main}\n", CodeRequired, "repo or a dir"},
		{"build preset and dockerfile", head + "services:\n  a: {kind: container, build: {preset: node, dockerfile: D}}\n", CodeConflict, "not both"},
		{"python version", head + "services:\n  a: {kind: container, build: {preset: python, python: \"3\"}}\n", CodeBadValue, "3.13"},
		{"php version", head + "services:\n  a: {kind: container, build: {preset: php, php: \"7.4\"}}\n", CodeBadValue, "8.4"},
		{"python version without preset", head + "services:\n  a: {kind: container, build: {python: \"3.13\"}}\n", CodeConflict, "tunes a preset"},
		{"build tuning without preset", head + "services:\n  a: {kind: container, build: {start: node x}}\n", CodeConflict, "tunes a preset"},
		{"build context escape", head + "services:\n  a: {kind: container, build: {context: ../x}}\n", CodeBadValue, "inside the repository"},
		{"duration as number", head + "services:\n  a: {kind: container, image: x, run: {soak: 30}}\n", CodeBadValue, "duration"},
		{"duplicate project in file", head + "---\n" + head, CodeDuplicate, "defined twice"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			ps, is := ParseProjects([]byte(c.doc), "t.yaml")
			if ps != nil {
				t.Fatalf("accepted:\n%s", c.doc)
			}
			if !has(is, c.code, c.want) {
				t.Fatalf("want %s containing %q, got %v", c.code, c.want, is)
			}
			for _, i := range is {
				if i.Path == "" || i.File != "t.yaml" {
					t.Errorf("issue without a path or file: %+v", i)
				}
			}
		})
	}
}

func TestEnvironmentRefusals(t *testing.T) {
	svc := "services:\n  web: {kind: container, image: x, run: {port: 80}}\nroutes: [{host: a.example.com, to: web}]\n"
	cases := []struct{ name, doc, code, want string }{
		{"patch of a missing service", head + svc + "environments:\n  staging: {services: {nope: {env: {A: b}}}}\n", CodeReference, "does not exist"},
		{"patch changes kind", head + svc + "environments:\n  staging: {services: {web: {kind: job}}}\n", CodeConflict, "cannot change the kind"},
		{"patch with unknown key", head + svc + "environments:\n  staging: {services: {web: {runn: {}}}}\n", CodeUnknownKey, `"runn"`},
		{"patch not a mapping", head + svc + "environments:\n  staging: {services: {web: 3}}\n", CodeBadValue, "mapping"},
		{"from missing", head + svc + "environments:\n  staging: {from: nope}\n", CodeReference, "does not exist"},
		{"from loop", head + svc + "environments:\n  a: {from: b}\n  b: {from: a}\n", CodeConflict, "loop"},
		{"ttl without per", head + svc + "environments:\n  staging: {ttl: 2h}\n", CodeConflict, "generated environment"},
		{"per without from", head + svc + "environments:\n  previews: {per: pull_request}\n", CodeRequired, "from"},
		{"preview route without pr", head + svc + "environments:\n  production: {}\n  previews: {from: production, per: pull_request, routes: [{host: fixed.example.com, to: web}]}\n", CodeBadValue, "{pr}"},
		{"per unknown", head + svc + "environments:\n  production: {}\n  x: {from: production, per: branch}\n", CodeBadValue, "pull_request"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			ps, is := ParseProjects([]byte(c.doc), "t.yaml")
			if ps != nil {
				t.Fatalf("accepted:\n%s", c.doc)
			}
			if !has(is, c.code, c.want) {
				t.Fatalf("want %s containing %q, got %v", c.code, c.want, is)
			}
		})
	}
}

func TestSameServerRule(t *testing.T) {
	doc := head + `
environments:
  production: {server: node-a, services: {web: {server: node-b}}}
services:
  api: {kind: container, image: x, run: {port: 1}}
  web: {kind: container, image: x, run: {port: 1}}
routes:
  - {host: a.example.com, to: api, paths: [{path: /x, to: web}]}
`
	ps, is := ParseProjects([]byte(doc), "t.yaml")
	if ps != nil || !has(is, CodeConflict, "different servers") {
		t.Fatalf("want a different-servers conflict, got %v", is)
	}
}

func TestEnvironmentResolution(t *testing.T) {
	doc := head + `
source: {repo: a/b}
environments:
  production: {server: node-a}
  staging:
    server: node-b
    routes: [{host: staging.example.com, to: web}]
    services:
      web: {env: {MODE: staging}, run: {soak: 5s}}
  previews:
    from: staging
    per: pull_request
    ttl: 12h
    routes: [{host: "pr-{pr}.example.com", to: web}]
services:
  web:
    kind: container
    image: x
    env: {MODE: production, KEEP: "1"}
    run: {port: 80, soak: 30s, drain: 2s}
  job1: {kind: job, host: [ls]}
  db: {kind: database, engine: postgres, managed: true}
routes: [{host: a.example.com, to: web}]
`
	ps, is := ParseProjects([]byte(doc), "t.yaml")
	if ps == nil {
		t.Fatal(is)
	}
	p := ps[0]
	prod, _ := p.Effective("production")
	stg, _ := p.Effective("staging")
	prev, _ := p.Effective("previews")
	if prod == nil || stg == nil || prev == nil {
		t.Fatal("environments did not resolve")
	}
	web := func(e *Env) *Container { return e.Services["web"].Spec.(*Container) }
	if web(prod).Env["MODE"] != "production" || web(stg).Env["MODE"] != "staging" {
		t.Errorf("env patch: prod=%v staging=%v", web(prod).Env, web(stg).Env)
	}
	if web(stg).Env["KEEP"] != "1" {
		t.Errorf("a patch must merge, not replace: %v", web(stg).Env)
	}
	if web(stg).Run.Soak.Std().Seconds() != 5 || web(stg).Run.Drain.Std().Seconds() != 2 {
		t.Errorf("run patch: soak=%v drain=%v", web(stg).Run.Soak, web(stg).Run.Drain)
	}
	if web(prod).Run.Soak.Std().Seconds() != 30 {
		t.Errorf("the patch of staging leaked into production")
	}
	if stg.Server != "node-b" || prod.Server != "node-a" {
		t.Errorf("servers: %q %q", prod.Server, stg.Server)
	}
	if len(stg.Routes) != 1 || stg.Routes[0].Host != "staging.example.com" || prod.Routes[0].Host != "a.example.com" {
		t.Errorf("routes of an environment replace the project's: %v / %v", stg.Routes, prod.Routes)
	}
	if !prev.Generated || prev.Server != "node-b" {
		t.Errorf("preview: generated=%v server=%q", prev.Generated, prev.Server)
	}
	if _, ok := prev.Services["job1"]; ok {
		t.Errorf("a preview holds no job")
	}
	if _, ok := prev.Services["db"]; ok {
		t.Errorf("a preview holds no database")
	}
	if _, ok := prod.Services["job1"]; !ok {
		t.Errorf("production keeps its job")
	}
	if prev.TTL == nil || prev.TTL.Std().Hours() != 12 {
		t.Errorf("preview ttl: %v", prev.TTL)
	}
	if _, is := p.Effective("nope"); is.Errors() == 0 {
		t.Errorf("an unknown environment must be an error")
	}
}

func TestImplicitProduction(t *testing.T) {
	ps, is := ParseProjects([]byte(head+"services:\n  a: {kind: container, image: x}\n"), "t.yaml")
	if ps == nil {
		t.Fatal(is)
	}
	env, _ := ps[0].Effective(EnvProduction)
	if env == nil || len(env.Services) != 1 || env.Server != "" {
		t.Fatalf("implicit production: %+v", env)
	}
	if got := ps[0].EnvNames(); len(got) != 1 || got[0] != EnvProduction {
		t.Fatalf("EnvNames: %v", got)
	}
}

func TestServerRefusals(t *testing.T) {
	cases := []struct{ name, doc, code, want string }{
		{"no schema", "server: a\n", CodeSchema, "no `schema: 2`"},
		{"unknown platform key", "schema: 2\nplatform: {proxi: {}}\n", CodeUnknownKey, `"proxi"`},
		{"nginx", "schema: 2\nplatform: {proxy: {type: nginx}}\n", CodeBadValue, "only caddy"},
		{"unknown privilege", "schema: 2\nplatform: {allow: [root]}\n", CodeUnknown, "unknown privilege"},
		{"runtime reserved", "schema: 2\nplatform: {runtime: kubernetes}\n", CodeReserved, "kubernetes"},
		{"events reserved", "schema: 2\nplatform: {events: [{sink: nats}]}\n", CodeReserved, "platform.events"},
		{"targets reserved", "schema: 2\ntargets: []\n", CodeReserved, "server.targets"},
		{"secret in file", "schema: 2\nconnections:\n  telegram/a: {type: telegram, chat_id: \"1\", token: abc}\n", CodeBadValue, "never written in a file"},
		{"unknown field", "schema: 2\nconnections:\n  telegram/a: {type: telegram, chat_id: \"1\", chat: x}\n", CodeUnknownKey, `unknown field "chat"`},
		{"missing field", "schema: 2\nconnections:\n  telegram/a: {type: telegram}\n", CodeRequired, "`chat_id`"},
		{"type mismatch", "schema: 2\nconnections:\n  telegram/a: {type: webhook, url: \"https://a.example.com\"}\n", CodeConflict, "named telegram/a"},
		{"unknown type", "schema: 2\nconnections:\n  nope/a: {type: nope}\n", CodeUnknown, "unknown connection type"},
		{"dashboard type", "schema: 2\nconnections:\n  github/a: {type: github, account: me}\n", CodeBadValue, "never sent to a server"},
		{"bad url", "schema: 2\nconnections:\n  webhook/a: {type: webhook, url: nope}\n", CodeBadValue, "http(s) URL"},
		{"bad name", "schema: 2\nconnections:\n  telegram: {type: telegram, chat_id: \"1\"}\n", CodeBadValue, "<type>/<name>"},
		{"variables with fields", "schema: 2\nconnections:\n  variables/a: {type: variables, foo: bar}\n", CodeUnknownKey, "keys"},
		{"registry not defined", "schema: 2\nregistries: [registry/ghcr]\n", CodeReference, "not defined"},
		{"channel not defined", "schema: 2\nnotifications: {channels: [telegram/ops]}\n", CodeReference, "not defined"},
		{"channel wrong type", "schema: 2\nconnections:\n  s3/b: {type: s3, bucket: b, access_key_id: k}\nnotifications: {channels: [s3/b]}\n", CodeBadValue, "cannot be a notification channel"},
		{"unknown event", "schema: 2\nnotifications: {events: [deployment.exploded]}\n", CodeUnknown, "unknown event"},
		{"app event", "schema: 2\nnotifications: {events: [app.down]}\n", CodeUnknown, "unknown event"},
		{"dashboard address", "schema: 2\nnotifications: {dashboard_url: \"https://me:secret@keelson.example.com\"}\n", CodeBadValue, "not the address of a dashboard"},
		{"threshold", "schema: 2\nnotifications: {thresholds: {disk_percent: 150}}\n", CodeBadValue, "between 1 and 100"},
		{"duplicate certificate", "schema: 2\nplatform:\n  proxy:\n    certificates:\n      - {name: a, cert_file: /a, key_file: /b}\n      - {name: a, cert_file: /a, key_file: /b}\n", CodeDuplicate, "twice"},
		{"backup key of the server", "schema: 2\nplatform: {backups: {recipients: [ssh-ed25519]}}\n", CodeBadValue, "not an age public key"},
		{"a cut post-quantum key", "schema: 2\nplatform: {backups: {recipients: [age1pq1qqqq]}}\n", CodeBadValue, "not an age public key"},
		{"backup destination of the server", "schema: 2\nplatform: {backups: {destinations: [{connection: telegram/x}]}}\n", CodeBadValue, "cannot receive backups"},
		{"backups of the server without a key", "schema: 2\nplatform: {backups: {server: {schedule: \"@daily\"}}}\n", CodeRequired, "only kept encrypted"},
		{"backups of the server without a schedule", "schema: 2\nplatform: {backups: {server: {keep: 3}}}\n", CodeRequired, "need a `schedule`"},
		{"backups of the server to nowhere", "schema: 2\nplatform: {backups: {destinations: [{connection: s3/x}], server: {schedule: \"@daily\"}}}\n", CodeReference, "not defined in this file"},
		{"retention too small", "schema: 2\nplatform: {retention: {logs: 1m}}\n", CodeBadValue, "at least 1h"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			s, is := ParseServer([]byte(c.doc), "server.yaml")
			if s != nil {
				t.Fatalf("accepted:\n%s", c.doc)
			}
			if !has(is, c.code, c.want) {
				t.Fatalf("want %s containing %q, got %v", c.code, c.want, is)
			}
		})
	}
}

func TestCheckAcrossDocuments(t *testing.T) {
	server := func(extra string) *Server {
		s, is := ParseServer([]byte("schema: 2\nserver: node-a\n"+extra), "server.yaml")
		if s == nil {
			t.Fatal(is)
		}
		return s
	}
	project := func(doc string) *Project {
		ps, is := ParseProjects([]byte(doc), "t.yaml")
		if ps == nil {
			t.Fatal(is)
		}
		return ps[0]
	}
	hostStep := project(head + "services:\n  a:\n    kind: container\n    image: x\n    before_activate: [{name: s, host: [ls]}]\n")
	if is := (&Config{Server: server(""), Projects: []*Project{hostStep}}).Check(); !has(is, CodePrivilege, "host_steps") {
		t.Errorf("a host step needs the grant: %v", is)
	}
	if is := (&Config{Server: server("platform: {allow: [host_steps]}\n"), Projects: []*Project{hostStep}}).Check(); len(is) != 0 {
		t.Errorf("granted host step: %v", is)
	}

	priv := project(head + "services:\n  a: {kind: container, image: x, docker: {privileged: true, pid: host}}\n")
	is := (&Config{Server: server(""), Projects: []*Project{priv}}).Check()
	if !has(is, CodePrivilege, "docker_privileged") || !has(is, CodePrivilege, "docker_host_namespaces") {
		t.Errorf("privileged container: %v", is)
	}

	uses := project(head + "services:\n  a: {kind: container, image: x, uses: [{connection: telegram/bot}]}\n")
	is = (&Config{Server: server(""), Projects: []*Project{uses}}).Check()
	if !has(is, CodeBlocked, "telegram/bot") || is.Errors() != 0 {
		t.Errorf("a missing connection blocks the service, not the file: %v", is)
	}
	is = (&Config{Server: server("connections:\n  telegram/bot: {type: telegram, chat_id: \"1\"}\n"), Projects: []*Project{uses}}).Check()
	if len(is) != 0 {
		t.Errorf("defined connection: %v", is)
	}

	cert := project(head + "routes: [{host: a.example.com, upstream: \"http://x:1\", tls: {certificate: origin}}]\n")
	if is := (&Config{Server: server(""), Projects: []*Project{cert}}).Check(); !has(is, CodeReference, "origin") {
		t.Errorf("unknown certificate: %v", is)
	}

	other := project("schema: 2\nproject: u\nroutes: [{host: a.example.com, upstream: \"http://y:1\"}]\n")
	if is := (&Config{Server: server(""), Projects: []*Project{cert, other}}).Check(); !has(is, CodeDuplicate, "already routed") {
		t.Errorf("two projects on one host: %v", is)
	}

	elsewhere := project(head + "environments:\n  production: {server: node-b}\nservices:\n  a:\n    kind: container\n    image: x\n    before_activate: [{name: s, host: [ls]}]\n")
	if is := (&Config{Server: server(""), Projects: []*Project{elsewhere}}).Check(); len(is) != 0 {
		t.Errorf("an environment on another server is that server's business: %v", is)
	}
}

// A backup of the server that stays on it is accepted with a warning: the file is in force, the warning is told.
func TestServerBackupsThatStayOnTheMachine(t *testing.T) {
	const doc = "schema: 2\nplatform: {backups: {recipients: [age1ql3z7hjy54pw3hyww5ayyfg7zqgvc7w3j2elw8zmrj2kg5sfn9aqmcac8p], server: {schedule: \"@daily\"}}}\n"
	s, is := ParseServer([]byte(doc), "server.yaml")
	if s == nil || is.Errors() != 0 || !has(is, CodeRequired, "stay on this machine") {
		t.Fatalf("want the file and one warning, got %v %v", s, is)
	}
	if b := s.BackupPlan().Server; b.KeepCount() != DefaultBackupKeep || b.Location() != time.UTC {
		t.Errorf("defaults: %d %v", b.KeepCount(), b.Location())
	}
}

func TestADatabaseBacksUpWithTheKeyOfItsServer(t *testing.T) {
	const own, shared = "age1ql3z7hjy54pw3hyww5ayyfg7zqgvc7w3j2elw8zmrj2kg5sfn9aqmcac8p", "age1lggyhqrw2nlhcxprm67z43rta597azn8gknawjehu9d9dl0jq3yqqvfafg"
	ps, is := ParseProjects([]byte(head+"services:\n"+
		"  bare: {kind: database, engine: postgres, managed: true, backups: {schedule: \"@daily\"}}\n"+
		"  own: {kind: database, engine: postgres, managed: true, backups: {schedule: \"@daily\", recipients: ["+own+"], destinations: [{local: /srv/b}]}}\n"+
		"  none: {kind: database, engine: postgres, managed: true}\n"), "t.yaml")
	if ps == nil {
		t.Fatal(is)
	}
	config := func(platform string) *Config {
		s, is := ParseServer([]byte("schema: 2\nserver: node-a\n"+platform+"connections:\n  s3/b: {type: s3, bucket: b, access_key_id: k}\n"), "server.yaml")
		if s == nil {
			t.Fatal(is)
		}
		return &Config{Server: s, Projects: ps}
	}
	keyless := config("")
	if is := keyless.Check(); !has(is, CodeRequired, "every one fails") || !has(is, CodeRequired, "default directory") {
		t.Errorf("a backup with no key at all: %v", is)
	}
	with := config("platform: {backups: {recipients: [" + shared + "], destinations: [{connection: s3/b}]}}\n")
	if is := with.Check(); len(is) != 0 {
		t.Errorf("the server's key and destination serve: %v", is)
	}
	backups := map[string]*Backups{}
	for _, in := range with.Instances() {
		backups[in.Ref.Service] = in.Service.Spec.(*Database).Backups
	}
	if b := backups["bare"]; len(b.Recipients) != 1 || b.Recipients[0] != shared || len(b.Destinations) != 1 || b.Destinations[0].Connection != "s3/b" {
		t.Errorf("bare: %+v", b)
	}
	if b := backups["own"]; b.Recipients[0] != own || b.Destinations[0].Local != "/srv/b" {
		t.Errorf("own: %+v", b)
	}
	if backups["none"] != nil {
		t.Errorf("a database without backups got some: %+v", backups["none"])
	}
	// The file is not changed by it: without the server's section the key is gone again.
	if b := keyless.Instances()[0].Service.Spec.(*Database).Backups; len(b.Recipients) != 0 {
		t.Errorf("the defaults leaked into the project: %+v", b)
	}
}

func TestKnownKeys(t *testing.T) {
	if keys := KnownKeys(""); !contains(keys, "services") || !contains(keys, "environments") {
		t.Errorf("top level: %v", keys)
	}
	if keys := KnownKeys("services.container.run"); !contains(keys, "strategy") || !contains(keys, "health") {
		t.Errorf("run: %v", keys)
	}
	if keys := KnownKeys("services.job"); !contains(keys, "schedule") || contains(keys, "run.strategy") {
		t.Errorf("job: %v", keys)
	}
	if KnownKeys("services.nope") != nil {
		t.Errorf("unknown kind")
	}
}

func contains(l []string, s string) bool {
	for _, x := range l {
		if x == s {
			return true
		}
	}
	return false
}

func TestASqliteDatabaseIsAFileInAVolumeOrAnAbsolutePathOnTheServer(t *testing.T) {
	for _, doc := range []string{
		head + "resources: {volumes: {data: {}}}\nservices:\n  d: {kind: database, engine: sqlite, volume: data, path: app.db}\n",
		head + "resources: {volumes: {data: {}}}\nservices:\n  d: {kind: database, engine: sqlite, volume: data, path: db/app.sqlite}\n",
		head + "services:\n  d:\n    kind: database\n    engine: sqlite\n    path: /var/lib/docker/volumes/b42-api-data/_data/b42.sqlite\n    backups: {schedule: \"@daily\", keep_days: 14, destinations: [{local: /var/backups/keelson}]}\n",
	} {
		if ps, is := ParseProjects([]byte(doc), "t.yaml"); ps == nil || len(errorsOf(is)) > 0 {
			t.Errorf("refused: %v\n%s", is, doc)
		}
	}
}

func TestABackupTakesPostQuantumKeysButNotWithOthers(t *testing.T) {
	id, err := age.GenerateHybridIdentity()
	if err != nil {
		t.Fatal(err)
	}
	doc := func(keys string) []byte {
		return []byte("schema: 2\nplatform: {backups: {recipients: [" + keys + "]}}\n")
	}
	quantum, before := id.Recipient().String(), "age1ql3z7hjy54pw3hyww5ayyfg7zqgvc7w3j2elw8zmrj2kg5sfn9aqmcac8p"
	if s, is := ParseServer(doc(quantum), "server.yaml"); s == nil {
		t.Errorf("refused: %v", is)
	}
	if s, is := ParseServer(doc(quantum+", "+before), "server.yaml"); s != nil || !has(is, CodeConflict, "post-quantum") {
		t.Errorf("both kinds: %v", is)
	}
}
