// Package sqlitesnap takes consistent copies of SQLite databases, checks them, and reads them for the database explorer.
// It is what the hidden agent commands `sqlite-snapshot`, `sqlite-check` and `sqlite-explore` run, inside the throwaway
// container of a backup, a restore test, a probe or a read: the agent binary is static, so it runs in any image, and the
// database file is reached through a mount the agent itself could not read.
//
// A snapshot is `VACUUM INTO` on a read-only connection: SQLite copies the database as one read transaction sees it, the
// pages of its write-ahead log included, while the application keeps writing. The source is never written; the only files
// SQLite may create beside it are the shared-memory index (-shm) a reader of a WAL database needs, which it hands to the
// owner of the database file when it runs as root.
//
// Copy is the same snapshot of a database on a read-only mount (a volume's backup), and Replace puts a database file in the
// place of another one (a restore).
package sqlitesnap

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"modernc.org/sqlite" // the "sqlite" driver, pure Go
)

// MaxTables caps the tables whose rows are counted, in the byte order of their names.
const MaxTables = 200

// busyTimeoutMS is how long a read waits for a lock the application holds (a checkpoint, a recovery).
const busyTimeoutMS = 10000

// Summary is what a snapshot or a check prints, as one line of JSON.
type Summary struct {
	SQLiteVersion string `json:"sqlite_version"`
	// SizeBytes is the size of the database file (without its write-ahead log).
	SizeBytes int64 `json:"size_bytes"`
	PageSize  int64 `json:"page_size"`
	PageCount int64 `json:"page_count"`
	// Tables is the number of tables, SQLite's own (sqlite_*) left out.
	Tables int `json:"tables"`
	// Integrity is "ok" when PRAGMA integrity_check ran and found nothing; empty when it was not asked for.
	Integrity string `json:"integrity,omitempty"`
	// Rows are the row counts of the first MaxTables tables, when asked for; RowsCapped says there were more.
	Rows       []TableRows `json:"rows,omitempty"`
	RowsCapped bool        `json:"rows_capped,omitempty"`
}

// TableRows is the number of rows of one table.
type TableRows struct {
	Name string `json:"name"`
	Rows int64  `json:"rows"`
}

// Options says what a check does besides reading the header: the integrity check reads every page, counting rows reads
// every table.
type Options struct {
	Integrity bool
	Rows      bool
}

// Snapshot writes a consistent copy of the database src to dst, a file that must not exist, and checks the copy's
// integrity. On any failure dst is removed. owner, when not empty, is the "uid:gid" dst is given (mode 0600): the snapshot
// runs as root and the agent that encrypts it does not.
func Snapshot(ctx context.Context, src, dst, owner string) (Summary, error) {
	if err := regular(src); err != nil {
		return Summary{}, err
	}
	if _, err := os.Lstat(dst); err == nil {
		return Summary{}, fmt.Errorf("%s already exists", dst)
	}
	sum, err := snapshot(ctx, src, dst, owner)
	if err != nil {
		os.Remove(dst)
		return Summary{}, err
	}
	return sum, nil
}

func snapshot(ctx context.Context, src, dst, owner string) (Summary, error) {
	db, err := open(src)
	if err != nil {
		return Summary{}, err
	}
	_, err = db.ExecContext(ctx, "VACUUM INTO ?", dst)
	if cerr := db.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return Summary{}, fmt.Errorf("copy %s: %w", src, err)
	}
	if err := os.Chmod(dst, 0o600); err != nil {
		return Summary{}, err
	}
	if owner != "" {
		uid, gid, err := parseOwner(owner)
		if err != nil {
			return Summary{}, err
		}
		if err := os.Chown(dst, uid, gid); err != nil {
			return Summary{}, err
		}
	}
	return Check(ctx, dst, Options{Integrity: true})
}

// copyAttempts bounds how often Copy reads the files of a database that keeps changing under it.
const copyAttempts = 3

// Copy writes a consistent copy of the database src to dst, a file that must not exist, when the directory of src may be
// read-only. A database that is open somewhere is read where it is. One that nobody has open and whose log or journal
// needs writing to be read (a WAL database without its index, a journal left by a crash) cannot be opened there: its files
// are copied into scratch, unchanged meanwhile, and the copy is recovered and read.
func Copy(ctx context.Context, src, dst, scratch string) error {
	_, err := Snapshot(ctx, src, dst, "")
	if err == nil || IsBusy(err) || ctx.Err() != nil {
		return err
	}
	private := filepath.Join(scratch, "source")
	files := []string{"", "-wal", "-journal", "-shm"}
	remove := func() {
		for _, suffix := range files {
			os.Remove(private + suffix)
		}
	}
	defer remove()
	for range copyAttempts {
		remove()
		same, cerr := copyUnchanged(src, private, files[:3])
		if cerr != nil {
			return cerr
		}
		if !same {
			continue
		}
		if err := recoverDatabase(ctx, private); err != nil {
			return err
		}
		_, err = Snapshot(ctx, private, dst, "")
		return err
	}
	return fmt.Errorf("%s changed every time it was read: %w", src, err)
}

// copyUnchanged copies src and the files beside it named by the suffixes to dst, and reports false when one of them
// changed, appeared or went while it was read.
func copyUnchanged(src, dst string, suffixes []string) (bool, error) {
	before := make([]fs.FileInfo, len(suffixes))
	for i, suffix := range suffixes {
		info, err := os.Lstat(src + suffix)
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			return false, err
		}
		if !info.Mode().IsRegular() {
			return false, fmt.Errorf("%s is not a regular file", src+suffix)
		}
		before[i] = info
		if err := copyFile(src+suffix, dst+suffix); err != nil {
			return false, err
		}
	}
	for i, suffix := range suffixes {
		info, err := os.Lstat(src + suffix)
		switch {
		case errors.Is(err, fs.ErrNotExist):
			if before[i] != nil {
				return false, nil
			}
		case err != nil:
			return false, err
		case before[i] == nil || info.Size() != before[i].Size() || !info.ModTime().Equal(before[i].ModTime()):
			return false, nil
		}
	}
	return true, nil
}

// copyFile writes the content of src to dst, a new file only its owner reads.
func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	_, err = io.Copy(out, in)
	if cerr := out.Close(); err == nil {
		err = cerr
	}
	return err
}

// recoverDatabase opens a private copy for writing, so that SQLite replays its log or rolls its journal back.
func recoverDatabase(ctx context.Context, file string) error {
	db, err := sql.Open("sqlite", "file:"+uriPath(file)+"?mode=rw&_pragma=busy_timeout("+strconv.Itoa(busyTimeoutMS)+")")
	if err != nil {
		return err
	}
	var n int
	err = db.QueryRowContext(ctx, "SELECT count(*) FROM sqlite_schema").Scan(&n)
	if cerr := db.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return fmt.Errorf("recover the copy: %w", err)
	}
	return nil
}

// IsBusy says an error is SQLite giving up on a lock somebody else holds.
func IsBusy(err error) bool {
	var e *sqlite.Error
	if !errors.As(err, &e) {
		return false
	}
	code := e.Code() & 0xff
	return code == 5 || code == 6 // SQLITE_BUSY, SQLITE_LOCKED
}

// Check opens the database file read-only and describes it; with o.Integrity a database that fails PRAGMA integrity_check
// is an error.
func Check(ctx context.Context, file string, o Options) (Summary, error) {
	if err := regular(file); err != nil {
		return Summary{}, err
	}
	db, err := open(file)
	if err != nil {
		return Summary{}, err
	}
	defer db.Close()
	var sum Summary
	if err := db.QueryRowContext(ctx, "SELECT sqlite_version(), (SELECT page_size FROM pragma_page_size), (SELECT page_count FROM pragma_page_count)").
		Scan(&sum.SQLiteVersion, &sum.PageSize, &sum.PageCount); err != nil {
		return Summary{}, fmt.Errorf("read %s: %w", file, err)
	}
	names, err := tables(ctx, db)
	if err != nil {
		return Summary{}, fmt.Errorf("list the tables of %s: %w", file, err)
	}
	sum.Tables = len(names)
	if o.Integrity {
		if err := integrity(ctx, db); err != nil {
			return Summary{}, fmt.Errorf("%s: %w", file, err)
		}
		sum.Integrity = "ok"
	}
	if o.Rows {
		if len(names) > MaxTables {
			names, sum.RowsCapped = names[:MaxTables], true
		}
		for _, name := range names {
			var n int64
			if err := db.QueryRowContext(ctx, `SELECT count(*) FROM "`+strings.ReplaceAll(name, `"`, `""`)+`"`).Scan(&n); err != nil {
				return Summary{}, fmt.Errorf("count the rows of %s: %w", name, err)
			}
			sum.Rows = append(sum.Rows, TableRows{Name: name, Rows: n})
		}
	}
	// The size last: the file a check reads is the one it measured.
	info, err := os.Stat(file)
	if err != nil {
		return Summary{}, err
	}
	sum.SizeBytes = info.Size()
	return sum, nil
}

// regular refuses a path that is not an existing regular file: opening a missing one would create an empty database.
func regular(file string) error {
	info, err := os.Stat(file)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return fmt.Errorf("%s is not a regular file", file)
	}
	return nil
}

// open opens a database file read-only, on one connection, with the pragmas given ("query_only(1)") besides the busy
// timeout.
func open(file string, pragmas ...string) (*sql.DB, error) {
	dsn := "file:" + uriPath(file) + "?mode=ro&_pragma=busy_timeout(" + strconv.Itoa(busyTimeoutMS) + ")"
	for _, p := range pragmas {
		dsn += "&_pragma=" + p
	}
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	return db, nil
}

// uriPath escapes what a SQLite URI filename reads as syntax.
func uriPath(p string) string {
	return strings.NewReplacer("%", "%25", "?", "%3f", "#", "%23").Replace(p)
}

// tables lists the tables of the database in the byte order of their names, SQLite's own left out.
func tables(ctx context.Context, db *sql.DB) ([]string, error) {
	rows, err := db.QueryContext(ctx, `SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite\_%' ESCAPE '\' ORDER BY name COLLATE BINARY`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return nil, err
		}
		out = append(out, name)
	}
	return out, rows.Err()
}

// integrity runs PRAGMA integrity_check: it answers one row "ok", or the problems it found.
func integrity(ctx context.Context, db *sql.DB) error {
	rows, err := db.QueryContext(ctx, "PRAGMA integrity_check(10)")
	if err != nil {
		return fmt.Errorf("integrity check: %w", err)
	}
	defer rows.Close()
	var found []string
	for rows.Next() {
		var line string
		if err := rows.Scan(&line); err != nil {
			return fmt.Errorf("integrity check: %w", err)
		}
		found = append(found, line)
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("integrity check: %w", err)
	}
	if len(found) == 1 && found[0] == "ok" {
		return nil
	}
	if len(found) == 0 {
		return errors.New("integrity check: no answer")
	}
	return fmt.Errorf("integrity check failed: %s", strings.Join(found, "; "))
}

func parseOwner(owner string) (uid, gid int, err error) {
	u, g, ok := strings.Cut(owner, ":")
	if uid, err = strconv.Atoi(u); err == nil && ok {
		gid, err = strconv.Atoi(g)
	}
	if err != nil || !ok || uid < 0 || gid < 0 {
		return 0, 0, fmt.Errorf("owner %q is not uid:gid", owner)
	}
	return uid, gid, nil
}
