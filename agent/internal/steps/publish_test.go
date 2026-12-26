package steps

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

func tree(t *testing.T, root string, files ...string) {
	t.Helper()
	for _, f := range files {
		p := filepath.Join(root, filepath.FromSlash(f))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(f), 0o600); err != nil {
			t.Fatal(err)
		}
	}
}

func destinations(files []pubFile) string {
	var got []string
	for _, f := range files {
		got = append(got, f.dest)
	}
	return strings.Join(got, ",")
}

func TestGlobMatchStarStaysInADirectoryAndDoubleStarCrosses(t *testing.T) {
	cases := []struct {
		glob, file string
		want       bool
	}{
		{"dist/*", "dist/a.xpi", true},
		{"dist/*", "dist/sub/a.xpi", false},
		{"dist/*", "dist", false},
		{"dist/*.xpi", "dist/a.xpi", true},
		{"dist/*.xpi", "dist/a.zip", false},
		{"site/**", "site/index.html", true},
		{"site/**", "site/css/s.css", true},
		{"site/**", "site", false},
		{"site/**", "other/site/x", false},
		{"**/*.md", "README.md", true},
		{"**/*.md", "a/b/c/README.md", true},
		{"**/*.md", "a/b/c/README.txt", false},
		{"a/**/z", "a/z", true},
		{"a/**/z", "a/b/c/z", true},
		{"a/**/z", "a/b/c/y", false},
		{"src/icons/icon.svg", "src/icons/icon.svg", true},
		{"src/icons/icon.svg", "src/icons/icon.png", false},
		{"*.html", "index.html", true},
		{"*.html", "site/index.html", false},
		{"a*b*c", "aXXbYYc", true},
		{"a*b*c", "aXXbYY", false},
		{"*", ".hidden", true},
	}
	for _, c := range cases {
		if got := GlobMatch(c.glob, c.file); got != c.want {
			t.Errorf("GlobMatch(%q, %q) = %v, want %v", c.glob, c.file, got, c.want)
		}
	}
}

func TestSelectFilesPublishesRelativeToTheGlobsLiteralDirectory(t *testing.T) {
	ws := t.TempDir()
	tree(t, ws, "dist/a.xpi", "dist/updates.json", "dist/sub/deep.txt", "site/index.html", "site/css/s.css", "other/x",
		"node_modules/deep/pkg/index.js")
	files, err := selectFiles(ws, []string{"dist/*", "site/**", "dist/*.xpi"})
	if err != nil {
		t.Fatal(err)
	}
	if want := "a.xpi,css/s.css,index.html,updates.json"; destinations(files) != want {
		t.Errorf("destinations %s, want %s (dist/* is flat, site/** keeps its directories, a file picked twice is published once, dist/sub is not matched by dist/*)", destinations(files), want)
	}
	for glob, base := range map[string]string{"dist/*": "dist", "site/**": "site", "a/b/c.txt": "a/b", "*.md": "", "a/*/c": "a"} {
		if globBase(glob) != base {
			t.Errorf("globBase(%q) = %q, want %q", glob, globBase(glob), base)
		}
	}
}

func TestSelectFilesRefusesGlobsThatLeaveTheWorkspaceAndCollidingDestinations(t *testing.T) {
	ws := t.TempDir()
	tree(t, ws, "a/x.txt", "b/x.txt", "ok.txt")
	for _, g := range []string{"../*", "a/../../x", "/etc/passwd", "", "a/../*"} {
		if _, err := selectFiles(ws, []string{g}); err == nil || !strings.Contains(err.Error(), "workspace") {
			t.Errorf("%q: %v", g, err)
		}
	}
	if _, err := selectFiles(ws, []string{"a/*", "b/*"}); err == nil || !strings.Contains(err.Error(), "both be published as x.txt") {
		t.Errorf("two files for one destination: %v", err)
	}
	if _, err := selectFiles(ws, []string{"nothing/*"}); err == nil || !strings.Contains(err.Error(), "no file of the workspace matches nothing/*") {
		t.Errorf("no match: %v", err)
	}
}

func TestSelectFilesNeverFollowsOrPublishesSymlinks(t *testing.T) {
	ws, secret := t.TempDir(), t.TempDir()
	tree(t, ws, "dist/real.txt")
	tree(t, secret, "passwd")
	os.Symlink(filepath.Join(secret, "passwd"), filepath.Join(ws, "dist", "link.txt"))
	os.Symlink(secret, filepath.Join(ws, "dist", "linkdir"))
	files, err := selectFiles(ws, []string{"dist/**"})
	if err != nil {
		t.Fatal(err)
	}
	if destinations(files) != "real.txt" {
		t.Errorf("published %s", destinations(files))
	}
}

func TestPublishFileReplacesAFileWithoutEverShowingAHalfOne(t *testing.T) {
	dir := t.TempDir()
	dst := filepath.Join(dir, "sub", "f.json")
	src := filepath.Join(t.TempDir(), "f.json")
	os.WriteFile(src, []byte(`{"v":2}`), 0o600)
	os.MkdirAll(filepath.Dir(dst), 0o755)
	os.WriteFile(dst, []byte(`{"v":1}`), 0o644)
	if err := publishFile(src, dst); err != nil {
		t.Fatal(err)
	}
	b, _ := os.ReadFile(dst)
	fi, _ := os.Stat(dst)
	if string(b) != `{"v":2}` || fi.Mode().Perm() != 0o644 {
		t.Errorf("replaced, world-readable: %q %v", b, fi.Mode())
	}
	if err := publishFile(filepath.Join(dir, "missing"), filepath.Join(dir, "g")); err == nil {
		t.Error("a missing source fails")
	}
	if left, _ := filepath.Glob(filepath.Join(dir, ".keelson-*")); len(left) > 0 {
		t.Errorf("a failed publish leaves no temporary file: %v", left)
	}
	if _, err := os.Stat(filepath.Join(dir, "g")); err == nil {
		t.Error("a failed publish writes nothing")
	}
	// A file that became a link after the selection is not followed.
	secret := filepath.Join(t.TempDir(), "secret")
	os.WriteFile(secret, []byte("s"), 0o600)
	link := filepath.Join(t.TempDir(), "l")
	os.Symlink(secret, link)
	if err := publishFile(link, filepath.Join(dir, "h")); err == nil {
		t.Error("a link is not followed")
	}
}

func TestPublishFilesCopiesIntoAnExistingDirectory(t *testing.T) {
	ws, dest := t.TempDir(), t.TempDir()
	tree(t, ws, "dist/a.xpi", "dist/updates.json")
	os.WriteFile(filepath.Join(dest, "keep.txt"), []byte("kept"), 0o644)
	n, err := PublishFiles(ws, []string{"dist/*"}, dest)
	if err != nil || n != 2 {
		t.Fatalf("%d %v", n, err)
	}
	for _, f := range []string{"a.xpi", "updates.json", "keep.txt"} {
		if _, err := os.Stat(filepath.Join(dest, f)); err != nil {
			t.Errorf("%s: %v", f, err)
		}
	}
}

func listing(t *testing.T, dir string) []string {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	var out []string
	for _, e := range entries {
		out = append(out, e.Name())
	}
	return out
}

func TestPublishVersionWritesAWholeVersionAndNothingElse(t *testing.T) {
	ws, versions := t.TempDir(), filepath.Join(t.TempDir(), "versions")
	tree(t, ws, "out/index.html", "out/css/s.css", "src/icons/icon.svg", "secret.env")
	if err := PublishVersion(ws, []string{"out/**", "src/icons/icon.svg"}, versions, "20261126T100000Z-abc1234"); err != nil {
		t.Fatal(err)
	}
	v := filepath.Join(versions, "20261126T100000Z-abc1234")
	for f, want := range map[string]string{"index.html": "out/index.html", "css/s.css": "out/css/s.css", "icon.svg": "src/icons/icon.svg"} {
		if b, _ := os.ReadFile(filepath.Join(v, f)); string(b) != want {
			t.Errorf("%s = %q", f, b)
		}
	}
	if _, err := os.Stat(filepath.Join(v, "secret.env")); err == nil {
		t.Error("only what the globs select is published")
	}
	if got := listing(t, versions); !slices.Equal(got, []string{"20261126T100000Z-abc1234"}) {
		t.Errorf("the versions directory holds %v: no staging leftover, nothing active yet", got)
	}
	if fi, _ := os.Stat(v); fi.Mode().Perm() != 0o755 {
		t.Errorf("a proxy reads the version: %v", fi.Mode())
	}
	if err := PublishVersion(ws, []string{"out/**"}, versions, "20261126T100000Z-abc1234"); err == nil || !strings.Contains(err.Error(), "already published") {
		t.Errorf("a version is never overwritten: %v", err)
	}
}

func TestAFailedPublishLeavesNoVersionAndNoStaging(t *testing.T) {
	ws, versions := t.TempDir(), t.TempDir()
	tree(t, ws, "out/a")
	if err := PublishVersion(ws, []string{"missing/*"}, versions, "v1"); err == nil {
		t.Fatal("no match fails")
	}
	if err := PublishVersion(ws, []string{"../*"}, versions, "v2"); err == nil {
		t.Fatal("a traversal fails")
	}
	if got := listing(t, versions); len(got) != 0 {
		t.Errorf("left behind: %v", got)
	}
}

func TestVersionIdsCannotEscapeTheVersionsDirectory(t *testing.T) {
	ws, root := t.TempDir(), t.TempDir()
	versions := filepath.Join(root, "versions")
	tree(t, ws, "out/a")
	os.MkdirAll(versions, 0o755)
	for _, v := range []string{"", ".", "..", "../escape", "a/b", "/abs", ".hidden", ".staging-x", "current", "a\x00b", `a\b`} {
		if err := PublishVersion(ws, []string{"out/*"}, versions, v); err == nil {
			t.Errorf("publish %q", v)
		}
		if err := Activate(versions, v); err == nil {
			t.Errorf("activate %q", v)
		}
	}
	// Whatever was tried, nothing was written outside the versions directory.
	if got := listing(t, root); !slices.Equal(got, []string{"versions"}) {
		t.Errorf("root holds %v", got)
	}
	if got := listing(t, versions); len(got) != 0 {
		t.Errorf("versions holds %v", got)
	}
}

func TestActivateSwitchesTheCurrentLinkAtomicallyAndNeverDangles(t *testing.T) {
	ws, versions := t.TempDir(), t.TempDir()
	tree(t, ws, "out/a.txt")
	for _, v := range []string{"v1", "v2"} {
		if err := PublishVersion(ws, []string{"out/*"}, versions, v); err != nil {
			t.Fatal(err)
		}
	}
	if err := Activate(versions, "nope"); err == nil || !strings.Contains(err.Error(), "not published") {
		t.Errorf("only a published version can serve: %v", err)
	}
	if cur, err := Current(versions); err != nil || cur != "" {
		t.Errorf("nothing active yet: %q %v", cur, err)
	}
	if err := Activate(versions, "v1"); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(versions, "current")
	if target, _ := os.Readlink(link); target != "v1" {
		t.Errorf("the link is relative: %q", target)
	}

	// While another goroutine flips between the two versions, a reader always finds a whole version through the link.
	var wg sync.WaitGroup
	stop := make(chan struct{})
	wg.Add(1)
	go func() {
		defer wg.Done()
		for i := 0; ; i++ {
			select {
			case <-stop:
				return
			default:
			}
			if err := Activate(versions, []string{"v1", "v2"}[i%2]); err != nil {
				t.Error(err)
				return
			}
		}
	}()
	for range 2000 {
		b, err := os.ReadFile(filepath.Join(link, "a.txt"))
		if err != nil || string(b) != "out/a.txt" {
			t.Fatalf("the link dangled or the version was not whole: %q %v", b, err)
		}
	}
	close(stop)
	wg.Wait()

	if got := listing(t, versions); !slices.Equal(got, []string{".older-1", "current", "v1", "v2"}) {
		t.Errorf("no temporary link is left: %v", got)
	}
	if cur, err := Current(versions); err != nil || (cur != "v1" && cur != "v2") {
		t.Errorf("%q %v", cur, err)
	}
}

func TestActivateRefusesToReplaceARealDirectoryNamedCurrent(t *testing.T) {
	ws, versions := t.TempDir(), t.TempDir()
	tree(t, ws, "out/a")
	if err := PublishVersion(ws, []string{"out/*"}, versions, "v1"); err != nil {
		t.Fatal(err)
	}
	os.MkdirAll(filepath.Join(versions, "current", "mine"), 0o755)
	if err := Activate(versions, "v1"); err == nil {
		t.Error("a real directory is not ours to replace")
	}
	if _, err := os.Stat(filepath.Join(versions, "current", "mine")); err != nil {
		t.Errorf("it is untouched: %v", err)
	}
	if got := listing(t, versions); !slices.Equal(got, []string{"current", "v1"}) {
		t.Errorf("no temporary link is left: %v", got)
	}
}

func TestCurrentRefusesALinkThatLeavesTheDirectory(t *testing.T) {
	versions := t.TempDir()
	os.Symlink("../elsewhere", filepath.Join(versions, "current"))
	if _, err := Current(versions); err == nil {
		t.Error("a link out of the versions directory is not a version")
	}
}

func publishAll(t *testing.T, versions string, ids ...string) {
	t.Helper()
	ws := t.TempDir()
	tree(t, ws, "out/a")
	for _, v := range ids {
		if err := PublishVersion(ws, []string{"out/*"}, versions, v); err != nil {
			t.Fatal(err)
		}
	}
}

func TestPreviousIsTheNewestVersionOlderThanTheCurrentOne(t *testing.T) {
	versions := t.TempDir()
	if _, err := Previous(versions); !errors.Is(err, ErrNoPrevious) {
		t.Errorf("nothing active: %v", err)
	}
	publishAll(t, versions, "20261101-aaa", "20261102-bbb", "20261103-ccc", "20261104-ddd")
	if err := Activate(versions, "20261103-ccc"); err != nil {
		t.Fatal(err)
	}
	if p, err := Previous(versions); err != nil || p != "20261102-bbb" {
		t.Errorf("previous %q %v (a newer version than the current is not a rollback target)", p, err)
	}
	if err := Activate(versions, "20261101-aaa"); err != nil {
		t.Fatal(err)
	}
	if _, err := Previous(versions); !errors.Is(err, ErrNoPrevious) {
		t.Errorf("the oldest has no previous: %v", err)
	}
}

func TestPruneKeepsTheNewestTheCurrentAndWhatIsProtected(t *testing.T) {
	versions := t.TempDir()
	publishAll(t, versions, "v1", "v2", "v3", "v4", "v5", "v6")
	if err := Activate(versions, "v2"); err != nil {
		t.Fatal(err)
	}
	os.MkdirAll(filepath.Join(versions, ".staging-crashed", "x"), 0o755)
	os.MkdirAll(filepath.Join(versions, ".link-crashed"), 0o755)
	if err := Prune(versions, 2, "v3"); err != nil {
		t.Fatal(err)
	}
	if got := listing(t, versions); !slices.Equal(got, []string{".older-1", ".older-2", "current", "v2", "v3", "v5", "v6"}) {
		t.Errorf("kept %v, want the 2 newest (v5, v6), the current (v2), the protected (v3), no leftover", got)
	}
	if b, err := os.ReadFile(filepath.Join(versions, "current", "a")); err != nil || string(b) != "out/a" {
		t.Errorf("the link still serves: %q %v", b, err)
	}
	if err := Prune(versions, 0); err != nil {
		t.Fatal(err)
	}
	if got := listing(t, versions); !slices.Equal(got, []string{"current", "v2"}) {
		t.Errorf("kept %v: with nothing to keep only the current stays", got)
	}
	if err := Prune(filepath.Join(versions, "missing"), 2); err != nil {
		t.Errorf("nothing to prune: %v", err)
	}
}

// older is what the older links point at, in order.
func older(versions string) []string {
	var out []string
	for _, link := range OlderLinks(versions) {
		if target, err := os.Readlink(link); err == nil {
			out = append(out, target)
		}
	}
	return out
}

func TestTheVersionsBeforeKeepALinkTheOneThatLeavesFirst(t *testing.T) {
	versions := t.TempDir()
	publishAll(t, versions, "v1", "v2", "v3", "v4", "v5")
	for _, step := range []struct {
		activate string
		want     []string
	}{
		{"v1", []string{"v5", "v4", "v3"}},
		{"v2", []string{"v1", "v5", "v4"}},
		{"v3", []string{"v2", "v5", "v4"}},
		{"v2", []string{"v3", "v5", "v4"}}, // a rollback: the pages of v3 are still open somewhere
		{"v2", []string{"v5", "v4", "v3"}},
	} {
		if err := Activate(versions, step.activate); err != nil {
			t.Fatal(err)
		}
		if got := older(versions); !slices.Equal(got, step.want) {
			t.Errorf("after %s the older links point at %v, want %v", step.activate, got, step.want)
		}
	}
	if err := Prune(versions, 1); err != nil {
		t.Fatal(err)
	}
	if err := Activate(versions, "v5"); err != nil {
		t.Fatal(err)
	}
	if got := older(versions); !slices.Equal(got, []string{"v2"}) {
		t.Errorf("with one other version left: %v", got)
	}
}

func TestAFileANewVersionDoesNotChangeKeepsItsTime(t *testing.T) {
	ws, versions := t.TempDir(), t.TempDir()
	write := func(name, content string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(ws, name), []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	mtime := func(version, name string) time.Time {
		t.Helper()
		fi, err := os.Stat(filepath.Join(versions, version, name))
		if err != nil {
			t.Fatal(err)
		}
		return fi.ModTime()
	}
	write("same.css", strings.Repeat("a", 200_000))
	write("changed.js", "one")
	write("empty", "")
	if err := PublishVersion(ws, []string{"*"}, versions, "v1"); err != nil {
		t.Fatal(err)
	}
	if err := Activate(versions, "v1"); err != nil {
		t.Fatal(err)
	}
	then := time.Now().Add(-time.Hour).Truncate(time.Second).Add(123456789)
	for _, name := range []string{"same.css", "changed.js", "empty"} {
		if err := os.Chtimes(filepath.Join(versions, "v1", name), then, then); err != nil {
			t.Fatal(err)
		}
	}
	write("changed.js", "two") // the same size
	write("new.js", "new")
	if err := PublishVersion(ws, []string{"*"}, versions, "v2"); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"same.css", "empty"} {
		if got := mtime("v2", name); !got.Equal(then) {
			t.Errorf("%s did not change and has a new time: %v, want %v", name, got, then)
		}
	}
	for _, name := range []string{"changed.js", "new.js"} {
		if got := mtime("v2", name); time.Since(got) > time.Minute {
			t.Errorf("%s changed and must have a new time: %v", name, got)
		}
	}
}
