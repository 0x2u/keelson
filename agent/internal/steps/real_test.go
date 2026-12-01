package steps

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/build"
	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
)

// TestRealStepsBuildAnImageRunItAsTheAgentAndKeepSecretsOutOfTheLog runs steps against a real Docker engine: an image built
// from the workspace (alpine, already on the host) through the shared build queue, a step that runs that image as the agent's
// uid with a secret and writes a file into the mounted workspace. It proves what the fakes cannot: the bind mount, the
// working directory, the uid that owns what the container wrote, the secret reaching the process and not the log, and the
// caps being accepted by the engine. It only runs when KEELSON_DOCKER_TEST is set, like the other real-engine tests.
func TestRealStepsBuildAnImageRunItAsTheAgentAndKeepSecretsOutOfTheLog(t *testing.T) {
	if os.Getenv("KEELSON_DOCKER_TEST") == "" {
		t.Skip("set KEELSON_DOCKER_TEST=1 to run against a real Docker engine")
	}
	sock := "/var/run/docker.sock"
	if h := os.Getenv("DOCKER_HOST"); strings.HasPrefix(h, "unix://") {
		sock = strings.TrimPrefix(h, "unix://")
	}
	eng := docker.NewAdmin(sock)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	if err := eng.Ping(ctx); err != nil {
		t.Skipf("the Docker engine does not answer: %v", err)
	}
	if imgs, _ := eng.ListImages(ctx, "alpine"); len(imgs) == 0 {
		t.Skip("no local alpine image to build from (the test never pulls)")
	}

	ws := t.TempDir()
	if err := os.MkdirAll(filepath.Join(ws, "ci", "out"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(ws, "ci", "Dockerfile"), []byte("FROM alpine\nRUN echo ok > /etc/ci-image\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	r := New(Deps{Engine: eng, Builder: build.NewBuilder(eng, 1, 1)})
	ref := model.Ref{Project: "realtest", Service: "web", Env: "production"}
	const deployment = "realtest1"
	t.Cleanup(func() { r.Cleanup(context.Background(), ref, deployment, "ci-image") })

	var out bytes.Buffer
	req := Request{Ref: ref, Deployment: deployment, Workspace: ws}
	req.Step = runStep("ci-image", model.RunStep{Image: model.ImageRef{Build: "ci/Dockerfile"}, Command: []string{"true"}})
	if err := r.Run(ctx, req, &out); err != nil {
		t.Fatalf("build and run: %v\n%s", err, out.String())
	}

	out.Reset()
	req.Produced = map[string]string{"ci-image": BuiltImage(ref, deployment, "ci-image")}
	req.Env = map[string]string{"TOKEN": "real-secret-value-123"}
	mem, cpus := model.Size(64<<20), 0.5
	req.Step = runStep("make", model.RunStep{
		Use:     "ci-image",
		Dir:     "ci",
		Command: []string{"sh", "-c", "pwd > out/where.txt; id -u > out/uid.txt; echo key=$TOKEN; cat /etc/ci-image > out/image.txt; echo $KEELSON_PROJECT > out/project.txt"},
	})
	req.Step.Memory, req.Step.CPUs = &mem, &cpus
	if err := r.Run(ctx, req, &out); err != nil {
		t.Fatalf("run: %v\n%s", err, out.String())
	}
	if strings.Contains(out.String(), "real-secret-value-123") || !strings.Contains(out.String(), "key=[redacted]") {
		t.Errorf("the secret reached the process and not the log:\n%s", out.String())
	}
	read := func(name string) string {
		b, err := os.ReadFile(filepath.Join(ws, "ci", "out", name))
		if err != nil {
			t.Fatal(err)
		}
		return strings.TrimSpace(string(b))
	}
	if read("where.txt") != "/workspace/ci" || read("uid.txt") != strconv.Itoa(os.Getuid()) || read("image.txt") != "ok" || read("project.txt") != "realtest" {
		t.Errorf("where %q uid %q image %q project %q", read("where.txt"), read("uid.txt"), read("image.txt"), read("project.txt"))
	}
	fi, err := os.Stat(filepath.Join(ws, "ci", "out", "uid.txt"))
	if err != nil {
		t.Fatal(err)
	}
	if owner, ok := fileOwner(fi); ok && owner != os.Getuid() {
		t.Errorf("what the container wrote belongs to uid %d, not the agent's", owner)
	}
}
