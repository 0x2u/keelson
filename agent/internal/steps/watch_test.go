package steps

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func writeTree(t *testing.T, root string, files map[string]string) {
	t.Helper()
	for name, body := range files {
		p := filepath.Join(root, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

func stamp(t *testing.T, dir string, globs ...string) string {
	t.Helper()
	s, err := Stamp(dir, globs)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func TestStampChangesWithWhatIsPublishedOnly(t *testing.T) {
	src := t.TempDir()
	writeTree(t, src, map[string]string{"a.xpi": "one", "notes.txt": "x", ".git/HEAD": "ref: main"})
	s1 := stamp(t, src, "*.xpi")

	// A file the globs do not take, and the .git directory, change nothing.
	writeTree(t, src, map[string]string{"notes.txt": "y", ".git/HEAD": "ref: other"})
	if s := stamp(t, src, "*.xpi"); s != s1 {
		t.Fatal("a file outside the globs changed the stamp")
	}
	if s := stamp(t, src, "**"); s == "" {
		t.Fatal("no stamp")
	}
	files, err := selectFiles(src, []string{"**"})
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range files {
		if f.src == ".git/HEAD" {
			t.Fatal("the .git directory is selected")
		}
	}

	// Rewritten with the same size: the modification time tells.
	writeTree(t, src, map[string]string{"a.xpi": "two"})
	later := time.Now().Add(time.Hour)
	if err := os.Chtimes(filepath.Join(src, "a.xpi"), later, later); err != nil {
		t.Fatal(err)
	}
	s2 := stamp(t, src, "*.xpi")
	if s2 == s1 {
		t.Fatal("a rewritten file kept the stamp")
	}
	writeTree(t, src, map[string]string{"b.xpi": "new"})
	if s := stamp(t, src, "*.xpi"); s == s2 {
		t.Fatal("a new file kept the stamp")
	}
}

func TestSamePublishedComparesPathsAndBytes(t *testing.T) {
	src, versions := t.TempDir(), t.TempDir()
	writeTree(t, src, map[string]string{"dist/a.xpi": "aaaa", "dist/sub/b.json": "{}", "README": "not published"})
	globs := []string{"dist/**"}
	if err := PublishVersion(src, globs, versions, "v1"); err != nil {
		t.Fatal(err)
	}
	published := filepath.Join(versions, "v1")
	same := func() bool {
		t.Helper()
		ok, err := SamePublished(src, globs, published)
		if err != nil {
			t.Fatal(err)
		}
		return ok
	}
	if !same() {
		t.Fatal("a fresh publication differs from its source")
	}
	writeTree(t, src, map[string]string{"README": "changed"})
	if !same() {
		t.Fatal("a file outside the globs made a difference")
	}
	writeTree(t, src, map[string]string{"dist/a.xpi": "aaab"})
	if same() {
		t.Fatal("same size, other bytes: not seen")
	}
	writeTree(t, src, map[string]string{"dist/a.xpi": "aaaa", "dist/c.xpi": "c"})
	if same() {
		t.Fatal("a new file: not seen")
	}
	if err := os.Remove(filepath.Join(src, "dist", "c.xpi")); err != nil {
		t.Fatal(err)
	}
	if !same() {
		t.Fatal("back to what was published, still different")
	}
	if err := os.Remove(filepath.Join(src, "dist", "sub", "b.json")); err != nil {
		t.Fatal(err)
	}
	if same() {
		t.Fatal("a removed file: not seen")
	}
}
