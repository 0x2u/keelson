package docker

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"slices"
	"strings"
	"testing"
)

// An image update and a rollback run "repository:tag@sha256:…": the engine must take that name, keep it as the
// container's image, and still know the image by its digest. It only runs when KEELSON_DOCKER_TEST is set.
func TestRealAContainerByTagAndDigestKeepsItsName(t *testing.T) {
	if os.Getenv("KEELSON_DOCKER_TEST") == "" {
		t.Skip("set KEELSON_DOCKER_TEST=1 to run against a real Docker engine")
	}
	const image = "nginx:alpine"
	a := NewAdmin("/var/run/docker.sock")
	ctx := context.Background()
	digests, err := a.ImageRepoDigests(ctx, image)
	if err != nil || len(digests) == 0 {
		t.Fatalf("digests of %s: %v %v", image, digests, err)
	}
	_, digest, _ := strings.Cut(digests[0], "@")
	version := image + "@" + digest

	got, err := a.ImageRepoDigests(ctx, version)
	if err != nil || !slices.Contains(got, "nginx@"+digest) {
		t.Fatalf("digests of %s: %v %v", version, got, err)
	}
	name := fmt.Sprintf("kv-ref-%d", os.Getpid())
	if _, err := a.Create(ctx, ContainerSpec{Name: name, Image: version, RestartPolicy: "no", StopTimeout: 1}); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { exec.Command("docker", "rm", "-f", "-v", name).Run() })
	det, err := a.Inspect(ctx, name)
	if err != nil || det.Image != version {
		t.Fatalf("the container's image is %+v, %v", det, err)
	}
}
