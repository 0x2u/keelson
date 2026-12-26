package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/secrets"
)

// adapterRig is a configuration in a directory and a secret store beside it, the two things the adapters read.
type adapterRig struct {
	cfg   *model.Config
	sec   *secrets.Store
	conns connections
}

// newRig loads server and projects the way the agent does and opens a secret store for them.
func newRig(t *testing.T, server string, projects map[string]string) *adapterRig {
	t.Helper()
	dir := configDir(t, server, projects)
	cfg, issues := model.LoadDir(dir)
	if cfg == nil || issues.Errors() > 0 {
		t.Fatalf("%v", issues)
	}
	sec, err := secrets.Open(t.TempDir(), []byte(testSecret))
	if err != nil {
		t.Fatal(err)
	}
	r := &adapterRig{cfg: cfg, sec: sec}
	r.conns = connections{cfg: func() *model.Config { return r.cfg }, sec: sec}
	return r
}

func TestConnectionsGiveBothHalvesAndSeeARotationAtOnce(t *testing.T) {
	r := newRig(t, "schema: 2\nkind: server\nconnections:\n  telegram/ops: {type: telegram, chat_id: '42'}\n  variables/app: {type: variables, values: {REGION: eu}, keys: [TOKEN]}\n", nil)

	if _, _, ok := r.conns.Fields("telegram/absent"); ok {
		t.Error("a connection the server file does not define is not there")
	}
	nonSecret, secret, ok := r.conns.Fields("telegram/ops")
	if !ok || nonSecret["chat_id"] != "42" || len(secret) != 0 {
		t.Errorf("defined, no secret yet: %v %v %v", nonSecret, secret, ok)
	}
	if err := r.sec.PutConnection("telegram/ops", map[string]string{"token": "one"}); err != nil {
		t.Fatal(err)
	}
	if _, secret, _ = r.conns.Fields("telegram/ops"); secret["token"] != "one" {
		t.Errorf("secret half: %v", secret)
	}
	if err := r.sec.PutConnection("telegram/ops", map[string]string{"token": "two"}); err != nil {
		t.Fatal(err)
	}
	if _, secret, _ = r.conns.Fields("telegram/ops"); secret["token"] != "two" {
		t.Errorf("a rotated secret is read by the next call: %v", secret)
	}
	if nonSecret, _, _ = r.conns.Fields("variables/app"); nonSecret["REGION"] != "eu" {
		t.Errorf("a variables connection's non-secret half is its values: %v", nonSecret)
	}
}

func TestRegistriesGiveTheLoginOfTheRegistryAnImageIsPulledFrom(t *testing.T) {
	r := newRig(t, "schema: 2\nkind: server\nconnections:\n  registry/ghcr: {type: registry, host: ghcr.io, username: ci-bot}\n  registry/hub: {type: registry, host: index.docker.io, username: hubber}\n  registry/empty: {type: registry, host: quay.io, username: nobody}\nregistries: [registry/ghcr, registry/hub, registry/empty]\n", nil)
	regs := registries{cfg: func() *model.Config { return r.cfg }, sec: r.sec}
	for name, pw := range map[string]string{"registry/ghcr": "s3cret", "registry/hub": "hubpass"} {
		if err := r.sec.PutConnection(name, map[string]string{"password": pw}); err != nil {
			t.Fatal(err)
		}
	}

	user, pass, ok, err := regs.Credentials("ghcr.io")
	if err != nil || !ok || user != "ci-bot" || pass != "s3cret" {
		t.Errorf("ghcr.io: %q %q %v %v", user, pass, ok, err)
	}
	if user, pass, ok, _ = regs.Credentials("docker.io"); !ok || user != "hubber" || pass != "hubpass" {
		t.Errorf("Docker Hub has several names: %q %q %v", user, pass, ok)
	}
	if _, _, ok, _ = regs.Credentials("quay.io"); ok {
		t.Error("a registry defined with no password is pulled from anonymously")
	}
	if _, _, ok, _ = regs.Credentials("registry.example.com"); ok {
		t.Error("a registry the file does not list is pulled from anonymously")
	}

	auth, err := regs.Auth(context.Background(), "ghcr.io/acme/shop")
	if err != nil || auth != docker.RegistryAuth("ghcr.io", "ci-bot", "s3cret") {
		t.Errorf("auth for a private repository: %q %v", auth, err)
	}
	if auth, err = regs.Auth(context.Background(), "acme/shop"); err != nil || auth != docker.RegistryAuth("docker.io", "hubber", "hubpass") {
		t.Errorf("a repository with no host is Docker Hub's: %q %v", auth, err)
	}
	if auth, err = regs.Auth(context.Background(), "registry.example.com/acme/shop"); err != nil || auth != "" {
		t.Errorf("a public one needs none: %q %v", auth, err)
	}
}

func TestRegistryOfNamesTheHostOfARepository(t *testing.T) {
	for repo, want := range map[string]string{
		"ghcr.io/acme/shop": "ghcr.io", "localhost/shop": "localhost", "localhost:5000/shop": "localhost:5000",
		"acme/shop": "docker.io", "redis": "docker.io",
	} {
		if got := registryOf(repo); got != want {
			t.Errorf("%s: %s, want %s", repo, got, want)
		}
	}
}

func TestJobEnvIsWhatADeploymentWouldGiveTheService(t *testing.T) {
	envFile := filepath.Join(t.TempDir(), "app.env")
	if err := os.WriteFile(envFile, []byte("# comment\nFROM_FILE=file\nOVERRIDDEN=file\nexport QUOTED=\"two words\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	r := newRig(t, "schema: 2\nkind: server\nconnections:\n  variables/stripe: {type: variables, keys: [KEY]}\n", map[string]string{
		"shop": "schema: 2\nproject: shop\nnetwork: private\nsecrets: [CRON_SECRET, UNUSED]\nservices:\n" +
			"  cache: {kind: container, image: 'redis:8', run: {strategy: replace, order: stop_first}}\n" +
			"  tick:\n    kind: job\n    schedule: '@daily'\n    http: {url: 'http://x/y', bearer: {secret: CRON_SECRET}}\n" +
			"    env_file: " + envFile + "\n    env: {OVERRIDDEN: yaml, PLAIN: value}\n    secrets: [CRON_SECRET]\n    uses: [{connection: variables/stripe, env: {KEY: STRIPE_KEY}}, {service: cache, env: REDIS_URL}]\n",
	})
	if err := r.sec.Set(secrets.ProjectScope("shop"), []string{"CRON_SECRET", "UNUSED"}, map[string]string{"CRON_SECRET": "cron-value", "UNUSED": "nope"}); err != nil {
		t.Fatal(err)
	}
	if err := r.sec.PutConnection("variables/stripe", map[string]string{"KEY": "sk_live"}); err != nil {
		t.Fatal(err)
	}
	e := jobEnv{cfg: func() *model.Config { return r.cfg }, sec: r.sec}
	ref := model.Of("shop", "tick", "production")

	got, err := e.For(context.Background(), ref)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]string{"FROM_FILE": "file", "OVERRIDDEN": "yaml", "QUOTED": "two words", "PLAIN": "value", "CRON_SECRET": "cron-value", "STRIPE_KEY": "sk_live", "REDIS_URL": "redis://shop-cache:6379"}
	if len(got) != len(want) {
		t.Errorf("variables: %v", got)
	}
	for k, v := range want {
		if got[k] != v {
			t.Errorf("%s = %q, want %q (all: %v)", k, got[k], v, got)
		}
	}
	if _, has := got["UNUSED"]; has {
		t.Error("a secret the service does not list is not given")
	}

	if v, err := e.Secret(context.Background(), ref, "UNUSED"); err != nil || v != "nope" {
		t.Errorf("a secret of the project, listed or not: %q %v", v, err)
	}
	if _, err := e.Secret(context.Background(), ref, "ABSENT"); err == nil || !strings.Contains(err.Error(), "no value") {
		t.Errorf("a secret with no value is an error that names it: %v", err)
	}
	if _, err := e.For(context.Background(), model.Of("shop", "ghost", "production")); err == nil {
		t.Error("a service that does not run here has no variables")
	}
}

func TestJobEnvFailsWhenAConnectionTheServiceUsesIsNotThere(t *testing.T) {
	r := newRig(t, "schema: 2\nkind: server\n", map[string]string{
		"shop": "schema: 2\nproject: shop\nservices:\n  tick: {kind: job, schedule: '@daily', http: {url: 'http://x/y'}, uses: [{connection: variables/stripe}]}\n",
	})
	e := jobEnv{cfg: func() *model.Config { return r.cfg }, sec: r.sec}
	if _, err := e.For(context.Background(), model.Of("shop", "tick", "production")); err == nil || !strings.Contains(err.Error(), "variables/stripe") {
		t.Errorf("got %v", err)
	}
}

// secretsAt opens the secret store of a data directory, as the agent does.
func secretsAt(dir string) (*secrets.Store, error) { return secrets.Open(dir, []byte(testSecret)) }
