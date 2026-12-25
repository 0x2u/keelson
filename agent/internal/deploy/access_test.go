package deploy

import (
	"context"
	"reflect"
	"strings"
	"testing"

	"golang.org/x/crypto/bcrypt"

	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/proxy"
	"github.com/0x2u/keelson/agent/internal/secrets"
)

const protectedProject = `schema: 2
project: shop
secrets: [ALICE_PW, BOB_PW]
routes:
  - host: staging.example.com
    upstream: http://127.0.0.1:3140
    access: {basic_auth: {users: {alice: ALICE_PW, bob: BOB_PW}}}
`

func (r *rig) setSecret(scope secrets.Scope, values map[string]string) {
	r.t.Helper()
	if err := r.e.o.Secrets.Set(scope, []string{"ALICE_PW", "BOB_PW"}, values); err != nil {
		r.t.Fatal(err)
	}
}

// protection is the password protection of the only route the proxy was last given.
func (r *rig) protection() *proxy.Auth {
	r.t.Helper()
	if err := r.e.Reconcile(context.Background()); err != nil {
		r.t.Fatal(err)
	}
	d := r.px.applied[len(r.px.applied)-1]
	if len(d.Vhosts) != 1 || d.Vhosts[0].Auth == nil {
		r.t.Fatalf("want one protected vhost, got %+v", d.Vhosts)
	}
	return d.Vhosts[0].Auth
}

func checks(a *proxy.Auth, user, password string) bool {
	for _, u := range a.Users {
		if u.Name == user {
			return bcrypt.CompareHashAndPassword([]byte(u.Hash), []byte(password)) == nil
		}
	}
	return false
}

func TestAProtectedRouteIsClosedUntilEveryPasswordIsUsable(t *testing.T) {
	r := newRig(t, protectedProject)
	closed := func(why ...string) {
		t.Helper()
		a := r.protection()
		for _, part := range why {
			if !strings.Contains(a.Closed, part) {
				t.Errorf("closed because of %q, want %q in it", a.Closed, part)
			}
		}
	}
	closed("ALICE_PW", "has no value")
	r.setSecret(secrets.ProjectScope("shop"), map[string]string{"ALICE_PW": "first"})
	closed("BOB_PW", "has no value")
	r.setSecret(secrets.ProjectScope("shop"), map[string]string{"BOB_PW": ""})
	closed("BOB_PW", "has no value")
	long := strings.Repeat("x", secrets.MaxPasswordBytes+1)
	r.setSecret(secrets.ProjectScope("shop"), map[string]string{"BOB_PW": long})
	closed("BOB_PW", "longer than")
	r.setSecret(secrets.ProjectScope("shop"), map[string]string{"BOB_PW": "typed\n"})
	closed("BOB_PW", "line break")
	if a := r.protection(); strings.Contains(a.Closed, "typed") {
		t.Errorf("the reason carries the value: %q", a.Closed)
	}

	r.setSecret(secrets.ProjectScope("shop"), map[string]string{"BOB_PW": "second"})
	a := r.protection()
	if a.Closed != "" || !checks(a, "alice", "first") || !checks(a, "bob", "second") {
		t.Fatalf("open with both passwords, got %+v", a)
	}
}

func TestPasswordHashesDoNotChangeUntilThePasswordDoes(t *testing.T) {
	r := newRig(t, protectedProject)
	r.setSecret(secrets.ProjectScope("shop"), map[string]string{"ALICE_PW": "first", "BOB_PW": "second"})
	before := r.protection()
	n := r.px.count()
	r.protection()
	r.protection()
	if r.px.count() != n {
		t.Error("an unchanged password reloads the proxy")
	}

	// A restarted agent, over the same data directory, generates the same configuration.
	sec, err := secrets.Open(r.e.o.DataDir, []byte("deploy-secret"))
	if err != nil {
		t.Fatal(err)
	}
	options := r.e.o
	options.Secrets = sec
	again := New(options, r.cfg)
	t.Cleanup(again.BeginShutdown)
	d, _, err := again.desired(context.Background(), desiredOpts{})
	if err != nil || !reflect.DeepEqual(d.Vhosts[0].Auth, before) {
		t.Errorf("after a restart: %+v, want %+v (%v)", d.Vhosts[0].Auth, before, err)
	}

	// A changed password is served at the next reconcile, with no deployment; a removed one closes the route again.
	r.setSecret(secrets.ProjectScope("shop"), map[string]string{"ALICE_PW": "rotated"})
	if a := r.protection(); !checks(a, "alice", "rotated") || checks(a, "alice", "first") || r.px.count() != n+1 {
		t.Errorf("the new password is not served: %+v", a)
	}
	if err := r.e.o.Secrets.Unset(secrets.ProjectScope("shop"), "ALICE_PW"); err != nil {
		t.Fatal(err)
	}
	if a := r.protection(); a.Closed == "" || len(a.Users) != 0 {
		t.Errorf("a removed password must close the route: %+v", a)
	}
}

// The password of a preview is that of its template's preview scope when there is one.
func TestPreviewPasswordsComeFromThePreviewScope(t *testing.T) {
	r := newRig(t, `schema: 2
project: shop
secrets: [ALICE_PW]
environments:
  production: {}
  previews:
    from: production
    per: pull_request
    routes: [{host: "pr-{pr}.example.com", upstream: "http://127.0.0.1:3140", access: {basic_auth: {users: {alice: ALICE_PW}}}}]
`)
	r.setSecret(secrets.ProjectScope("shop"), map[string]string{"ALICE_PW": "production"})
	r.setSecret(secrets.PreviewScope("shop", "previews"), map[string]string{"ALICE_PW": "preview"})
	p := r.cfg.Projects[0]
	env, err := p.Instantiate("previews", 7)
	if err != nil {
		t.Fatal(err)
	}
	auth := r.e.routeAuth([]envGroup{{project: p, env: env}})
	if a := auth[vhostID("shop", "pr-7", 0)]; a == nil || !checks(a, "alice", "preview") {
		t.Errorf("preview protection: %+v", a)
	}
}

func TestTheProxyViewShowsNoPasswordHash(t *testing.T) {
	r := newRig(t, protectedProject)
	r.setSecret(secrets.ProjectScope("shop"), map[string]string{"ALICE_PW": "first", "BOB_PW": "second"})
	r.e.cfg.Store(&model.Config{Server: &model.Server{Name: "node-a", Platform: &model.Platform{Proxy: &model.ProxyPlatform{Admin: "http://127.0.0.1:1"}}}, Projects: r.cfg.Projects})
	r.e.SetProxy(proxy.New())
	v, err := r.e.View(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(v.Config, `"alice"`) || !strings.Contains(v.Generated, "[redacted]") {
		t.Fatalf("the protection is shown, redacted: %s", v.Generated)
	}
	if strings.Contains(v.Generated, "$2a$") || strings.Contains(v.Config, "$2a$") {
		t.Errorf("a hash leaves the server: %s", v.Config)
	}
	if len(v.Routes) != 1 || !v.Routes[0].Protected || v.Routes[0].Closed != "" {
		t.Errorf("routes: %+v", v.Routes)
	}
}
