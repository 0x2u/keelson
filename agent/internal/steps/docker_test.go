package steps

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/build"
	"github.com/0x2u/keelson/agent/internal/model"
)

func TestARunStepRunsInAThrowawayContainerWithTheWorkspaceAsTheAgent(t *testing.T) {
	ws := t.TempDir()
	eng := &fakeEngine{script: []play{{lines: []string{"installing", "done"}}}}
	regs := &fakeRegistries{auth: "AUTH"}
	r := newRunner(t, Deps{Engine: eng, Registries: regs})
	st := runStep("test", model.RunStep{Image: image("oven/bun:1-alpine"), Command: []string{"bun", "test"}, Dir: "server", Env: map[string]string{"A": "from-step", "B": "from-step"}})
	req := request(st)
	req.Workspace = ws
	req.Env = map[string]string{"B": "x", "NODE": "y"}

	out, err := run(t, r, req)
	if err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
	mustContain(t, out, "pulling oven/bun:1-alpine", "running bun test", "installing", "done")
	if len(eng.pulled) != 1 || eng.pulled[0] != "oven/bun 1-alpine" || eng.auths[0] != "AUTH" || regs.seen[0] != "oven/bun" {
		t.Errorf("pulled %v with %v for %v", eng.pulled, eng.auths, regs.seen)
	}
	specs := eng.containers()
	if len(specs) != 1 {
		t.Fatalf("%d containers", len(specs))
	}
	s := specs[0]
	if !strings.HasPrefix(s.Name, "shop-web-staging-step-d1-") || s.Image != "oven/bun:1-alpine" || s.User != "1234:5678" || s.WorkingDir != "/workspace/server" || s.RestartPolicy != "no" {
		t.Errorf("spec: %+v", s)
	}
	if s.Memory != 2<<30 || s.NanoCPUs != 2e9 {
		t.Errorf("default caps: %d %d", s.Memory, s.NanoCPUs)
	}
	if len(s.Binds) != 1 || s.Binds[0] != ws+":/workspace" || strings.Join(s.Cmd, " ") != "bun test" {
		t.Errorf("binds %v cmd %v", s.Binds, s.Cmd)
	}
	for k, v := range map[string]string{"shop": s.Labels[model.LabelProject], "web": s.Labels[model.LabelService], "staging": s.Labels[model.LabelEnv],
		"step": s.Labels[model.LabelRole], "true": s.Labels[model.LabelManaged], "d1": s.Labels[model.LabelDeployment], "10m0s": s.Labels[LabelStepTimeout]} {
		if k != v {
			t.Errorf("labels: %v", s.Labels)
			break
		}
	}
	env := envOf(s)
	want := map[string]string{"HOME": "/tmp", "CI": "true", "A": "from-step", "B": "x", "NODE": "y",
		"KEELSON_PROJECT": "shop", "KEELSON_SERVICE": "web", "KEELSON_ENV": "staging", "KEELSON_DEPLOYMENT": "d1", "KEELSON_VERSION": "v9", "KEELSON_STEP": "test"}
	for k, v := range want {
		if env[k] != v {
			t.Errorf("env %s = %q, want %q", k, env[k], v)
		}
	}
	if len(eng.removed) != 1 || eng.removed[0] != s.Name {
		t.Errorf("the container is always removed: %v", eng.removed)
	}
}

func TestAStepCanLowerItsCapsAndTheIdentityCannotBeSpoofed(t *testing.T) {
	eng := &fakeEngine{}
	r := newRunner(t, Deps{Engine: eng})
	cpus := 0.5
	mem := model.Size(64 << 20)
	st := runStep("s", model.RunStep{Image: image("alpine:3"), Env: map[string]string{"KEELSON_PROJECT": "evil"}})
	st.Memory, st.CPUs = &mem, &cpus
	if _, err := run(t, r, request(st)); err != nil {
		t.Fatal(err)
	}
	s := eng.containers()[0]
	if s.Memory != 64<<20 || s.NanoCPUs != 5e8 {
		t.Errorf("caps: %d %d", s.Memory, s.NanoCPUs)
	}
	if envOf(s)["KEELSON_PROJECT"] != "shop" {
		t.Errorf("env: %v", s.Env)
	}
}

func TestContainersOfTwoStepsNeverShareAName(t *testing.T) {
	eng := &fakeEngine{}
	r := newRunner(t, Deps{Engine: eng})
	for range 3 {
		if _, err := run(t, r, request(runStep("s", model.RunStep{Image: image("alpine:3")}))); err != nil {
			t.Fatal(err)
		}
	}
	seen := map[string]bool{}
	for _, s := range eng.containers() {
		if seen[s.Name] {
			t.Fatalf("name %s used twice", s.Name)
		}
		seen[s.Name] = true
	}
}

func TestImagesAreResolvedFromANameADigestAUseOrTheOwnImage(t *testing.T) {
	eng := &fakeEngine{}
	r := newRunner(t, Deps{Engine: eng})
	req := request(runStep("a", model.RunStep{Image: image("ghcr.io/o/tool@sha256:abc")}))
	if _, err := run(t, r, req); err != nil {
		t.Fatal(err)
	}
	req = request(runStep("b", model.RunStep{Image: image("alpine")}))
	if _, err := run(t, r, req); err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(eng.pulled, ","); got != "ghcr.io/o/tool sha256:abc,alpine latest" {
		t.Errorf("pulled %s", got)
	}
	if s := eng.containers(); s[0].Image != "ghcr.io/o/tool@sha256:abc" || s[1].Image != "alpine:latest" {
		t.Errorf("images %s %s", s[0].Image, s[1].Image)
	}

	// use: an image built earlier in the run, not pulled.
	req = request(runStep("c", model.RunStep{Use: "ci"}))
	req.Produced = map[string]string{"ci": "keelson-step/shop-web-staging:d1-aa"}
	if _, err := run(t, r, req); err != nil {
		t.Fatal(err)
	}
	if len(eng.pulled) != 2 || eng.containers()[2].Image != "keelson-step/shop-web-staging:d1-aa" {
		t.Errorf("pulled %v, image %s", eng.pulled, eng.containers()[2].Image)
	}
	req.Produced = nil
	if _, err := run(t, r, req); err == nil || !strings.Contains(err.Error(), "step ci was not built in this run") {
		t.Errorf("got %v", err)
	}

	// Neither image nor use: the image of the service itself.
	req = request(runStep("d", model.RunStep{Command: []string{"./migrate"}}))
	req.Image = "ghcr.io/o/shop:abc"
	if _, err := run(t, r, req); err != nil {
		t.Fatal(err)
	}
	if len(eng.pulled) != 2 || eng.containers()[3].Image != "ghcr.io/o/shop:abc" {
		t.Errorf("pulled %v, image %s", eng.pulled, eng.containers()[3].Image)
	}
	req.Image = ""
	if _, err := run(t, r, req); err == nil || !strings.Contains(err.Error(), "no image") {
		t.Errorf("got %v", err)
	}
}

func TestAStepInTheServiceImageRunsWhereTheServiceRunsAndAsTheImageSaysSo(t *testing.T) {
	eng := &fakeEngine{}
	r := newRunner(t, Deps{Engine: eng})
	req := request(runStep("migrate", model.RunStep{Command: []string{"./migrate"}}))
	req.Image, req.Network, req.Volumes = "ghcr.io/o/shop:abc", "shop-net", []string{"data:/data"}
	if _, err := run(t, r, req); err != nil {
		t.Fatal(err)
	}
	s := eng.containers()[0]
	if s.User != "" || s.WorkingDir != "" || s.NetworkMode != "shop-net" || len(s.Binds) != 1 || s.Binds[0] != "data:/data" {
		t.Errorf("spec: %+v", s)
	}
	if env := envOf(s); env["HOME"] != "" || env["CI"] != "" {
		t.Errorf("no workspace, no agent home: %v", s.Env)
	}

	req = request(runStep("migrate", model.RunStep{Command: []string{"./migrate"}, Dir: "sub"}))
	req.Image = "ghcr.io/o/shop:abc"
	if _, err := run(t, r, req); err == nil || !strings.Contains(err.Error(), "no workspace") {
		t.Errorf("a dir needs a workspace: %v", err)
	}
}

func TestARunStepThatBuildsItsImageTakesTheBuildQueue(t *testing.T) {
	ws := t.TempDir()
	eng := &fakeEngine{}
	b := &fakeBuilder{lines: []string{"Step 1/2"}, queue: 2}
	r := newRunner(t, Deps{Engine: eng, Builder: b})
	st := runStep("ci", model.RunStep{Image: model.ImageRef{Build: "./ci/Dockerfile"}, Command: []string{"make"}})
	mem := model.Size(1 << 30)
	st.Memory = &mem
	req := request(st)
	req.Workspace = ws
	out, err := run(t, r, req)
	if err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
	tag := BuiltImage(testRef, "d1", "ci")
	if len(b.reqs) != 1 || b.acquired != 1 || b.released != 1 {
		t.Fatalf("builds %d, acquired %d, released %d", len(b.reqs), b.acquired, b.released)
	}
	got := b.reqs[0]
	if got.Tag != tag || got.Dir != ws || got.Dockerfile != "ci/Dockerfile" || got.MemoryBytes != 1<<30 || got.CPUs != 2 || got.Labels[model.LabelDeployment] != "d1" || got.Labels[model.LabelRole] != "step" {
		t.Errorf("build request: %+v", got)
	}
	if eng.containers()[0].Image != tag || len(eng.pulled) != 0 {
		t.Errorf("the container runs the built image %q, pulled %v", eng.containers()[0].Image, eng.pulled)
	}
	mustContain(t, out, "waiting for a build slot: 2 build(s) wait", "Step 1/2")
}

func TestABuildStepFailsCleanlyAndGivesTheSlotBack(t *testing.T) {
	ws := t.TempDir()
	st := runStep("ci", model.RunStep{Image: model.ImageRef{Build: "Dockerfile"}})
	req := request(st)
	req.Workspace = ws

	b := &fakeBuilder{buildErr: errBoom}
	eng := &fakeEngine{}
	if _, err := run(t, newRunner(t, Deps{Engine: eng, Builder: b}), req); !errors.Is(err, errBoom) || b.released != 1 || len(eng.containers()) != 0 {
		t.Errorf("err %v released %d containers %d", err, b.released, len(eng.containers()))
	}
	b = &fakeBuilder{acqErr: build.ErrBuildQueueFull}
	if _, err := run(t, newRunner(t, Deps{Engine: eng, Builder: b}), req); !errors.Is(err, build.ErrBuildQueueFull) {
		t.Errorf("got %v", err)
	}
	if _, err := run(t, newRunner(t, Deps{Engine: eng}), req); err == nil || !strings.Contains(err.Error(), "cannot build") {
		t.Errorf("got %v", err)
	}
	noWS := req
	noWS.Workspace = ""
	if _, err := run(t, newRunner(t, Deps{Engine: eng, Builder: b}), noWS); err == nil || !strings.Contains(err.Error(), "none") {
		t.Errorf("got %v", err)
	}
	for _, df := range []string{"../Dockerfile", "/etc/Dockerfile", "a/../../x"} {
		bad := runStep("ci", model.RunStep{Image: model.ImageRef{Build: df}})
		req := request(bad)
		req.Workspace = ws
		if _, err := run(t, newRunner(t, Deps{Engine: eng, Builder: &fakeBuilder{}}), req); err == nil || !strings.Contains(err.Error(), "not in the workspace") {
			t.Errorf("%s: %v", df, err)
		}
	}
}

func TestCleanupRemovesTheImagesTheStepsBuilt(t *testing.T) {
	eng := &fakeEngine{}
	r := newRunner(t, Deps{Engine: eng})
	r.Cleanup(context.Background(), testRef, "d1", "ci", "tools")
	if len(eng.images) != 2 || eng.images[0] != BuiltImage(testRef, "d1", "ci") || eng.images[1] != BuiltImage(testRef, "d1", "tools") {
		t.Errorf("removed %v", eng.images)
	}
	if BuiltImage(testRef, "d1", "ci") == BuiltImage(testRef, "d1", "tools") || BuiltImage(testRef, "d1", "ci") == BuiltImage(testRef, "d2", "ci") {
		t.Error("an image is specific to its step and its deployment")
	}
	if got := BuiltImage(testRef, "", "ci"); strings.Contains(got, ":-") || !strings.HasPrefix(got, "keelson-step/shop-web-staging:") {
		t.Errorf("a run without id still gets a valid tag: %s", got)
	}
}

func TestSecretsNeverReachTheOutputOrTheErrors(t *testing.T) {
	const secret, key = "sup3r-secret-value", "-----BEGIN KEY-----\nabcdef123456\n-----END KEY-----"
	eng := &fakeEngine{
		script:  []play{{lines: []string{"token is " + secret, "abcdef123456", "on is fine"}, exit: 3}},
		pullErr: errors.New("denied for " + secret),
	}
	r := newRunner(t, Deps{Engine: eng})
	req := request(runStep("s", model.RunStep{Image: image("alpine:3")}))
	req.Env = map[string]string{"TOKEN": secret, "KEY": key, "SHORT": "on"}

	out, err := run(t, r, req)
	if err == nil || strings.Contains(err.Error(), secret) || !strings.Contains(err.Error(), "denied for [redacted]") {
		t.Errorf("the pull error is scrubbed: %v", err)
	}
	mustNotContain(t, out, secret)

	eng.pullErr = nil
	out, err = run(t, r, req)
	if err == nil || err.Error() != "exit code 3" {
		t.Errorf("got %v", err)
	}
	mustContain(t, out, "token is [redacted]", "[redacted]\n", "on is fine")
	mustNotContain(t, out, secret, "abcdef123456")
}

func TestTheOutputIsBounded(t *testing.T) {
	lines := make([]string, 5000)
	for i := range lines {
		lines[i] = fmt.Sprintf("line %d", i)
	}
	eng := &fakeEngine{script: []play{{lines: lines}}}
	out, err := run(t, newRunner(t, Deps{Engine: eng}), request(runStep("s", model.RunStep{Image: image("alpine:3")})))
	if err != nil {
		t.Fatal(err)
	}
	mustContain(t, out, "line 0\n", "line 1999\n", "3000 more line(s) of this step were left out of the log")
	mustNotContain(t, out, "line 2000\n", "line 4999")
}

func TestAStepThatOutlivesItsTimeoutFailsAndItsContainerIsRemoved(t *testing.T) {
	eng := &fakeEngine{script: []play{{gate: make(chan struct{})}}}
	st := runStep("s", model.RunStep{Image: image("alpine:3")})
	st.Timeout = dur(50 * time.Millisecond)
	start := time.Now()
	_, err := run(t, newRunner(t, Deps{Engine: eng}), request(st))
	if err == nil || err.Error() != "timed out after 50ms" {
		t.Fatalf("got %v", err)
	}
	if time.Since(start) > 5*time.Second || len(eng.removed) != 1 {
		t.Errorf("took %s, removed %v", time.Since(start), eng.removed)
	}
}

func TestTimeoutDefaultsAndCeiling(t *testing.T) {
	var st model.Step
	if timeoutOf(st) != 10*time.Minute {
		t.Errorf("default %s", timeoutOf(st))
	}
	st.Timeout = dur(3 * time.Hour)
	if timeoutOf(st) != time.Hour {
		t.Errorf("ceiling %s", timeoutOf(st))
	}
	st.Timeout = dur(90 * time.Second)
	if timeoutOf(st) != 90*time.Second {
		t.Errorf("explicit %s", timeoutOf(st))
	}
}

func TestACancelledStepReportsTheCancellationAndIsNotRetried(t *testing.T) {
	eng := &fakeEngine{script: []play{{gate: make(chan struct{})}, {}}}
	st := runStep("s", model.RunStep{Image: image("alpine:3")})
	st.Retry = &model.Retry{Attempts: 3}
	ctx, cancel := context.WithCancel(context.Background())
	time.AfterFunc(30*time.Millisecond, cancel)
	err := newRunner(t, Deps{Engine: eng}).Run(ctx, request(st), &strings.Builder{})
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("got %v", err)
	}
	if n := len(eng.containers()); n != 1 {
		t.Errorf("%d attempts after a cancellation", n)
	}
}

func TestRetryTriesAgainAfterAFailureWithTheBackoff(t *testing.T) {
	eng := &fakeEngine{script: []play{{exit: 1, lines: []string{"flaky"}}, {exit: 2}, {lines: []string{"fine"}}}}
	st := runStep("s", model.RunStep{Image: image("alpine:3")})
	st.Retry = &model.Retry{Attempts: 3, Backoff: dur(40 * time.Millisecond)}
	start := time.Now()
	out, err := run(t, newRunner(t, Deps{Engine: eng}), request(st))
	if err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
	if n := len(eng.containers()); n != 3 {
		t.Errorf("%d attempts", n)
	}
	if time.Since(start) < 80*time.Millisecond {
		t.Errorf("the backoff is waited between tries: %s", time.Since(start))
	}
	mustContain(t, out, "attempt 1 of 3 failed: exit code 1; trying again in 40ms", "attempt 2 of 3 failed: exit code 2", "fine")
}

func TestRetryGivesUpWithTheLastFailureAndRetriesTimeouts(t *testing.T) {
	eng := &fakeEngine{script: []play{{exit: 1}, {exit: 7}}}
	st := runStep("s", model.RunStep{Image: image("alpine:3")})
	st.Retry = &model.Retry{Attempts: 2}
	if _, err := run(t, newRunner(t, Deps{Engine: eng}), request(st)); err == nil || err.Error() != "exit code 7" {
		t.Errorf("got %v", err)
	}

	eng = &fakeEngine{script: []play{{gate: make(chan struct{})}, {}}}
	st.Timeout = dur(30 * time.Millisecond)
	if _, err := run(t, newRunner(t, Deps{Engine: eng}), request(st)); err != nil || len(eng.containers()) != 2 {
		t.Errorf("a timeout is a failure that is tried again: %v, %d attempts", err, len(eng.containers()))
	}

	// No policy, or one attempt: one try.
	eng = &fakeEngine{script: []play{{exit: 1}, {}}}
	st = runStep("s", model.RunStep{Image: image("alpine:3")})
	st.Retry = &model.Retry{Attempts: 1}
	if _, err := run(t, newRunner(t, Deps{Engine: eng}), request(st)); err == nil || len(eng.containers()) != 1 {
		t.Errorf("%v %d", err, len(eng.containers()))
	}
}

func TestAContainerThatCannotBeCreatedFails(t *testing.T) {
	eng := &fakeEngine{script: []play{{createErr: errBoom}}}
	_, err := run(t, newRunner(t, Deps{Engine: eng}), request(runStep("s", model.RunStep{Image: image("alpine:3")})))
	if !errors.Is(err, errBoom) {
		t.Errorf("got %v", err)
	}
}

func TestABackupStepBacksUpTheDatabaseOfTheSameProjectAndEnvironment(t *testing.T) {
	b := &fakeBackups{lines: []string{"dumped"}}
	r := newRunner(t, Deps{Engine: &fakeEngine{}, Backups: b})
	st := model.Step{Name: "backup", Action: model.Action{Backup: "db"}}
	out, err := run(t, r, request(st))
	if err != nil || len(b.dbs) != 1 || b.dbs[0] != (model.Ref{Project: "shop", Service: "db", Env: "staging"}) {
		t.Fatalf("%v %v", err, b.dbs)
	}
	mustContain(t, out, "dumped")
	b.err = errBoom
	if _, err := run(t, r, request(st)); !errors.Is(err, errBoom) {
		t.Errorf("got %v", err)
	}
	if _, err := run(t, newRunner(t, Deps{Engine: &fakeEngine{}}), request(st)); err == nil || !strings.Contains(err.Error(), "no database service") {
		t.Errorf("got %v", err)
	}
}

func TestAStepWithoutAnActionFails(t *testing.T) {
	if _, err := run(t, newRunner(t, Deps{Engine: &fakeEngine{}}), request(model.Step{Name: "x"})); err == nil {
		t.Error("a step does something")
	}
}

func TestSplitImage(t *testing.T) {
	for in, want := range map[string][3]string{
		"oven/bun:1-alpine":          {"oven/bun", "1-alpine", ":"},
		"localhost:5000/team/app:v1": {"localhost:5000/team/app", "v1", ":"},
		"localhost:5000/team/app":    {"localhost:5000/team/app", "latest", ":"},
		"node:22-bookworm-slim":      {"node", "22-bookworm-slim", ":"},
		"alpine":                     {"alpine", "latest", ":"},
		"ghcr.io/o/r@sha256:ab":      {"ghcr.io/o/r", "sha256:ab", "@"},
	} {
		repo, ref, sep := splitImage(in)
		if repo != want[0] || ref != want[1] || sep != want[2] {
			t.Errorf("splitImage(%q) = %q %q %q", in, repo, ref, sep)
		}
	}
}

func TestAnImageRegistryFailureStopsBeforeAnyContainer(t *testing.T) {
	eng := &fakeEngine{}
	r := newRunner(t, Deps{Engine: eng, Registries: &fakeRegistries{err: errors.New("no credentials")}})
	if _, err := run(t, r, request(runStep("s", model.RunStep{Image: image("ghcr.io/o/x:1")}))); err == nil || !strings.Contains(err.Error(), "no credentials") || len(eng.pulled) != 0 {
		t.Errorf("got %v", err)
	}
}
