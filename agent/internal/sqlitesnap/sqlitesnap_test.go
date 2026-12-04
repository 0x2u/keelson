package sqlitesnap

import (
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
)

// walDatabase creates a WAL-mode database with a table of n rows and returns the writer's connection, kept open so that
// the rows stay in the write-ahead log (no checkpoint on close).
func walDatabase(t *testing.T, path string, n int) *sql.DB {
	t.Helper()
	w, err := sql.Open("sqlite", "file:"+path+"?_pragma=journal_mode(WAL)&_pragma=wal_autocheckpoint(0)&_pragma=busy_timeout(5000)")
	if err != nil {
		t.Fatal(err)
	}
	w.SetMaxOpenConns(1)
	t.Cleanup(func() { w.Close() })
	if _, err := w.Exec(`CREATE TABLE items (id INTEGER PRIMARY KEY, body TEXT NOT NULL); CREATE TABLE "odd ""name""" (x)`); err != nil {
		t.Fatal(err)
	}
	for i := range n {
		if _, err := w.Exec("INSERT INTO items (body) VALUES (?)", fmt.Sprintf("row %d %s", i, strings.Repeat("x", 200))); err != nil {
			t.Fatal(err)
		}
	}
	return w
}

func TestASnapshotOfALiveWALDatabaseIsConsistentAndHasTheLoggedRows(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "app.sqlite")
	w := walDatabase(t, src, 500)
	if info, err := os.Stat(src + "-wal"); err != nil || info.Size() == 0 {
		t.Fatalf("the rows must still be in the write-ahead log for the test to mean anything: %v", err)
	}

	// A writer keeps adding rows in transactions of ten while the snapshot runs: the copy holds a whole number of them.
	var stop atomic.Bool
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		for i := 0; !stop.Load(); i++ {
			tx, err := w.Begin()
			if err != nil {
				t.Error(err)
				return
			}
			for range 10 {
				if _, err := tx.Exec("INSERT INTO items (body) VALUES ('concurrent')"); err != nil {
					t.Error(err)
					tx.Rollback()
					return
				}
			}
			if err := tx.Commit(); err != nil {
				t.Error(err)
				return
			}
		}
	}()

	dst := filepath.Join(dir, "out", "snap")
	os.Mkdir(filepath.Dir(dst), 0o700)
	sum, err := Snapshot(t.Context(), src, dst, fmt.Sprintf("%d:%d", os.Getuid(), os.Getgid()))
	stop.Store(true)
	wg.Wait()
	if err != nil {
		t.Fatal(err)
	}
	if sum.Integrity != "ok" || sum.Tables != 2 || sum.PageCount == 0 || sum.PageSize == 0 || sum.SQLiteVersion == "" {
		t.Errorf("summary: %+v", sum)
	}
	info, err := os.Stat(dst)
	if err != nil || info.Size() != sum.SizeBytes || info.Mode().Perm() != 0o600 {
		t.Fatalf("the snapshot is a private file of the size reported: %v %v", info, err)
	}

	check, err := Check(t.Context(), dst, Options{Integrity: true, Rows: true})
	if err != nil {
		t.Fatal(err)
	}
	var rows int64
	for _, r := range check.Rows {
		if r.Name == "items" {
			rows = r.Rows
		}
	}
	if rows < 500 || (rows-500)%10 != 0 || len(check.Rows) != 2 || check.Rows[0].Name != `items` || check.Rows[1].Name != `odd "name"` {
		t.Errorf("the snapshot holds the 500 logged rows and whole transactions only: %+v", check.Rows)
	}
}

func TestASnapshotNeverWritesTheSource(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "app.sqlite")
	w := walDatabase(t, src, 20)
	before, _ := os.ReadFile(src)
	beforeWAL, _ := os.ReadFile(src + "-wal")
	if _, err := Snapshot(t.Context(), src, filepath.Join(dir, "snap"), ""); err != nil {
		t.Fatal(err)
	}
	after, _ := os.ReadFile(src)
	afterWAL, _ := os.ReadFile(src + "-wal")
	if string(before) != string(after) || string(beforeWAL) != string(afterWAL) {
		t.Error("the database file and its log must be left as they were")
	}
	if _, err := w.Exec("INSERT INTO items (body) VALUES ('after')"); err != nil {
		t.Errorf("the application keeps writing: %v", err)
	}
}

func TestACorruptOrMissingDatabaseFailsAndLeavesNoSnapshot(t *testing.T) {
	dir := t.TempDir()
	garbage := filepath.Join(dir, "garbage.sqlite")
	os.WriteFile(garbage, []byte(strings.Repeat("not a database ", 500)), 0o600)

	// A real database whose pages are then damaged in the middle.
	damaged := filepath.Join(dir, "damaged.sqlite")
	w := walDatabase(t, damaged, 400)
	if _, err := w.Exec("PRAGMA wal_checkpoint(TRUNCATE)"); err != nil {
		t.Fatal(err)
	}
	w.Close()
	data, err := os.ReadFile(damaged)
	if err != nil {
		t.Fatal(err)
	}
	for i := 4096 * 3; i < 4096*5 && i < len(data); i++ {
		data[i] = 0xff
	}
	os.WriteFile(damaged, data, 0o600)
	os.Remove(damaged + "-wal")
	os.Remove(damaged + "-shm")

	for _, src := range []string{garbage, damaged, filepath.Join(dir, "missing.sqlite"), dir} {
		dst := filepath.Join(dir, "snap-"+filepath.Base(src))
		if sum, err := Snapshot(t.Context(), src, dst, ""); err == nil {
			t.Errorf("%s: a snapshot must fail: %+v", filepath.Base(src), sum)
		}
		if _, err := os.Stat(dst); !os.IsNotExist(err) {
			t.Errorf("%s: no snapshot may be left: %v", filepath.Base(src), err)
		}
	}
	if _, err := Check(t.Context(), garbage, Options{}); err == nil {
		t.Error("a check of a file that is not a database fails")
	}
	if _, err := Check(t.Context(), filepath.Join(dir, "missing.sqlite"), Options{}); err == nil {
		t.Error("a check of a missing file fails")
	}
	if _, err := os.Stat(filepath.Join(dir, "missing.sqlite")); !os.IsNotExist(err) {
		t.Error("a check never creates a database")
	}
}

func TestASnapshotNeverReplacesAFile(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "app.sqlite")
	walDatabase(t, src, 1)
	dst := filepath.Join(dir, "taken")
	os.WriteFile(dst, []byte("keep me"), 0o600)
	if _, err := Snapshot(t.Context(), src, dst, ""); err == nil {
		t.Fatal("an existing file is not replaced")
	}
	if b, _ := os.ReadFile(dst); string(b) != "keep me" {
		t.Error("and it is left as it was")
	}
}

func TestRowCountsAreCapped(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "many.sqlite")
	db, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		t.Fatal(err)
	}
	var b strings.Builder
	for i := range MaxTables + 5 {
		fmt.Fprintf(&b, "CREATE TABLE t%03d (x);", i)
	}
	if _, err := db.Exec(b.String()); err != nil {
		t.Fatal(err)
	}
	db.Close()
	sum, err := Check(t.Context(), path, Options{Rows: true})
	if err != nil {
		t.Fatal(err)
	}
	if sum.Tables != MaxTables+5 || len(sum.Rows) != MaxTables || !sum.RowsCapped || sum.Rows[0].Name != "t000" || sum.Integrity != "" {
		t.Errorf("%d tables, %d counted, capped %v, first %s, integrity %q", sum.Tables, len(sum.Rows), sum.RowsCapped, sum.Rows[0].Name, sum.Integrity)
	}
}
