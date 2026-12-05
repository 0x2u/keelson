package traffic

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/0x2u/keelson/agent/internal/store"
)

// logFile is an access log being written, as Caddy does: appended to, renamed away, truncated.
type logFile struct {
	t    *testing.T
	path string
}

func newLog(t *testing.T) *logFile {
	return &logFile{t: t, path: filepath.Join(t.TempDir(), "access.log")}
}

func (l *logFile) write(s string) {
	l.t.Helper()
	f, err := os.OpenFile(l.path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		l.t.Fatal(err)
	}
	defer f.Close()
	if _, err := f.WriteString(s); err != nil {
		l.t.Fatal(err)
	}
}

// rotate renames the file the way Caddy's rolling does; the next write creates a new one.
func (l *logFile) rotate(name string) {
	l.t.Helper()
	if err := os.Rename(l.path, filepath.Join(filepath.Dir(l.path), name)); err != nil {
		l.t.Fatal(err)
	}
}

// poll returns the lines one Poll hands out.
func poll(t *testing.T, tl *Tailer) []string {
	t.Helper()
	var got []string
	if err := tl.Poll(func(line []byte) { got = append(got, string(line)) }); err != nil {
		t.Fatal(err)
	}
	return got
}

func expect(t *testing.T, got []string, want ...string) {
	t.Helper()
	if !slices.Equal(got, want) {
		t.Errorf("lines %q, want %q", got, want)
	}
}

func TestTailerHandsOutCompleteLinesOnly(t *testing.T) {
	l := newLog(t)
	tl := NewTailer(l.path, store.TrafficCursor{})
	defer tl.Close()
	expect(t, poll(t, tl)) // the file does not exist yet: nothing, no error
	if tl.Open() {
		t.Error("nothing to hold before the file exists")
	}

	l.write("a\nb\nhal")
	expect(t, poll(t, tl), "a", "b")
	if c := tl.Cursor(); c.Offset != 4 || c.Path != l.path || c.Inode == 0 {
		t.Errorf("the cursor stands after the last complete line: %+v", c)
	}
	l.write("f\n")
	expect(t, poll(t, tl), "half")
	expect(t, poll(t, tl))
}

func TestTailerFollowsARotationWithoutLosingTheLastLinesOfTheOldFile(t *testing.T) {
	l := newLog(t)
	tl := NewTailer(l.path, store.TrafficCursor{})
	defer tl.Close()
	l.write("1\n")
	expect(t, poll(t, tl), "1")

	// Lines written just before the rename, then the new file.
	l.write("2\n")
	l.rotate("access-2026-12-05T10-00-00.000.log")
	expect(t, poll(t, tl), "2") // renamed, no new file yet: the old one is still read
	l.write("3\n")
	expect(t, poll(t, tl), "3")
	l.write("4\n")
	expect(t, poll(t, tl), "4")
}

func TestTailerRereadsAFileTruncatedInPlace(t *testing.T) {
	l := newLog(t)
	tl := NewTailer(l.path, store.TrafficCursor{})
	defer tl.Close()
	l.write("long line one\n")
	expect(t, poll(t, tl), "long line one")
	if err := os.Truncate(l.path, 0); err != nil {
		t.Fatal(err)
	}
	l.write("x\n")
	expect(t, poll(t, tl), "x")
}

func TestTailerResumesFromItsCursorAfterARestart(t *testing.T) {
	l := newLog(t)
	first := NewTailer(l.path, store.TrafficCursor{})
	l.write("1\n2\n")
	expect(t, poll(t, first), "1", "2")
	cur := first.Cursor()
	first.Close()

	// The agent was down while more lines were written: the next one starts where the last one stopped.
	l.write("3\n")
	next := NewTailer(l.path, cur)
	defer next.Close()
	expect(t, poll(t, next), "3")

	// A cursor about another file is not used: the file is read from its start.
	other := NewTailer(l.path, store.TrafficCursor{Path: "/elsewhere.log", Inode: cur.Inode, Offset: 2})
	defer other.Close()
	expect(t, poll(t, other), "1", "2", "3")
}

func TestTailerFinishesTheRotatedFileItWasInWhenTheAgentStopped(t *testing.T) {
	l := newLog(t)
	first := NewTailer(l.path, store.TrafficCursor{})
	l.write("1\n")
	expect(t, poll(t, first), "1")
	cur := first.Cursor()
	first.Close()

	// While the agent was down: a line, a rotation, lines in the new file.
	l.write("2\n")
	l.rotate("access-2026-12-05T10-00-00.000.log")
	l.write("3\n")
	next := NewTailer(l.path, cur)
	defer next.Close()
	expect(t, poll(t, next), "2", "3")

	// Compressed already: what was left of it is lost, the new file is read whole and nothing is counted twice.
	cur = next.Cursor()
	next.Close()
	l.write("4\n")
	l.rotate("access-2026-12-05T11-00-00.000.log")
	if err := os.Rename(filepath.Join(filepath.Dir(l.path), "access-2026-12-05T11-00-00.000.log"), filepath.Join(filepath.Dir(l.path), "access-2026-12-05T11-00-00.000.log.gz")); err != nil {
		t.Fatal(err)
	}
	l.write("5\n")
	last := NewTailer(l.path, cur)
	defer last.Close()
	expect(t, poll(t, last), "5")
}

func TestTailerSkipsALineLongerThanItReads(t *testing.T) {
	l := newLog(t)
	tl := NewTailer(l.path, store.TrafficCursor{})
	defer tl.Close()
	l.write("a\n" + strings.Repeat("x", maxLine+10) + "\nb\n")
	expect(t, poll(t, tl), "a", "b")
}
