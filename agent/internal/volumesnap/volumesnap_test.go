package volumesnap

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"database/sql"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"

	_ "modernc.org/sqlite"
)

var stamp = time.Date(2025, 3, 4, 5, 6, 7, 123456789, time.UTC)

func write(t *testing.T, path, content string, mode fs.FileMode) {
	t.Helper()
	must(t, os.MkdirAll(filepath.Dir(path), 0o755))
	must(t, os.WriteFile(path, []byte(content), 0o600))
	must(t, os.Chmod(path, mode))
	must(t, os.Chtimes(path, stamp, stamp))
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

// tree describes everything under dir: type, mode, content or target, links and times of files and directories.
func tree(t *testing.T, dir string) string {
	t.Helper()
	var out []string
	inodes := map[uint64]string{}
	must(t, filepath.WalkDir(dir, func(path string, _ fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		info, err := os.Lstat(path)
		if err != nil {
			return err
		}
		name, _ := filepath.Rel(dir, path)
		line := fmt.Sprintf("%q %v", name, info.Mode())
		switch {
		case info.Mode()&fs.ModeSymlink != 0:
			target, err := os.Readlink(path)
			if err != nil {
				return err
			}
			line += " -> " + target
		case info.IsDir():
			line += " " + info.ModTime().UTC().Format(time.RFC3339Nano)
		case info.Mode().IsRegular():
			b, err := os.ReadFile(path)
			if err != nil {
				return err
			}
			line += fmt.Sprintf(" %q %s", b, info.ModTime().UTC().Format(time.RFC3339Nano))
			ino := info.Sys().(*syscall.Stat_t).Ino
			if first, ok := inodes[ino]; ok {
				line += " same file as " + first
			} else {
				inodes[ino] = name
			}
		}
		out = append(out, line)
		return nil
	}))
	return strings.Join(out, "\n")
}

func archive(t *testing.T, dir string) (string, Summary) {
	t.Helper()
	dst := filepath.Join(t.TempDir(), "dump")
	sum, err := Create(t.Context(), dir, dst, t.TempDir(), "")
	must(t, err)
	return dst, sum
}

// names are the entries of an archive.
func names(t *testing.T, file string) []string {
	t.Helper()
	var out []string
	_, err := read(t.Context(), file, func(_ *tar.Header, name string, _ io.Reader) error {
		if name != "" {
			out = append(out, name)
		}
		return nil
	})
	must(t, err)
	return out
}

// fill makes a volume with everything an application may leave in one.
func fill(t *testing.T, dir string) {
	t.Helper()
	long := strings.Repeat("d", 120) + "/" + strings.Repeat("é", 60) + ".txt"
	write(t, filepath.Join(dir, long), "long", 0o644)
	write(t, filepath.Join(dir, "bin/run.sh"), "#!/bin/sh", 0o755)
	write(t, filepath.Join(dir, "secret.key"), "k", 0o400)
	write(t, filepath.Join(dir, "latin1-\xe9"), "bytes that are no UTF-8", 0o600)
	must(t, os.Link(filepath.Join(dir, "bin/run.sh"), filepath.Join(dir, "run-again")))
	must(t, os.Symlink("bin/run.sh", filepath.Join(dir, "relative")))
	must(t, os.Symlink("/var/lib/app/elsewhere", filepath.Join(dir, "absolute")))
	must(t, os.Symlink("../../gone", filepath.Join(dir, "dangling")))
	must(t, os.MkdirAll(filepath.Join(dir, "empty"), 0o700))
	must(t, os.MkdirAll(filepath.Join(dir, "shared"), 0o700))
	must(t, os.Chmod(filepath.Join(dir, "shared"), 0o770|fs.ModeSetgid|fs.ModeSticky))
	for _, d := range []string{"empty", "shared", "bin", strings.Repeat("d", 120)} {
		must(t, os.Chtimes(filepath.Join(dir, d), stamp, stamp))
	}
	must(t, os.Chmod(dir, 0o750))
	must(t, os.Chtimes(dir, stamp, stamp))
}

func TestARestoredVolumeIsTheOneThatWasSaved(t *testing.T) {
	source := t.TempDir()
	fill(t, source)
	must(t, syscall.Mkfifo(filepath.Join(source, "bin/pipe"), 0o600))
	must(t, os.Chtimes(filepath.Join(source, "bin"), stamp, stamp))
	file, sum := archive(t, source)
	if sum.Skipped != 1 || len(sum.Notes) != 1 || !strings.Contains(sum.Notes[0], "bin/pipe") {
		t.Errorf("a pipe is left out with a note: %+v", sum)
	}
	if sum.Files != 8 || sum.Bytes != int64(len("long#!/bin/shkbytes that are no UTF-8")) {
		t.Errorf("counts: %+v", sum)
	}
	if got, err := Check(t.Context(), file); err != nil || got.Files != sum.Files || got.Bytes != sum.Bytes || got.Dirs != sum.Dirs {
		t.Errorf("check: %+v %v, made %+v", got, err, sum)
	}
	if info, err := os.Stat(file); err != nil || info.Mode().Perm() != 0o600 {
		t.Errorf("the plain archive is for its owner alone: %v %v", info.Mode(), err)
	}

	target := t.TempDir()
	write(t, filepath.Join(target, "stale"), "gone after the restore", 0o644)
	write(t, filepath.Join(target, "bin/stale"), "too", 0o644)
	if _, err := Restore(t.Context(), file, target); err != nil {
		t.Fatal(err)
	}
	must(t, os.Remove(filepath.Join(source, "bin/pipe")))
	must(t, os.Chtimes(filepath.Join(source, "bin"), stamp, stamp))
	want, got := tree(t, source), tree(t, target)
	// The root keeps its mode; its time is that of the swap.
	_, want, _ = strings.Cut(want, "\n")
	root, got, _ := strings.Cut(got, "\n")
	if got != want {
		t.Errorf("restored:\n%s\nwant:\n%s", got, want)
	}
	if !strings.HasPrefix(root, `"." drwxr-x--- `) {
		t.Errorf("the mode of the volume itself: %s", root)
	}
}

func TestAFileThatMovesWhileItIsReadNeverDamagesTheArchive(t *testing.T) {
	dir := t.TempDir()
	for _, name := range []string{"a-grows", "b-shrinks", "c-vanishes-later", "d-goes-before", "e-after"} {
		write(t, filepath.Join(dir, name), "0123456789", 0o644)
	}
	dst := filepath.Join(t.TempDir(), "dump")
	out, err := os.Create(dst)
	must(t, err)
	gz := gzip.NewWriter(out)
	w := &walker{dir: dir, tw: tar.NewWriter(gz), scratch: t.TempDir()}
	w.beforeRead = func(rel string) {
		switch rel {
		case "a-grows":
			must(t, os.WriteFile(filepath.Join(dir, rel), []byte("0123456789 and more"), 0o644))
		case "b-shrinks":
			must(t, os.Truncate(filepath.Join(dir, rel), 3))
		case "c-vanishes-later":
			must(t, os.Remove(filepath.Join(dir, rel)))
			must(t, os.Remove(filepath.Join(dir, "d-goes-before")))
		}
	}
	sum, err := w.run(t.Context())
	must(t, err)
	must(t, w.tw.Close())
	must(t, gz.Close())
	must(t, out.Close())

	if sum.Changed != 2 || sum.Vanished != 1 || sum.Files != 4 {
		t.Errorf("counts: %+v", sum)
	}
	contents := map[string]string{}
	_, err = read(t.Context(), dst, func(_ *tar.Header, name string, body io.Reader) error {
		b, err := io.ReadAll(body)
		contents[name] = string(b)
		return err
	})
	must(t, err)
	want := map[string]string{"": "", "a-grows": "0123456789", "b-shrinks": "012\x00\x00\x00\x00\x00\x00\x00", "c-vanishes-later": "0123456789", "e-after": "0123456789"}
	if fmt.Sprintf("%q", contents) != fmt.Sprintf("%q", want) {
		t.Errorf("contents: %q", contents)
	}
}

// openWAL makes a database in WAL mode whose rows are in the log only, and leaves it open.
func openWAL(t *testing.T, file string) *sql.DB {
	t.Helper()
	db, err := sql.Open("sqlite", "file:"+file+"?_pragma=journal_mode(WAL)&_pragma=wal_autocheckpoint(0)")
	must(t, err)
	t.Cleanup(func() { db.Close() })
	db.SetMaxOpenConns(1)
	for _, q := range []string{"create table notes (body text)", "insert into notes values ('one'), ('two')"} {
		_, err := db.Exec(q)
		must(t, err)
	}
	return db
}

func rows(t *testing.T, file string) int {
	t.Helper()
	db, err := sql.Open("sqlite", "file:"+file)
	must(t, err)
	defer db.Close()
	var n int
	must(t, db.QueryRow("select count(*) from notes").Scan(&n))
	return n
}

func TestASQLiteDatabaseInTheVolumeIsCopiedConsistently(t *testing.T) {
	// The database of a running application, and the files a stopped one that did not close it leaves: rows only in the log
	// and no index, in a directory that cannot be written.
	live := t.TempDir()
	openWAL(t, filepath.Join(live, "app.db"))
	stopped := t.TempDir()
	for _, suffix := range []string{"", "-wal"} {
		b, err := os.ReadFile(filepath.Join(live, "app.db"+suffix))
		must(t, err)
		write(t, filepath.Join(stopped, "app.db"+suffix), string(b), 0o640)
	}
	must(t, os.Chmod(stopped, 0o500))
	t.Cleanup(func() { os.Chmod(stopped, 0o700) })

	for name, dir := range map[string]string{"open": live, "left": stopped} {
		t.Run(name, func(t *testing.T) {
			// A journal of another name is a file like any other.
			scratch := t.TempDir()
			dst := filepath.Join(t.TempDir(), "dump")
			sum, err := Create(t.Context(), dir, dst, scratch, "")
			must(t, err)
			if sum.Databases != 1 || !slices.Equal(names(t, dst), []string{"app.db"}) {
				t.Fatalf("one consistent file, without its log and index: %+v %v", sum, names(t, dst))
			}
			if left, _ := os.ReadDir(scratch); len(left) != 0 {
				t.Errorf("scratch left: %v", left)
			}
			target := t.TempDir()
			t.Cleanup(func() { os.Chmod(target, 0o700) }) // the restored volume has the mode of the saved one
			_, err = Restore(t.Context(), dst, target)
			must(t, err)
			if n := rows(t, filepath.Join(target, "app.db")); n != 2 {
				t.Errorf("rows: %d", n)
			}
		})
	}
}

func TestAFileSQLiteCannotReadIsStoredAsItIs(t *testing.T) {
	dir := t.TempDir()
	damaged := sqliteMagic + strings.Repeat("\xff", 200)
	write(t, filepath.Join(dir, "broken.db"), damaged, 0o644)
	write(t, filepath.Join(dir, "broken.db-wal"), "log", 0o644)
	write(t, filepath.Join(dir, "notes-wal"), "not beside a database", 0o644)
	file, sum := archive(t, dir)
	if sum.Databases != 0 || sum.Bytes != int64(len(damaged)+len("log")+len("not beside a database")) {
		t.Errorf("%+v", sum)
	}
	if want := []string{"broken.db", "broken.db-wal", "notes-wal"}; !slices.Equal(names(t, file), want) {
		t.Errorf("entries: %v", names(t, file))
	}
	if len(sum.Notes) != 1 || !strings.Contains(sum.Notes[0], "broken.db") {
		t.Errorf("it says so: %v", sum.Notes)
	}
}

// forge writes an archive with these entries, each file holding "x".
func forge(t *testing.T, entries ...tar.Header) string {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	for _, h := range entries {
		h.Uid, h.Gid = os.Getuid(), os.Getgid()
		if h.Typeflag == tar.TypeReg {
			h.Size, h.Mode = 1, 0o644
		}
		must(t, tw.WriteHeader(&h))
		if h.Typeflag == tar.TypeReg {
			_, err := tw.Write([]byte("x"))
			must(t, err)
		}
	}
	must(t, tw.Close())
	must(t, gz.Close())
	file := filepath.Join(t.TempDir(), "dump")
	must(t, os.WriteFile(file, buf.Bytes(), 0o600))
	return file
}

func TestAnArchiveThatWouldWriteOutsideTheVolumeIsRefused(t *testing.T) {
	outside := t.TempDir()
	write(t, filepath.Join(outside, "victim"), "untouched", 0o644)
	reg := func(name string) tar.Header { return tar.Header{Typeflag: tar.TypeReg, Name: name} }
	dirOf := func(name string) tar.Header { return tar.Header{Typeflag: tar.TypeDir, Name: name + "/", Mode: 0o755} }
	link := func(name, to string) tar.Header {
		return tar.Header{Typeflag: tar.TypeSymlink, Name: name, Linkname: to}
	}
	hard := func(name, to string) tar.Header { return tar.Header{Typeflag: tar.TypeLink, Name: name, Linkname: to} }
	cases := map[string][]tar.Header{
		"an absolute path":           {reg(outside + "/victim")},
		"a climb":                    {reg("../victim")},
		"a climb inside a name":      {dirOf("a"), reg("a/../../victim")},
		"a file through a link":      {link("out", outside), reg("out/victim")},
		"a directory through a link": {link("out", outside), dirOf("out/sub")},
		"a link replaced by a file":  {link("out", outside+"/victim"), reg("out")},
		"a hard link to the outside": {hard("h", outside+"/victim")},
		"a hard link that climbs":    {hard("h", "../victim")},
		"a hard link through a link": {link("out", outside), hard("h", "out/victim")},
		"a hard link to a link":      {link("out", outside+"/victim"), hard("h", "out")},
		"a device":                   {{Typeflag: tar.TypeChar, Name: "null"}},
		"a restore's own directory":  {dirOf(LeftoverPrefix + "x"), reg(LeftoverPrefix + "x/done")},
		"a file below no directory":  {reg("a/b")},
		"a directory twice":          {dirOf("a"), dirOf("a")},
		"nothing at all":             {},
	}
	for name, entries := range cases {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			write(t, filepath.Join(dir, "kept"), "previous", 0o644)
			before := tree(t, dir)
			if _, err := Restore(t.Context(), forge(t, entries...), dir); err == nil {
				t.Fatal("restored")
			}
			_, after, _ := strings.Cut(tree(t, dir), "\n")
			_, before, _ = strings.Cut(before, "\n")
			if after != before {
				t.Errorf("the volume changed:\n%s", after)
			}
			if b, err := os.ReadFile(filepath.Join(outside, "victim")); err != nil || string(b) != "untouched" {
				t.Errorf("wrote outside: %q %v", b, err)
			}
			if entries, _ := os.ReadDir(outside); len(entries) != 1 {
				t.Errorf("created outside: %v", entries)
			}
		})
	}
}

func TestTheFilesOfARunningPostgresAreNotABackup(t *testing.T) {
	dir, out := t.TempDir(), t.TempDir()
	write(t, filepath.Join(dir, "pg/data/PG_VERSION"), "17\n", 0o600)
	write(t, filepath.Join(dir, "pg/data/postmaster.pid"), "1\n", 0o600)
	dst := filepath.Join(out, "dump")
	if _, err := Create(t.Context(), dir, dst, t.TempDir(), ""); err == nil || !strings.Contains(err.Error(), "/pg/data holds the files of a running PostgreSQL") {
		t.Fatalf("err = %v", err)
	}
	if _, err := os.Lstat(dst); !os.IsNotExist(err) {
		t.Fatalf("an archive was left: %v", err)
	}
	if _, err := Measure(t.Context(), dir); err != nil {
		t.Fatalf("it can still be measured: %v", err)
	}
	// Stopped cleanly, its files are those of one moment.
	must(t, os.Remove(filepath.Join(dir, "pg/data/postmaster.pid")))
	if _, err := Create(t.Context(), dir, dst, t.TempDir(), ""); err != nil {
		t.Fatal(err)
	}
}

func TestARestoreThatWouldFillTheDiskLeavesTheFilesAsTheyWere(t *testing.T) {
	src, dir := t.TempDir(), t.TempDir()
	write(t, filepath.Join(src, "a"), "new", 0o644)
	write(t, filepath.Join(dir, "a"), "old", 0o644)
	archive := filepath.Join(t.TempDir(), "dump")
	if _, err := Create(t.Context(), src, archive, t.TempDir(), ""); err != nil {
		t.Fatal(err)
	}
	before := freeBytes
	freeBytes = func(string) (uint64, error) { return keepFree + 2, nil } // one byte short
	t.Cleanup(func() { freeBytes = before })
	if _, err := Restore(t.Context(), archive, dir); err == nil || !strings.Contains(err.Error(), "not enough free space") {
		t.Fatalf("err = %v", err)
	}
	if b, err := os.ReadFile(filepath.Join(dir, "a")); err != nil || string(b) != "old" {
		t.Fatalf("a = %q, %v", b, err)
	}
	if entries, err := os.ReadDir(dir); err != nil || len(entries) != 1 {
		t.Fatalf("left %v, %v", entries, err)
	}
}

func TestACutArchiveIsRefused(t *testing.T) {
	dir := t.TempDir()
	write(t, filepath.Join(dir, "a"), strings.Repeat("some content ", 1000), 0o644)
	file, _ := archive(t, dir)
	whole, err := os.ReadFile(file)
	must(t, err)
	for _, cut := range []int{1, 8, len(whole) / 2} {
		must(t, os.WriteFile(file, whole[:len(whole)-cut], 0o600))
		if _, err := Check(t.Context(), file); err == nil {
			t.Errorf("accepted without its last %d bytes", cut)
		}
	}
}

// contents are the files of dir outside a restore's own directory.
func contents(t *testing.T, dir string) string {
	t.Helper()
	var out []string
	must(t, filepath.WalkDir(dir, func(path string, e fs.DirEntry, err error) error {
		if err != nil || e.IsDir() {
			return err
		}
		b, err := os.ReadFile(path)
		name, _ := filepath.Rel(dir, path)
		out = append(out, name+"="+string(b))
		return err
	}))
	return strings.Join(out, " ")
}

func TestASwapCutAtAnyRenameEndsWithOneWholeSetOfFiles(t *testing.T) {
	source := t.TempDir()
	write(t, filepath.Join(source, "a"), "new a", 0o644)
	write(t, filepath.Join(source, "b"), "new b", 0o644)
	write(t, filepath.Join(source, "sub/c"), "new c", 0o644)
	file, _ := archive(t, source)
	const previous = "a=old a d=old d sub/e=old e"
	fresh := func() string {
		dir := t.TempDir()
		write(t, filepath.Join(dir, "a"), "old a", 0o644)
		write(t, filepath.Join(dir, "d"), "old d", 0o644)
		write(t, filepath.Join(dir, "sub/e"), "old e", 0o644)
		return dir
	}
	t.Cleanup(func() { rename = os.Rename })

	// The swap renames three old entries aside, then three new ones in.
	for cut := range 6 {
		for _, crash := range []bool{false, true} {
			dir, done := fresh(), 0
			rename = func(from, to string) error {
				if done == cut {
					if crash { // the process is gone: nothing runs after this
						panic("crash")
					}
					done++
					return syscall.EIO
				}
				done++
				return os.Rename(from, to)
			}
			func() {
				defer func() {
					if r := recover(); r != nil && r != "crash" {
						panic(r)
					}
				}()
				if _, err := Restore(t.Context(), file, dir); err == nil {
					t.Fatalf("cut at %d: restored", cut)
				}
			}()
			rename = os.Rename
			if crash {
				must(t, Recover(dir))
			}
			if got := contents(t, dir); got != previous {
				t.Errorf("cut at %d (crash %v): %s", cut, crash, got)
			}
			if entries, _ := os.ReadDir(dir); len(entries) != 3 {
				t.Errorf("cut at %d: left %v", cut, entries)
			}
		}
	}

	// Once the swap is done, what is left is only the previous files to remove.
	dir := fresh()
	work := filepath.Join(dir, LeftoverPrefix+"x")
	write(t, filepath.Join(work, "old/gone"), "x", 0o644)
	write(t, filepath.Join(work, installing), "", 0o600)
	write(t, filepath.Join(work, "done"), "", 0o600)
	must(t, Recover(dir))
	if got := contents(t, dir); got != previous {
		t.Errorf("after done the files in place stay: %s", got)
	}
}
