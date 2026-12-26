// Package pastlogs keeps what a container of a service wrote after the container is gone. A deployment replaces the
// container, and the engine deletes its log with it: the agent copies the log to its data directory first, compressed, so
// that what the previous version said can still be read and searched.
//
// One log is two files under <dir>/<project>/<service>/<env>: <id>.log.gz, one line per line of output, and <id>.json, what
// it is. The second is written last, by a rename: a log without it was cut short and is not one.
package pastlogs

import (
	"bufio"
	"cmp"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
)

// What is kept at most. A container the agent creates holds 30 MiB of log on the engine (run.log), which fits; one adopted
// from elsewhere may hold any amount.
const (
	// KeptPerService is how many logs of one service in one environment are kept, whatever their age: the newest.
	KeptPerService = 50
	maxLines       = 200_000
	maxLineBytes   = 8 << 10
	maxBytes       = 64 << 20 // before compression
	// attempts is how many times a log over maxBytes is read again with fewer lines.
	attempts = 4
)

const (
	dataSuffix = ".log.gz"
	metaSuffix = ".json"
	tmpSuffix  = ".tmp"
)

// ErrNotFound is returned for a log that is not kept (any more).
var ErrNotFound = errors.New("no such past log")

// Log says what one kept log is.
type Log struct {
	// ID names the log within its service: when it was kept, in Unix milliseconds.
	ID string `json:"id"`
	// Container is the name the container had, Version the image it ran.
	Container string `json:"container"`
	Version   string `json:"version,omitempty"`
	// Deployment is the deployment that created the container; empty for one adopted in place.
	Deployment string `json:"deployment,omitempty"`
	// KeptAt is when the container was removed, just after.
	KeptAt time.Time `json:"kept_at"`
	// From and To are the times of the first and the last line kept.
	From  time.Time `json:"from,omitzero"`
	To    time.Time `json:"to,omitzero"`
	Lines int       `json:"lines"`
	// Bytes is the size on disk, compressed.
	Bytes int64 `json:"bytes"`
	// Truncated says that the oldest lines, or the end of very long ones, were left out.
	Truncated bool `json:"truncated,omitempty"`
}

// Store keeps the logs under one directory.
type Store struct {
	dir string
	now func() time.Time
}

// New returns a Store that keeps its files under dir, which is created with the first log.
func New(dir string) *Store { return &Store{dir: dir, now: time.Now} }

func (s *Store) dirOf(ref model.Ref) string {
	return filepath.Join(s.dir, ref.Project, ref.Service, ref.Env)
}

// Reader reads the last tail lines of a container's log.
type Reader func(ctx context.Context, tail int, fn func(docker.LogLine) error) error

// Keep copies the log read gives, described by what (its container, version and deployment), and drops the oldest logs of
// the service beyond KeptPerService. A container that wrote nothing leaves nothing. When the log is larger than what is
// kept, its newest lines stay: they say how the container ended.
func (s *Store) Keep(ctx context.Context, ref model.Ref, what Log, read Reader) error {
	if !ref.Valid() {
		return fmt.Errorf("%q is not a service", ref.String())
	}
	dir := s.dirOf(ref)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	f, id, err := s.create(dir)
	if err != nil {
		return err
	}
	tmp := f.Name()
	defer os.Remove(tmp) // gone after the rename
	defer f.Close()

	l := Log{ID: id, Container: what.Container, Version: what.Version, Deployment: what.Deployment, KeptAt: s.now().UTC()}
	cut := false
	for tail, try := maxLines, 1; ; try++ {
		c, err := copyLog(ctx, f, tail, read)
		if err != nil {
			return err
		}
		l.From, l.To, l.Lines, l.Truncated = c.from, c.to, c.lines, cut || c.shortened || c.lines >= tail
		if !c.full || try == attempts {
			l.Truncated = l.Truncated || c.full
			break
		}
		// More than what is kept: again from later on, since the reading goes from the oldest line to the newest.
		cut, tail = true, max(c.lines/2, 1)
		if err := rewind(f); err != nil {
			return err
		}
	}
	if l.Lines == 0 {
		return nil
	}
	fi, err := f.Stat()
	if err != nil {
		return err
	}
	l.Bytes = fi.Size()
	if err := f.Close(); err != nil {
		return err
	}
	meta, err := json.Marshal(l)
	if err != nil {
		return err
	}
	base := filepath.Join(dir, id)
	if err := os.Rename(tmp, base+dataSuffix); err != nil {
		return err
	}
	if err := writeFile(base+metaSuffix, meta); err != nil {
		os.Remove(base + dataSuffix)
		return err
	}
	return s.dropOldest(ref)
}

// create makes the temporary file of a new log, whose id no other log of dir has.
func (s *Store) create(dir string) (*os.File, string, error) {
	for ms := s.now().UnixMilli(); ; ms++ {
		id := strconv.FormatInt(ms, 10)
		if _, err := os.Lstat(filepath.Join(dir, id+metaSuffix)); err == nil {
			continue
		}
		f, err := os.OpenFile(filepath.Join(dir, id+dataSuffix+tmpSuffix), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
		if errors.Is(err, fs.ErrExist) {
			continue
		}
		return f, id, err
	}
}

func rewind(f *os.File) error {
	if err := f.Truncate(0); err != nil {
		return err
	}
	_, err := f.Seek(0, io.SeekStart)
	return err
}

func writeFile(path string, b []byte) error {
	if err := os.WriteFile(path+tmpSuffix, b, 0o600); err != nil {
		return err
	}
	return os.Rename(path+tmpSuffix, path)
}

type copied struct {
	from, to  time.Time
	lines     int
	shortened bool // a line was cut
	full      bool // stopped at maxBytes, before the newest lines
}

// copyLog writes the last tail lines, compressed, to w.
func copyLog(ctx context.Context, w io.Writer, tail int, read Reader) (copied, error) {
	var c copied
	zw := gzip.NewWriter(w)
	bw := bufio.NewWriterSize(zw, 64<<10)
	size := 0
	err := read(ctx, tail, func(l docker.LogLine) error {
		text := l.Line
		if len(text) > maxLineBytes {
			text, c.shortened = clip(text), true
		}
		if size += len(text) + 40; size > maxBytes {
			c.full = true
			return docker.ErrStop
		}
		if !l.Time.IsZero() {
			if c.from.IsZero() {
				c.from = l.Time.UTC()
			}
			c.to = l.Time.UTC()
		}
		c.lines++
		return writeLine(bw, l.Time, l.Stream, text)
	})
	if err != nil && !errors.Is(err, docker.ErrStop) {
		return c, err
	}
	if err := bw.Flush(); err != nil {
		return c, err
	}
	return c, zw.Close()
}

func clip(s string) string {
	s = s[:maxLineBytes]
	for i := 0; i < utf8.UTFMax && !utf8.ValidString(s); i++ {
		s = s[:len(s)-1]
	}
	return s + "…"
}

// writeLine writes one line of a kept log: the time ("-" for none), "e" for stderr or "o", and the text.
func writeLine(w *bufio.Writer, t time.Time, stream, text string) error {
	at := "-"
	if !t.IsZero() {
		at = t.UTC().Format(time.RFC3339Nano)
	}
	s := " o "
	if stream == "stderr" {
		s = " e "
	}
	w.WriteString(at)
	w.WriteString(s)
	w.WriteString(text)
	return w.WriteByte('\n') // the errors of a bufio.Writer stay
}

func parseLine(s string) (docker.LogLine, bool) {
	at, rest, ok := strings.Cut(s, " ")
	if !ok || len(rest) < 2 || rest[1] != ' ' {
		return docker.LogLine{}, false
	}
	l := docker.LogLine{Stream: "stdout", Line: rest[2:]}
	if rest[0] == 'e' {
		l.Stream = "stderr"
	}
	if at != "-" {
		t, err := time.Parse(time.RFC3339Nano, at)
		if err != nil {
			return docker.LogLine{}, false
		}
		l.Time = t
	}
	return l, true
}

// List returns the logs kept of a service, newest first.
func (s *Store) List(ref model.Ref) ([]Log, error) {
	if !ref.Valid() {
		return nil, ErrNotFound
	}
	dir := s.dirOf(ref)
	entries, err := os.ReadDir(dir)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var out []Log
	for _, e := range entries {
		id, ok := strings.CutSuffix(e.Name(), metaSuffix)
		if !ok {
			continue
		}
		l, err := readMeta(dir, id)
		if errors.Is(err, ErrNotFound) {
			continue // pruned meanwhile, or not one of ours
		}
		if err != nil {
			return nil, err
		}
		out = append(out, l)
	}
	slices.SortFunc(out, func(a, b Log) int { return b.KeptAt.Compare(a.KeptAt) })
	return out, nil
}

// validID accepts what create makes, and nothing that could name another file.
func validID(id string) bool {
	return id != "" && len(id) <= 20 && strings.Trim(id, "0123456789") == ""
}

func readMeta(dir, id string) (Log, error) {
	if !validID(id) {
		return Log{}, ErrNotFound
	}
	b, err := os.ReadFile(filepath.Join(dir, id+metaSuffix))
	if errors.Is(err, fs.ErrNotExist) {
		return Log{}, ErrNotFound
	}
	if err != nil {
		return Log{}, err
	}
	var l Log
	if err := json.Unmarshal(b, &l); err != nil {
		return Log{}, fmt.Errorf("past log %s: %w", id, err)
	}
	l.ID = id
	return l, nil
}

// Query selects lines of a log.
type Query struct {
	// Text keeps the lines that contain it, whatever the case; empty for every line.
	Text string
	// Stream keeps one stream (stdout or stderr); both when empty.
	Stream string
	// Level keeps the lines that say they are at least this serious; LevelNone keeps all.
	Level Level
	// Since and Until keep the lines written from one to the other, both included; zero for no bound.
	Since, Until time.Time
	// Limit is how many lines are returned at most, the newest; MaxBytes bounds their text.
	Limit, MaxBytes int
}

// Newest keeps the newest lines a query selects of the lines it is given, oldest first.
type Newest struct {
	q     Query
	lines []docker.LogLine
	first int // lines[first:] are the ones kept so far
	size  int
	// Matched is how many lines the query selected in all.
	Matched int
}

// NewNewest returns a Newest for q.
func NewNewest(q Query) *Newest {
	q.Text = strings.ToLower(q.Text)
	return &Newest{q: q}
}

func (q *Query) selects(l docker.LogLine) bool {
	return (q.Stream == "" || l.Stream == q.Stream) &&
		(q.Since.IsZero() || !l.Time.Before(q.Since)) &&
		(q.Until.IsZero() || !l.Time.After(q.Until)) &&
		(q.Text == "" || strings.Contains(strings.ToLower(l.Line), q.Text)) &&
		(q.Level == LevelNone || LevelOf(l.Line) >= q.Level)
}

// Add looks at one line.
func (n *Newest) Add(l docker.LogLine) {
	if !n.q.selects(l) {
		return
	}
	n.Matched++
	n.lines = append(n.lines, l)
	n.size += len(l.Line)
	for len(n.lines)-n.first > n.q.Limit || (n.size > n.q.MaxBytes && len(n.lines)-n.first > 1) {
		n.size -= len(n.lines[n.first].Line)
		n.lines[n.first] = docker.LogLine{}
		n.first++
	}
	if n.first > n.q.Limit { // what was dropped takes as much room as what is kept: moved down, not grown for ever
		n.lines = append(n.lines[:0], n.lines[n.first:]...)
		n.first = 0
	}
}

// Lines are the lines kept, oldest first.
func (n *Newest) Lines() []docker.LogLine { return n.lines[n.first:] }

// Read returns the newest lines q selects of one log, oldest first, and how many lines match in all.
func (s *Store) Read(ctx context.Context, ref model.Ref, id string, q Query) (l Log, lines []docker.LogLine, matched int, err error) {
	if !ref.Valid() {
		return l, nil, 0, ErrNotFound
	}
	dir := s.dirOf(ref)
	if l, err = readMeta(dir, id); err != nil {
		return l, nil, 0, err
	}
	f, err := os.Open(filepath.Join(dir, id+dataSuffix))
	if errors.Is(err, fs.ErrNotExist) {
		return l, nil, 0, ErrNotFound
	}
	if err != nil {
		return l, nil, 0, err
	}
	defer f.Close()
	zr, err := gzip.NewReader(f)
	if err != nil {
		return l, nil, 0, err
	}
	sc := bufio.NewScanner(zr)
	sc.Buffer(make([]byte, 64<<10), 4*maxLineBytes)
	kept := NewNewest(q)
	for n := 0; sc.Scan(); n++ {
		if n%4096 == 0 && ctx.Err() != nil {
			return l, nil, 0, ctx.Err()
		}
		if line, ok := parseLine(sc.Text()); ok {
			kept.Add(line)
		}
	}
	return l, kept.Lines(), kept.Matched, sc.Err()
}

// Forget deletes every log of a service: its environment is gone and nothing would show them.
func (s *Store) Forget(ref model.Ref) error {
	if !ref.Valid() {
		return nil
	}
	return os.RemoveAll(s.dirOf(ref))
}

func (s *Store) dropOldest(ref model.Ref) error {
	list, err := s.List(ref)
	if err != nil {
		return err
	}
	for _, l := range list[min(len(list), KeptPerService):] {
		if err := remove(filepath.Join(s.dirOf(ref), l.ID)); err != nil {
			return err
		}
	}
	return nil
}

// remove deletes the files of one log, what makes it a log first.
func remove(base string) error {
	return cmp.Or(removeFile(base+metaSuffix), removeFile(base+dataSuffix))
}

func removeFile(path string) error {
	if err := os.Remove(path); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return nil
}

// abandoned is how old a file with no description, or a temporary one, is before it is what a crash left.
const abandoned = time.Hour

// Prune deletes the logs kept for longer than maxAge, what an interrupted copy left, and the directories that end up
// empty. It returns how many logs went.
func (s *Store) Prune(maxAge time.Duration) (int, error) {
	n := 0
	now := s.now()
	var dirs []string
	err := filepath.WalkDir(s.dir, func(path string, d fs.DirEntry, err error) error {
		if errors.Is(err, fs.ErrNotExist) {
			return nil // nothing kept yet, or gone meanwhile
		}
		if err != nil {
			return err
		}
		if d.IsDir() {
			if path != s.dir {
				dirs = append(dirs, path)
			}
			return nil
		}
		fi, err := d.Info()
		if err != nil {
			return nil
		}
		age := now.Sub(fi.ModTime())
		if base, ok := strings.CutSuffix(path, metaSuffix); ok {
			if age > maxAge {
				n++
				return remove(base)
			}
			return nil
		}
		if age <= abandoned {
			return nil
		}
		if base, ok := strings.CutSuffix(path, dataSuffix); ok {
			if _, err := os.Lstat(base + metaSuffix); err == nil {
				return nil // its description is judged on its own
			}
		}
		return removeFile(path)
	})
	// Deepest first: a directory is walked before what it holds. One that is not empty stays.
	for _, dir := range slices.Backward(dirs) {
		_ = os.Remove(dir)
	}
	return n, err
}
