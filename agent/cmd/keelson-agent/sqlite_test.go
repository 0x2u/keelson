package main

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/0x2u/keelson/agent/internal/sqlitesnap"
)

func TestSqliteSnapshotPrintsOneLineOfJSONAndCheckReadsTheCopy(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "app.sqlite")
	db, err := sql.Open("sqlite", "file:"+src+"?_pragma=journal_mode(WAL)")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec("CREATE TABLE a (x); INSERT INTO a VALUES (1), (2), (3)"); err != nil {
		t.Fatal(err)
	}

	var out bytes.Buffer
	dst := filepath.Join(dir, "snap")
	if err := sqliteSnapshotCmd(t.Context(), []string{src, dst}, &out); err != nil {
		t.Fatal(err)
	}
	var sum sqlitesnap.Summary
	if err := json.Unmarshal(out.Bytes(), &sum); err != nil || sum.Integrity != "ok" || sum.Tables != 1 || bytes.Count(out.Bytes(), []byte("\n")) != 1 {
		t.Fatalf("%q: %+v %v", out.String(), sum, err)
	}

	out.Reset()
	if err := sqliteCheckCmd(t.Context(), []string{"--rows", dst}, &out); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(out.Bytes(), &sum); err != nil || len(sum.Rows) != 1 || sum.Rows[0].Rows != 3 {
		t.Fatalf("%q: %+v %v", out.String(), sum, err)
	}
}

func TestSqliteCommandsExitNonZeroOnFailureAndOnBadUsage(t *testing.T) {
	dir := t.TempDir()
	bad := filepath.Join(dir, "bad.sqlite")
	os.WriteFile(bad, bytes.Repeat([]byte("garbage "), 1000), 0o600)
	var exit *exitError
	var out bytes.Buffer
	if err := sqliteSnapshotCmd(t.Context(), []string{bad, filepath.Join(dir, "snap")}, &out); !errors.As(err, &exit) || exit.code != exitRefused || out.Len() != 0 {
		t.Errorf("a file that is not a database: %v, printed %q", err, out.String())
	}
	if err := sqliteCheckCmd(t.Context(), []string{bad}, &out); !errors.As(err, &exit) || exit.code != exitRefused {
		t.Errorf("check: %v", err)
	}
	if err := sqliteSnapshotCmd(t.Context(), []string{bad}, &out); !errors.As(err, &exit) || exit.code != exitUsage {
		t.Errorf("one argument: %v", err)
	}
}
