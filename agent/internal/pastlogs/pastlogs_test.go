package pastlogs

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
)

var (
	ctx = context.Background()
	t0  = time.Date(2026, 12, 20, 10, 0, 0, 123456789, time.UTC)
	web = model.Ref{Project: "shop", Service: "web", Env: "production"}
	all = Query{Limit: 1 << 30, MaxBytes: 1 << 40}
)

// engine answers the last tail of its lines, as Docker does.
func engine(lines []docker.LogLine) Reader {
	return func(_ context.Context, tail int, fn func(docker.LogLine) error) error {
		for _, l := range lines[max(0, len(lines)-tail):] {
			if err := fn(l); err != nil {
				if errors.Is(err, docker.ErrStop) {
					return nil
				}
				return err
			}
		}
		return nil
	}
}

func numbered(n int, pad string) []docker.LogLine {
	out := make([]docker.LogLine, n)
	for i := range out {
		out[i] = docker.LogLine{Time: t0.Add(time.Duration(i) * time.Second), Stream: "stdout", Line: fmt.Sprintf("line %d%s", i, pad)}
	}
	return out
}

func newStore(t *testing.T) *Store {
	t.Helper()
	s := New(filepath.Join(t.TempDir(), "logs"))
	s.now = func() time.Time { return t0 }
	return s
}

func keep(t *testing.T, s *Store, ref model.Ref, lines []docker.LogLine) {
	t.Helper()
	if err := s.Keep(ctx, ref, Log{Container: "shop-web-1", Version: "web:v1", Deployment: "d1"}, engine(lines)); err != nil {
		t.Fatal(err)
	}
}

func only(t *testing.T, s *Store, ref model.Ref) Log {
	t.Helper()
	list, err := s.List(ref)
	if err != nil || len(list) != 1 {
		t.Fatalf("want one log, got %+v %v", list, err)
	}
	return list[0]
}

func TestAKeptLogReadsBackAsItWas(t *testing.T) {
	s := newStore(t)
	in := []docker.LogLine{
		{Time: t0, Stream: "stdout", Line: "starting"},
		{Time: t0.Add(time.Second), Stream: "stderr", Line: "  indented: été \x1b[31mred\x1b[0m"},
		{Time: t0.Add(2 * time.Second), Stream: "stdout", Line: ""},
		{Stream: "stdout", Line: "no time on this one"},
	}
	keep(t, s, web, in)
	l := only(t, s, web)
	if l.Container != "shop-web-1" || l.Version != "web:v1" || l.Deployment != "d1" || l.Lines != 4 || l.Truncated || l.Bytes == 0 ||
		!l.From.Equal(t0) || !l.To.Equal(t0.Add(2*time.Second)) || !l.KeptAt.Equal(t0) {
		t.Errorf("what it says it is: %+v", l)
	}
	_, out, matched, err := s.Read(ctx, web, l.ID, all)
	if err != nil || matched != 4 || len(out) != 4 {
		t.Fatalf("%v %d %+v", err, matched, out)
	}
	for i := range in {
		if out[i].Line != in[i].Line || out[i].Stream != in[i].Stream || !out[i].Time.Equal(in[i].Time) {
			t.Errorf("line %d: %+v, was %+v", i, out[i], in[i])
		}
	}
}

func TestReadSearchesAndKeepsTheNewestMatches(t *testing.T) {
	s := newStore(t)
	lines := numbered(10_000, "")
	for i := range lines {
		if i%10 == 0 {
			lines[i].Stream, lines[i].Line = "stderr", fmt.Sprintf("Payment REFUSED %d", i)
		}
	}
	keep(t, s, web, lines)
	id := only(t, s, web).ID

	_, got, matched, err := s.Read(ctx, web, id, Query{Text: "refused", Limit: 3, MaxBytes: 1 << 20})
	if err != nil || matched != 1000 || len(got) != 3 || got[0].Line != "Payment REFUSED 9970" || got[2].Line != "Payment REFUSED 9990" {
		t.Errorf("%v %d %+v", err, matched, got)
	}
	if _, got, matched, _ = s.Read(ctx, web, id, Query{Stream: "stdout", Limit: 2, MaxBytes: 1 << 20}); matched != 9000 || len(got) != 2 || got[1].Line != "line 9999" {
		t.Errorf("one stream: %d %+v", matched, got)
	}
	if _, got, _, _ = s.Read(ctx, web, id, Query{Limit: 5000, MaxBytes: 25}); len(got) != 2 || got[1].Line != "line 9999" {
		t.Errorf("bounded by its bytes: %+v", got)
	}
	if _, got, matched, err = s.Read(ctx, web, id, Query{Text: "nothing", Limit: 5, MaxBytes: 100}); err != nil || matched != 0 || len(got) != 0 {
		t.Errorf("no match: %v %d %+v", err, matched, got)
	}
}

func TestALogTooLargeKeepsItsEnd(t *testing.T) {
	s := newStore(t)
	lines := numbered(20_000, strings.Repeat("x", 7000)) // 140 MB
	keep(t, s, web, lines)
	l := only(t, s, web)
	_, got, _, err := s.Read(ctx, web, l.ID, Query{Limit: 1, MaxBytes: 1 << 20})
	if err != nil || len(got) != 1 || !strings.HasPrefix(got[0].Line, "line 19999x") {
		t.Fatalf("the last line, which says how it ended, is lost: %v", err)
	}
	if !l.Truncated || l.Lines == 0 || l.Lines*7000 > maxBytes || !l.To.Equal(lines[19_999].Time) {
		t.Errorf("%+v", l)
	}
	if fi, _ := os.Stat(filepath.Join(s.dirOf(web), l.ID+dataSuffix)); fi.Size() != l.Bytes {
		t.Errorf("size %d, says %d", fi.Size(), l.Bytes)
	}

	// A line of any length is cut, on a character.
	keep(t, s, model.Ref{Project: "shop", Service: "api", Env: "production"}, []docker.LogLine{{Time: t0, Line: "a" + strings.Repeat("é", 1<<19)}})
	api := only(t, s, model.Ref{Project: "shop", Service: "api", Env: "production"})
	_, got, _, _ = s.Read(ctx, model.Ref{Project: "shop", Service: "api", Env: "production"}, api.ID, all)
	if !api.Truncated || len(got) != 1 || len(got[0].Line) > maxLineBytes+3 || !strings.HasSuffix(got[0].Line, "é…") {
		t.Errorf("a long line: %+v, %d bytes", api, len(got[0].Line))
	}
}

func TestNothingIsKeptOfASilentOrUnreadableContainer(t *testing.T) {
	s := newStore(t)
	keep(t, s, web, nil)
	failing := func(_ context.Context, _ int, fn func(docker.LogLine) error) error {
		_ = fn(docker.LogLine{Line: "half"})
		return errors.New("connection reset")
	}
	if err := s.Keep(ctx, web, Log{}, failing); err == nil {
		t.Error("the failure is not told")
	}
	if list, err := s.List(web); err != nil || len(list) != 0 {
		t.Errorf("%+v %v", list, err)
	}
	if left, _ := os.ReadDir(s.dirOf(web)); len(left) != 0 {
		t.Errorf("files left behind: %v", left)
	}
}

func TestOnlyTheNewestLogsOfAServiceStay(t *testing.T) {
	s := newStore(t)
	for i := range KeptPerService + 3 {
		s.now = func() time.Time { return t0.Add(time.Duration(i) * time.Minute) }
		keep(t, s, web, numbered(1, ""))
	}
	list, _ := s.List(web)
	if len(list) != KeptPerService || !list[0].KeptAt.Equal(t0.Add((KeptPerService+2)*time.Minute)) || !list[len(list)-1].KeptAt.Equal(t0.Add(3*time.Minute)) {
		t.Errorf("%d logs, from %v to %v", len(list), list[len(list)-1].KeptAt, list[0].KeptAt)
	}
	if files, _ := os.ReadDir(s.dirOf(web)); len(files) != 2*KeptPerService {
		t.Errorf("%d files", len(files))
	}
	// Two containers removed in the same millisecond are two logs.
	keep(t, s, web, numbered(1, ""))
	keep(t, s, web, numbered(1, ""))
	if list, _ := s.List(web); len(list) != KeptPerService || list[0].ID == list[1].ID {
		t.Errorf("%+v", list[:2])
	}
}

func TestPruneDropsTheOldAndWhatACrashLeft(t *testing.T) {
	s := newStore(t)
	api := model.Ref{Project: "shop", Service: "api", Env: "staging"}
	keep(t, s, web, numbered(1, ""))
	keep(t, s, api, numbered(1, ""))
	age := func(path string, d time.Duration) {
		if err := os.Chtimes(path, t0.Add(-d), t0.Add(-d)); err != nil {
			t.Fatal(err)
		}
	}
	old := filepath.Join(s.dirOf(api), only(t, s, api).ID)
	age(old+dataSuffix, 31*24*time.Hour)
	age(old+metaSuffix, 31*24*time.Hour)
	fresh := filepath.Join(s.dirOf(web), only(t, s, web).ID)
	age(fresh+dataSuffix, 5*time.Hour) // older than what a crash leaves, but described
	age(fresh+metaSuffix, 5*time.Hour)
	crashed, copying := filepath.Join(s.dirOf(web), "12"+dataSuffix+tmpSuffix), filepath.Join(s.dirOf(web), "13"+dataSuffix+tmpSuffix)
	for _, p := range []string{crashed, copying} {
		if err := os.WriteFile(p, nil, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	age(crashed, 2*time.Hour)
	age(copying, time.Minute)

	if n, err := s.Prune(30 * 24 * time.Hour); n != 1 || err != nil {
		t.Errorf("pruned %d, %v", n, err)
	}
	only(t, s, web)
	if _, err := os.Stat(copying); err != nil {
		t.Error("a copy under way was deleted")
	}
	if _, err := os.Stat(crashed); err == nil {
		t.Error("what a crash left stays")
	}
	if _, err := os.Stat(filepath.Dir(s.dirOf(api))); err == nil {
		t.Error("the empty directories stay")
	}
	if n, err := New(filepath.Join(t.TempDir(), "none")).Prune(time.Hour); n != 0 || err != nil {
		t.Errorf("nothing kept yet: %d %v", n, err)
	}
}

func TestAnIDNeverLeavesTheDirectoryOfItsService(t *testing.T) {
	s := newStore(t)
	keep(t, s, web, numbered(1, ""))
	id := only(t, s, web).ID
	for _, bad := range []string{"", "..", "../production/" + id, id + "/", "x" + id, "1"} {
		if _, _, _, err := s.Read(ctx, web, bad, all); !errors.Is(err, ErrNotFound) {
			t.Errorf("%q: %v", bad, err)
		}
	}
	if _, err := s.List(model.Ref{Project: "..", Service: "shop", Env: "web"}); !errors.Is(err, ErrNotFound) {
		t.Errorf("a reference that is not one: %v", err)
	}
	if err := s.Forget(web); err != nil {
		t.Fatal(err)
	}
	if list, _ := s.List(web); len(list) != 0 {
		t.Errorf("%+v", list)
	}
}
