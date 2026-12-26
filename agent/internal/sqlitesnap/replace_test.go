package sqlitesnap

import (
	"database/sql"
	"os"
	"path/filepath"
	"testing"
)

// database makes a database file with n rows.
func database(t *testing.T, file string, n int) {
	t.Helper()
	db, err := sql.Open("sqlite", "file:"+file)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec("create table t (i integer)"); err != nil {
		t.Fatal(err)
	}
	for i := range n {
		if _, err := db.Exec("insert into t values (?)", i); err != nil {
			t.Fatal(err)
		}
	}
}

func rowCount(t *testing.T, file string) int {
	t.Helper()
	db, err := sql.Open("sqlite", "file:"+file)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var n int
	if err := db.QueryRow("select count(*) from t").Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

// writeFile writes a file, and names lists what a directory holds.
func writeFile(t *testing.T, file, content string) {
	t.Helper()
	if err := os.WriteFile(file, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
}

func names(t *testing.T, dir string) []string {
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

func TestReplacePutsTheDatabaseInPlaceAndRemovesTheOldLog(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(t.TempDir(), "dump")
	database(t, src, 3)
	file := filepath.Join(dir, "app.db")
	database(t, file, 7)
	if err := os.Chmod(file, 0o640); err != nil {
		t.Fatal(err)
	}
	// A log of the old database applied to the new one would corrupt it.
	writeFile(t, file+"-wal", "the log of the old database")
	writeFile(t, file+"-shm", "its index")

	sum, err := Replace(t.Context(), src, file)
	if err != nil {
		t.Fatal(err)
	}
	if got := names(t, dir); len(got) != 1 || got[0] != "app.db" {
		t.Errorf("left beside the database: %v", got)
	}
	if info, err := os.Stat(file); err != nil || info.Mode().Perm() != 0o640 {
		t.Errorf("the file keeps its mode: %v %v", info.Mode(), err)
	}
	if n := rowCount(t, file); n != 3 || sum.Tables != 1 {
		t.Errorf("rows %d, %+v", n, sum)
	}
}

func TestReplaceRefusesAnUnsoundBackupAndLeavesTheDatabaseAsItWas(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "app.db")
	database(t, file, 7)
	writeFile(t, file+"-journal", "")
	src := filepath.Join(t.TempDir(), "dump")
	writeFile(t, src, "SQLite format 3\x00 and then nothing a database holds")

	if _, err := Replace(t.Context(), src, file); err == nil {
		t.Fatal("replaced")
	}
	if got := names(t, dir); len(got) != 2 {
		t.Errorf("database and journal, nothing else: %v", got)
	}
	if n := rowCount(t, file); n != 7 {
		t.Errorf("rows %d", n)
	}
}

func TestAnInterruptedReplacementIsSettled(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "app.db")
	next, aside := replaceNames(file)

	// Cut before the new file took the place: the log goes back to the old database.
	writeFile(t, file, "old")
	writeFile(t, next, "new")
	writeFile(t, aside+"-wal", "old log")
	if err := RecoverReplace(file); err != nil {
		t.Fatal(err)
	}
	if b, err := os.ReadFile(file + "-wal"); err != nil || string(b) != "old log" || len(names(t, dir)) != 2 {
		t.Errorf("%q %v %v", b, err, names(t, dir))
	}

	// Cut after: the old log must not meet the new file.
	os.Remove(file + "-wal")
	writeFile(t, file, "new")
	writeFile(t, aside+"-wal", "old log")
	if err := RecoverReplace(file); err != nil {
		t.Fatal(err)
	}
	if got := names(t, dir); len(got) != 1 {
		t.Errorf("%v", got)
	}
}

// A volume's backup mounts it read-only while the application writes: the database must be read where it is, with what its
// log holds, not from a copy of files that change.
func TestSnapshotReadsAnOpenDatabaseItCannotWriteBeside(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "app.db")
	db, err := sql.Open("sqlite", "file:"+file+"?_pragma=journal_mode(WAL)&_pragma=wal_autocheckpoint(0)")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	for _, q := range []string{"create table t (i integer)", "insert into t values (1), (2)"} {
		if _, err := db.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	for _, p := range []string{file, file + "-wal", file + "-shm"} {
		if err := os.Chmod(p, 0o400); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Chmod(dir, 0o500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.Chmod(dir, 0o700) })

	dst := filepath.Join(t.TempDir(), "copy")
	if _, err := Snapshot(t.Context(), file, dst, ""); err != nil {
		t.Fatal(err)
	}
	if n := rowCount(t, dst); n != 2 {
		t.Errorf("rows %d", n)
	}
}
