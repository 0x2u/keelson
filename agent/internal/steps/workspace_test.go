package steps

import (
	"archive/tar"
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/0x2u/keelson/agent/internal/build"
)

type entry struct {
	name, body, link string
	typ              byte
}

func tarOf(t *testing.T, entries ...entry) *bytes.Reader {
	t.Helper()
	var buf bytes.Buffer
	tw := tar.NewWriter(&buf)
	for _, e := range entries {
		typ := e.typ
		if typ == 0 {
			typ = tar.TypeReg
		}
		h := &tar.Header{Name: e.name, Typeflag: typ, Mode: 0o644, Linkname: e.link}
		if typ == tar.TypeReg {
			h.Size = int64(len(e.body))
		}
		if typ == tar.TypeDir {
			h.Mode = 0o755
		}
		if err := tw.WriteHeader(h); err != nil {
			t.Fatal(err)
		}
		if typ == tar.TypeReg {
			tw.Write([]byte(e.body))
		}
	}
	tw.Close()
	return bytes.NewReader(buf.Bytes())
}

func TestUntarWritesFilesAndRefusesWhatCouldEscape(t *testing.T) {
	dir := t.TempDir()
	err := untar(tarOf(t, entry{name: "src/", typ: tar.TypeDir}, entry{name: "src/a.js", body: "a"}, entry{name: "b.txt", body: "b"}, entry{name: "src/ln", typ: tar.TypeSymlink, link: "a.js"}), dir)
	if err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(filepath.Join(dir, "src", "a.js")); string(b) != "a" {
		t.Errorf("a file is unpacked: %q", b)
	}
	if b, _ := os.ReadFile(filepath.Join(dir, "src", "ln")); string(b) != "a" {
		t.Errorf("a symlink inside the tree is kept: %q", b)
	}

	outside := t.TempDir()
	for name, entries := range map[string][]entry{
		"dotdot":        {{name: "../evil", body: "x"}},
		"absolute":      {{name: "/etc/evil", body: "x"}},
		"below symlink": {{name: "d", typ: tar.TypeSymlink, link: outside}, {name: "d/evil", body: "x"}},
		"link out":      {{name: "l", typ: tar.TypeSymlink, link: "../../x"}},
		"hard link out": {{name: "h", typ: tar.TypeLink, link: "../../etc/passwd"}},
		"device":        {{name: "dev", typ: tar.TypeChar}},
		"existing file": {{name: "same", body: "1"}, {name: "same", body: "2"}},
	} {
		if err := untar(tarOf(t, entries...), t.TempDir()); err == nil {
			t.Errorf("%s must be refused", name)
		}
	}
	if left, _ := os.ReadDir(outside); len(left) != 0 {
		t.Errorf("nothing is written outside the workspace: %v", left)
	}
}

func TestCopyTreeSkipsGitAndRefusesALinkThatLeaves(t *testing.T) {
	src, dst := t.TempDir(), t.TempDir()
	os.MkdirAll(filepath.Join(src, ".git", "objects"), 0o755)
	os.WriteFile(filepath.Join(src, ".git", "HEAD"), []byte("x"), 0o644)
	os.MkdirAll(filepath.Join(src, "a"), 0o755)
	os.WriteFile(filepath.Join(src, "a", "f.txt"), []byte("f"), 0o600)
	os.Symlink("f.txt", filepath.Join(src, "a", "ok"))
	if err := copyTree(src, dst, 1<<20); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dst, ".git")); err == nil {
		t.Error(".git is not copied")
	}
	if b, _ := os.ReadFile(filepath.Join(dst, "a", "ok")); string(b) != "f" {
		t.Errorf("an inside link is kept: %q", b)
	}
	if err := copyTree(src, t.TempDir(), 0); err == nil || !strings.Contains(err.Error(), "larger than") {
		t.Errorf("the size bound applies: %v", err)
	}
	os.Symlink("../../etc/passwd", filepath.Join(src, "a", "bad"))
	if err := copyTree(src, t.TempDir(), 1<<20); err == nil || !strings.Contains(err.Error(), "outside the tree") {
		t.Errorf("a link that leaves the tree is refused: %v", err)
	}
}

func TestCreateMakesAWorkspaceFromACheckoutAndRemoveDeletesIt(t *testing.T) {
	src := t.TempDir()
	os.WriteFile(filepath.Join(src, "main.go"), []byte("package main"), 0o644)
	os.MkdirAll(filepath.Join(src, ".git"), 0o755)
	data := t.TempDir()
	ws := NewWorkspaces(data)
	dir, err := ws.Create(context.Background(), "d1", WorkspaceSource{Dir: src})
	if err != nil {
		t.Fatal(err)
	}
	if dir != filepath.Join(data, "workspaces", "d1") || !filepath.IsAbs(dir) {
		t.Errorf("dir %s", dir)
	}
	if b, _ := os.ReadFile(filepath.Join(dir, "main.go")); string(b) != "package main" {
		t.Errorf("content %q", b)
	}
	if _, err := os.Stat(filepath.Join(dir, ".git")); err == nil {
		t.Error("no .git in a workspace")
	}
	if fi, _ := os.Stat(filepath.Join(data, "workspaces")); fi.Mode().Perm() != 0o700 {
		t.Errorf("the workspaces directory is private: %v", fi.Mode())
	}
	if _, err := ws.Create(context.Background(), "d1", WorkspaceSource{Dir: src}); err == nil {
		t.Error("a workspace id is used once")
	}
	if err := ws.Remove("d1"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(dir); err == nil {
		t.Error("the workspace is removed")
	}
	if err := ws.Remove("d1"); err != nil {
		t.Errorf("removing what is not there is fine: %v", err)
	}
}

func TestCreateRefusesBadIDsAndSourcesAndLeavesNothingBehind(t *testing.T) {
	data := t.TempDir()
	ws := NewWorkspaces(data)
	ctx := context.Background()
	for _, id := range []string{"", "..", "a/b", ".hidden", "../x"} {
		if _, err := ws.Create(ctx, id, WorkspaceSource{Dir: t.TempDir()}); err == nil {
			t.Errorf("%q is not an id", id)
		}
		if err := ws.Remove(id); err == nil {
			t.Errorf("%q cannot be removed", id)
		}
	}
	if _, err := ws.Create(ctx, "d1", WorkspaceSource{}); err == nil || !strings.Contains(err.Error(), "no source") {
		t.Errorf("got %v", err)
	}
	for _, url := range []string{"http://api.github.com/x", "https://evil.example/x", "https://api.github.com@evil.example/x"} {
		if _, err := ws.Create(ctx, "d1", WorkspaceSource{Archive: build.Source{URL: url, Token: "t"}}); !errors.Is(err, build.ErrSourceHost) {
			t.Errorf("%s: %v", url, err)
		}
	}
	if _, err := ws.Create(ctx, "d1", WorkspaceSource{Archive: build.Source{URL: "https://ghe.example/x", Token: "a b"}, Hosts: []string{"ghe.example"}}); !errors.Is(err, build.ErrSourceToken) {
		t.Errorf("got %v", err)
	}
	if left, _ := os.ReadDir(filepath.Join(data, "workspaces")); len(left) != 0 {
		t.Errorf("a refused source leaves nothing: %v", left)
	}

	// A checkout that cannot be copied leaves nothing either.
	src := t.TempDir()
	os.Symlink("/etc/passwd", filepath.Join(src, "bad"))
	if _, err := ws.Create(ctx, "d2", WorkspaceSource{Dir: src}); err == nil {
		t.Error("a link that leaves the tree is refused")
	}
	if left, _ := os.ReadDir(filepath.Join(data, "workspaces")); len(left) != 0 {
		t.Errorf("a failed copy leaves nothing: %v", left)
	}
}

func TestPurgeRemovesEveryWorkspace(t *testing.T) {
	ws := NewWorkspaces(t.TempDir())
	for _, id := range []string{"a", "b"} {
		if _, err := ws.Create(context.Background(), id, WorkspaceSource{Dir: t.TempDir()}); err != nil {
			t.Fatal(err)
		}
	}
	if err := ws.Purge(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(ws.root); err == nil {
		t.Error("purged")
	}
	if err := ws.Purge(); err != nil {
		t.Errorf("purging nothing is fine: %v", err)
	}
}
