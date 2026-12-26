package model

import (
	"strings"
	"testing"
)

const accessHead = `schema: 2
project: shop
secrets: [STAGING_PW]
services:
  web: {kind: container, image: x, run: {port: 3000}}
  site: {kind: static, from: ["site/**"]}
`

func TestRouteProtectionAndTuningAreRead(t *testing.T) {
	ps, is := ParseProjects([]byte(accessHead+`routes:
  - host: staging.example.com
    to: web
    access:
      allow: [10.0.0.0/8]
      basic_auth: {realm: Staging, users: {alice: STAGING_PW}, except: [/healthz, /webhooks/, "/assets/*", /.well-known], forward: true}
    proxy: {dial_timeout: 2s, read_timeout: 1m, write_timeout: 90s, flush_interval: immediate, max_body: 20m}
  - host: docs.example.com
    to: site
    access: {basic_auth: {users: {bob: STAGING_PW}}}
  - host: old.example.com
    redirect: {to: "https://new.example.com{uri}"}
    access: {basic_auth: {users: {bob: STAGING_PW}}}
  - {host: nas.example.com, upstream: "http://127.0.0.1:81", proxy: {flush_interval: 100ms}}
`), "p.yaml")
	if errs := errorsOf(is); len(errs) > 0 || ps == nil {
		t.Fatal(errs)
	}
	r := ps[0].Routes[0]
	if r.Access.BasicAuth.Users["alice"] != "STAGING_PW" || len(r.Access.BasicAuth.Except) != 4 || r.Proxy.MaxBody.Bytes() != 20<<20 {
		t.Errorf("unexpected route: %+v %+v", r.Access.BasicAuth, r.Proxy)
	}
}

func TestRouteProtectionAndTuningMistakes(t *testing.T) {
	route := func(body string) string {
		return accessHead + "routes:\n  - host: a.example.com\n    to: web\n    " + body + "\n"
	}
	auth := func(body string) string { return route("access: {basic_auth: {" + body + "}}") }
	users := "users: {alice: STAGING_PW}"
	cases := []struct{ name, src, code, want string }{
		{"no user", auth("realm: x"), CodeRequired, "at least one user"},
		{"undeclared secret", auth("users: {alice: OTHER_PW}"), CodeReference, "OTHER_PW"},
		{"password in the file", auth("users: {alice: hunter2}"), CodeBadValue, "never the password itself"},
		{"colon in a user name", auth(`users: {"a:b": STAGING_PW}`), CodeBadValue, "not a user name"},
		{"placeholder as user", auth(`users: {"{env.HOME}": STAGING_PW}`), CodeBadValue, "not a user name"},
		{"quote in the realm", auth(`realm: 'a"b', ` + users), CodeBadValue, "realm"},
		{"everything excepted", auth(users + ", except: [/]"), CodeBadValue, "whole route open"},
		{"everything excepted by a star", auth(users + `, except: ["/*"]`), CodeBadValue, "whole route open"},
		{"relative prefix", auth(users + ", except: [healthz]"), CodeBadValue, "not a path prefix"},
		{"dot segment", auth(users + ", except: [/a/../b]"), CodeBadValue, "not a path prefix"},
		{"empty segment", auth(users + ", except: [//healthz]"), CodeBadValue, "not a path prefix"},
		{"encoded", auth(users + `, except: ["/a%2fb"]`), CodeBadValue, "not a path prefix"},
		{"glob", auth(users + `, except: ["/health*"]`), CodeBadValue, "not a path prefix"},
		{"zero timeout", route("proxy: {read_timeout: 0s}"), CodeBadValue, "read_timeout must be more than 0"},
		{"bare number", route("proxy: {read_timeout: 30}"), CodeBadValue, "not a duration"},
		{"flush", route("proxy: {flush_interval: always}"), CodeBadValue, "immediate"},
		{"negative flush", route(`proxy: {flush_interval: "-1"}`), CodeBadValue, "immediate"},
		{"zero body", route("proxy: {max_body: 0}"), CodeBadValue, "max_body"},
		{"unknown key", route("proxy: {buffer: 1m}"), CodeUnknownKey, "buffer"},
		{"tuning a redirect", accessHead + "routes:\n  - host: a.example.com\n    redirect: {to: \"https://b.example.com\"}\n    proxy: {read_timeout: 1s}\n", CodeConflict, "proxies nothing"},
		{"tuning files", accessHead + "routes:\n  - host: a.example.com\n    to: site\n    proxy: {read_timeout: 1s}\n", CodeConflict, "proxies nothing"},
	}
	for _, c := range cases {
		_, is := ParseProjects([]byte(c.src), "p.yaml")
		var found *Issue
		for _, i := range errorsOf(is) {
			if i.Code == c.code && strings.Contains(i.Message, c.want) {
				found = &i
			}
			if strings.Contains(i.Message, "hunter2") {
				t.Errorf("%s: the message repeats what may be a password: %s", c.name, i.Message)
			}
		}
		switch {
		case found == nil:
			t.Errorf("%s: want %s containing %q, got %v", c.name, c.code, c.want, is)
		case found.Line == 0:
			t.Errorf("%s: no line: %+v", c.name, *found)
		}
	}
}
