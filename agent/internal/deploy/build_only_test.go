package deploy

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/0x2u/keelson/agent/internal/build"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

// A project run by node-b and built on node-a (the rig's server). The runtime inputs of the service (an environment file
// that does not exist here, a connection this server does not hold) are those of the server that runs it: the builder
// must neither read nor need them.
const builtElsewhere = `schema: 2
project: shop
source: {repo: x/web}
environments:
  production: {server: node-b}
routes: [{host: shop.example.com, to: web}]
services:
  web:
    kind: container
    image: ghcr.io/x/web
    env_file: /nonexistent/runtime.env
    uses: [{connection: variables/nope}]
    build: {dockerfile: Dockerfile, on: node-a, memory: 3g, timeout: 20m}
    run:
      port: 3000
      health: {none: true, stable_after: 0s, timeout: 5s, interval: 1ms}
      soak: 30ms
      drain: 0s
`

func commit(c string) (string, build.Source) {
	sha := strings.Repeat(c, 40)
	return sha, build.Source{URL: "https://github.com/x/web/archive/" + sha + ".tar.gz"}
}

// withServer gives the rig a server file (the ceilings are in it).
func withServer(t *testing.T, r *rig, doc string) {
	t.Helper()
	srv, is := model.ParseServer([]byte(doc), "server.yaml")
	if srv == nil {
		t.Fatalf("server: %v", is)
	}
	r.e.Reload(&model.Config{Server: srv, Projects: r.cfg.Projects})
}

func TestABuilderBuildsACommitAndStopsThere(t *testing.T) {
	r := newRig(t, builtElsewhere)
	sha, src := commit("a")
	d := r.deploy(webRef, Request{SHA: sha, Source: src, Branch: "main"})
	wantStatus(t, d, store.StatusSucceeded)

	if d.Version != "ghcr.io/x/web:"+sha || d.CommitSHA != sha {
		t.Errorf("deployment %+v", d)
	}
	wantSteps(t, d, map[string]string{
		store.StepSource: store.StepDone, store.StepBuild: store.StepDone,
		store.StepBeforeActivate: store.StepSkipped, store.StepActivate: store.StepSkipped, store.StepVerify: store.StepSkipped,
		store.StepAfterActivate: store.StepSkipped, store.StepLive: store.StepSkipped,
	})
	if d.ServingVersion != "" {
		t.Errorf("a builder serves nothing, the deployment says it serves %q", d.ServingVersion)
	}
	if built, err := r.st.BuiltHere(context.Background(), webRef, d.Version); err != nil || !built {
		t.Errorf("the image is not recorded as built here: %v %v", built, err)
	}
	if n := len(r.dk.names()); n != 0 {
		t.Errorf("a builder started containers: %v", r.dk.names())
	}
	if r.dk.called("create") != 0 || r.dk.called("pull") != 0 {
		t.Errorf("engine calls: %v", r.dk.calls)
	}
	if r.px.count() != 0 {
		t.Errorf("a builder changed the proxy %d times", r.px.count())
	}
}

func TestAnInstanceThisServerOnlyBuildsIsNotListed(t *testing.T) {
	r := newRig(t, builtElsewhere)
	if got := r.cfg.Instances(); len(got) != 0 {
		t.Errorf("a service another server runs is listed as running here: %v", got)
	}
	got := r.cfg.BuildInstances()
	if len(got) != 1 || got[0].Ref != webRef || !got[0].BuildOnly {
		t.Errorf("build instances: %+v", got)
	}
}

func TestABuilderOnlyBuildsCommits(t *testing.T) {
	r := newRig(t, builtElsewhere)
	ctx := context.Background()
	for name, req := range map[string]Request{"tag": {Tag: "v1"}, "version": {Version: "ghcr.io/x/web:v1"}, "digest": {Digest: fakeDigest("x")}} {
		if _, _, err := r.e.Deploy(ctx, webRef, req); !errors.Is(err, ErrBuildOnly) {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestNothingElseIsDoneToAServiceThisServerOnlyBuilds(t *testing.T) {
	r := newRig(t, builtElsewhere)
	ctx := context.Background()
	for name, err := range map[string]error{
		"start":   r.e.StartService(ctx, webRef),
		"stop":    r.e.StopService(ctx, webRef),
		"restart": r.e.RestartService(ctx, webRef),
	} {
		if !errors.Is(err, ErrBuildOnly) {
			t.Errorf("%s: %v", name, err)
		}
	}
	if _, _, err := r.e.Rollback(ctx, webRef, "me"); !errors.Is(err, ErrBuildOnly) {
		t.Errorf("rollback: %v", err)
	}
	if _, _, err := r.e.Promote(ctx, webRef, "staging", "me"); err == nil {
		t.Error("a build-only service was promoted")
	}
}

func TestABuildThatFailsFailsTheDeploymentAndKeepsNothing(t *testing.T) {
	r := newRig(t, builtElsewhere)
	r.bd.err = errors.New("pnpm run build failed")
	sha, src := commit("b")
	d := r.deploy(webRef, Request{SHA: sha, Source: src})
	wantStatus(t, d, store.StatusFailed)
	wantSteps(t, d, map[string]string{store.StepBuild: store.StepFailed})
	if built, _ := r.st.BuiltHere(context.Background(), webRef, "ghcr.io/x/web:"+sha); built {
		t.Error("a failed build is recorded as built here")
	}
}

func TestACeilingRefusesTheBuildBeforeAnythingIsDownloaded(t *testing.T) {
	cases := map[string]struct{ server, want string }{
		"memory":       {"schema: 2\nserver: node-a\nplatform: {build_limits: {memory: 2g}}\n", "memory"},
		"timeout":      {"schema: 2\nserver: node-a\nplatform: {build_limits: {timeout: 10m}}\n", "timeout"},
		"host network": {"schema: 2\nserver: node-a\n", "host network"},
		"source host":  {"schema: 2\nserver: node-a\nplatform: {build_limits: {source_hosts: [git.example.com]}}\n", "source_hosts"},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			doc := builtElsewhere
			if name == "host network" {
				doc = strings.Replace(doc, "timeout: 20m}", "timeout: 20m, network: host}", 1)
			}
			r := newRig(t, doc)
			withServer(t, r, c.server)
			sha, src := commit("c")
			d := r.deploy(webRef, Request{SHA: sha, Source: src})
			wantStatus(t, d, store.StatusFailed)
			if !strings.Contains(d.Error, "refused") || !strings.Contains(d.Error, c.want) {
				t.Errorf("error %q does not say %q was refused", d.Error, c.want)
			}
			if len(r.bd.reqs) != 0 {
				t.Errorf("a build above the ceiling was started: %d", len(r.bd.reqs))
			}
		})
	}
}

func TestACeilingThatIsMetLetsTheBuildRun(t *testing.T) {
	r := newRig(t, builtElsewhere)
	withServer(t, r, "schema: 2\nserver: node-a\nplatform: {build_limits: {memory: 3g, timeout: 20m, cpus: 2}}\n")
	sha, src := commit("d")
	wantStatus(t, r.deploy(webRef, Request{SHA: sha, Source: src}), store.StatusSucceeded)
}

func TestABuilderKeepsOnlyTheNewestImages(t *testing.T) {
	r := newRig(t, builtElsewhere)
	withServer(t, r, "schema: 2\nserver: node-a\nplatform: {build_limits: {keep_images: 2}}\n")
	var refs []string
	for _, c := range []string{"1", "2", "3"} {
		sha, src := commit(c)
		d := r.deploy(webRef, Request{SHA: sha, Source: src})
		wantStatus(t, d, store.StatusSucceeded)
		refs = append(refs, d.Version)
	}
	r.dk.mu.Lock()
	defer r.dk.mu.Unlock()
	if r.dk.images[refs[0]] || !r.dk.images[refs[1]] || !r.dk.images[refs[2]] {
		t.Errorf("after three builds with keep_images 2 the engine holds %v", r.dk.images)
	}
}

func TestTheServerThatRunsAServiceDoesNotBuildItsCommits(t *testing.T) {
	// The same file on the server that runs the service: node-a runs it, node-b builds it.
	doc := strings.Replace(strings.Replace(builtElsewhere, "server: node-b", "server: node-a", 1), "on: node-a", "on: node-b", 1)
	r := newRig(t, doc)
	sha, src := commit("e")
	_, _, err := r.e.Deploy(context.Background(), webRef, Request{SHA: sha, Source: src})
	if !errors.Is(err, ErrBuiltElsewhere) {
		t.Fatalf("a commit of a service built elsewhere was accepted: %v", err)
	}
	if len(r.bd.reqs) != 0 {
		t.Errorf("it was built here anyway: %d", len(r.bd.reqs))
	}
}

func TestAServiceThatNamesThisServerAsItsBuilderBuildsItself(t *testing.T) {
	doc := strings.Replace(strings.Replace(builtElsewhere, "server: node-b", "server: node-a", 1), "on: node-a", "on: node-a", 1)
	doc = strings.Replace(doc, "    env_file: /nonexistent/runtime.env\n    uses: [{connection: variables/nope}]\n", "", 1)
	r := newRig(t, doc)
	if got := r.cfg.BuildInstances(); len(got) != 0 {
		t.Errorf("a service that runs here is also a build-only instance: %v", got)
	}
	sha, src := commit("f")
	wantStatus(t, r.deploy(webRef, Request{SHA: sha, Source: src}), store.StatusSucceeded)
	if len(r.dk.names()) == 0 {
		t.Error("a service that builds on the server that runs it was not started")
	}
}
