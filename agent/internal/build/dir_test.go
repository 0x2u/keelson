package build

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/0x2u/keelson/agent/internal/docker"
)

func writeTree(t *testing.T, root string, files map[string]string) {
	t.Helper()
	for name, data := range files {
		p := filepath.Join(root, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(data), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

func TestBuildFromAWorkspaceDirectoryDownloadsNothing(t *testing.T) {
	s := newSite(t, serveArchive(nil))
	dir := t.TempDir()
	writeTree(t, dir, map[string]string{"Dockerfile": "FROM scratch\n", "app.txt": "hello", "web/index.html": "<html>"})
	eng := &fakeEngine{}
	req := request(testConfig())
	req.Dir = dir
	req.Source = Source{} // a build from a workspace has no source to validate
	var rec recorder
	ref, err := newBuilder(eng, s).Build(context.Background(), req, rec.emit)
	if err != nil {
		t.Fatalf("%v\n%s", err, rec.all())
	}
	if ref != "ghcr.io/o/shop:"+testSHA || len(s.requests()) != 0 {
		t.Errorf("ref %q, requests %+v", ref, s.requests())
	}
	got := readContext(t, eng.raw)
	if !slices.Equal(got.names, []string{"Dockerfile", "app.txt", "web/", "web/index.html"}) {
		t.Errorf("context: %v", got.names)
	}
	if got.files["app.txt"] != "hello" {
		t.Errorf("context: %+v", got.files)
	}
	if strings.Contains(rec.all(), "downloading") {
		t.Errorf("events:\n%s", rec.all())
	}
}

func TestBuildFromAWorkspaceUsesTheContextSubdirectoryAndTheSameRules(t *testing.T) {
	dir := t.TempDir()
	writeTree(t, dir, map[string]string{"server/Dockerfile": "FROM scratch\n", "server/main.go": "x", "README.md": "outside"})
	eng := &fakeEngine{}
	cfg := testConfig()
	cfg.Context = "server"
	req := request(cfg)
	req.Dir = dir
	if _, err := newBuilder(eng, nil).Build(context.Background(), req, (&recorder{}).emit); err != nil {
		t.Fatal(err)
	}
	if got := readContext(t, eng.raw); got.files["main.go"] != "x" || got.files["README.md"] != "" {
		t.Errorf("context: %v", got.names)
	}

	// No Dockerfile in the context.
	cfg.Context = "."
	req = request(cfg)
	req.Dir = dir
	if _, err := newBuilder(&fakeEngine{}, nil).Build(context.Background(), req, (&recorder{}).emit); !errors.Is(err, ErrArchive) || !strings.Contains(err.Error(), "Dockerfile") {
		t.Errorf("got %v", err)
	}

	// A symlink a step left that leaves the workspace is refused, and is the reported cause.
	writeTree(t, dir, map[string]string{"Dockerfile": "FROM scratch\n"})
	if err := os.Symlink("/etc/shadow", filepath.Join(dir, "leak")); err != nil {
		t.Fatal(err)
	}
	if _, err := newBuilder(&fakeEngine{}, nil).Build(context.Background(), req, (&recorder{}).emit); !errors.Is(err, ErrArchive) || !strings.Contains(err.Error(), "absolute path") {
		t.Errorf("got %v", err)
	}
}

func TestBuildFromAWorkspaceHonoursTheSizeBound(t *testing.T) {
	dir := t.TempDir()
	writeTree(t, dir, map[string]string{"Dockerfile": "FROM scratch\n", "big": strings.Repeat("x", 100<<10)})
	cfg := testConfig()
	cfg.MaxSource = size(1 << 10) // 8 KiB unpacked
	req := request(cfg)
	req.Dir = dir
	if _, err := newBuilder(&fakeEngine{}, nil).Build(context.Background(), req, (&recorder{}).emit); !errors.Is(err, ErrArchive) || !strings.Contains(err.Error(), "add up to more than") {
		t.Errorf("got %v", err)
	}
}

func TestBuildDirTagsAndScrubsAndTakesADockerfileOfASubdirectory(t *testing.T) {
	dir := t.TempDir()
	writeTree(t, dir, map[string]string{"ci/Dockerfile": "FROM scratch\n", "tools/release.sh": "#!/bin/sh\n"})
	eng := &fakeEngine{lines: []string{"the key is s3cr3t-value-1 ok"}}
	var rec recorder
	err := newBuilder(eng, nil).BuildDir(context.Background(), DirRequest{
		Tag: "keelson-step/shop-web:d1-ab", Dir: dir, Dockerfile: "ci/Dockerfile", Args: map[string]string{"KEY": "s3cr3t-value-1"},
		Labels: map[string]string{"keelson.managed": "true"}, MemoryBytes: 1 << 30, CPUs: 2, Network: "host",
	}, rec.emit)
	if err != nil {
		t.Fatalf("%v\n%s", err, rec.all())
	}
	o := eng.opts[0]
	if o.Tag != "keelson-step/shop-web:d1-ab" || o.Dockerfile != "ci/Dockerfile" || o.MemoryBytes != 1<<30 || o.CPUs != 2 || o.Network != "host" || o.Labels["keelson.managed"] != "true" {
		t.Errorf("options: %+v", o)
	}
	got := readContext(t, eng.raw)
	if got.files["ci/Dockerfile"] != "FROM scratch\n" || got.files["tools/release.sh"] == "" {
		t.Errorf("context: %v", got.names)
	}
	if strings.Contains(rec.all(), "s3cr3t-value-1") || !strings.Contains(rec.all(), "the key is [redacted] ok") {
		t.Errorf("events:\n%s", rec.all())
	}
}

func TestBuildDirFailures(t *testing.T) {
	dir := t.TempDir()
	writeTree(t, dir, map[string]string{"Dockerfile": "FROM scratch\n"})
	b := newBuilder(&fakeEngine{err: &docker.BuildError{Message: "no good s3cr3t-value-1"}}, nil)
	req := DirRequest{Tag: "x:y", Dir: dir, Dockerfile: "Dockerfile", Args: map[string]string{"K": "s3cr3t-value-1"}}
	err := b.BuildDir(context.Background(), req, (&recorder{}).emit)
	if err == nil || !strings.Contains(err.Error(), "build failed: no good [redacted]") {
		t.Errorf("an engine failure, scrubbed: %v", err)
	}
	req.Dockerfile = "missing"
	if err := b.BuildDir(context.Background(), req, (&recorder{}).emit); err == nil || !strings.Contains(err.Error(), "missing is not in the build context") {
		t.Errorf("got %v", err)
	}
	req.Dockerfile = "Dockerfile"
	if err := os.Symlink("../outside", filepath.Join(dir, "up")); err != nil {
		t.Fatal(err)
	}
	if err := b.BuildDir(context.Background(), req, (&recorder{}).emit); !errors.Is(err, ErrArchive) || !strings.Contains(err.Error(), "outside the build context") {
		t.Errorf("got %v", err)
	}
}
