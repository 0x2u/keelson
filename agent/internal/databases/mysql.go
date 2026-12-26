package databases

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"

	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/platformdb"
)

// A backup of a MySQL database is what mysqldump writes, compressed: the statements that make its tables, their rows, its
// views, routines, triggers and events again.

// mysqlClient is a command of the MySQL client, reading and writing UTF-8: the client of the image assumes Latin-1.
func mysqlClient(name string, db resolved, args ...string) []string {
	cmd := []string{name, "-h", db.Host, "-P", strconv.Itoa(db.Port), "-u", db.User, "--default-character-set=utf8mb4"}
	return append(cmd, args...)
}

// my runs one command in a throwaway container of the MySQL client, like pg. The password is the container's MYSQL_PWD.
func (s *Service) my(ctx context.Context, db resolved, binds, cmd []string, env ...string) ([]string, error) {
	return s.throwaway(ctx, db, docker.ContainerSpec{
		Image: platformdb.MySQLImage, Env: append([]string{"MYSQL_PWD=" + db.password.Reveal()}, env...), Cmd: cmd, Binds: binds, NetworkMode: db.Network, User: s.user,
	})
}

// myQuery runs statements on a database and returns the lines of the answers, columns separated by tabs.
func (s *Service) myQuery(ctx context.Context, db resolved, dbname, statements string) ([]string, error) {
	return s.my(ctx, db, nil, mysqlClient("mysql", db, "--connect-timeout=15", "-N", "-B", "-e", statements, dbname))
}

func (s *Service) queryMySQL(ctx context.Context, db resolved) (serverInfo, error) {
	if err := s.ensureImage(ctx, platformdb.MySQLImage, nil); err != nil {
		return serverInfo{}, err
	}
	// The sizes MySQL answers with are up to a day old unless they are asked for again.
	lines, err := s.myQuery(ctx, db, db.Database, `SET information_schema_stats_expiry = 0; `+
		`SELECT CONCAT(VERSION(), '|', (SELECT COALESCE(SUM(DATA_LENGTH + INDEX_LENGTH), 0) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()))`)
	if err != nil {
		return serverInfo{}, err
	}
	for i := len(lines) - 1; i >= 0; i-- {
		version, text, ok := strings.Cut(strings.TrimSpace(lines[i]), "|")
		n, err1 := strconv.ParseInt(text, 10, 64)
		major, err2 := strconv.Atoi(strings.SplitN(version, ".", 2)[0])
		if ok && err1 == nil && err2 == nil {
			return serverInfo{major: major, version: version, sizeBytes: n}, nil
		}
	}
	return serverInfo{}, errors.New("the server's answer to the version query could not be read")
}

// dumpMySQL runs mysqldump into dir/dump. One transaction reads every table, so the rows are those of one moment and
// nothing waits. The dump is then rewritten without the users its views, routines and triggers belong to, which only the
// superuser may name: they will belong to whoever restores them.
func (s *Service) dumpMySQL(ctx context.Context, db resolved, dir string, out func(string)) (string, error) {
	out(fmt.Sprintf("dumping %s (%s:%d) with %s", db.Database, db.Host, db.Port, platformdb.MySQLImage))
	broken, err := s.brokenViews(ctx, db)
	if err != nil {
		return "", fmt.Errorf("dump: %w", err)
	}
	dump := mysqlClient("mysqldump", db, "--single-transaction", "--quick", "--routines", "--triggers", "--events", "--no-tablespaces", "--hex-blob",
		"--max-allowed-packet=1G")
	for _, view := range broken {
		out("the view " + view + " is left out: it reads something that is not there any more")
		dump = append(dump, "--ignore-table="+db.Database+"."+view)
	}
	dump = append(dump, db.Database)
	lines, err := s.my(ctx, db, []string{dir + ":/out"}, append([]string{"bash", "-c", `set -o pipefail; "$@" | gzip -c > /out/raw`, "bash"}, dump...))
	for _, l := range lines {
		out(l)
	}
	if err != nil {
		return "", fmt.Errorf("dump: %w", err)
	}
	raw := filepath.Join(dir, "raw")
	objects, err := withoutDefiners(raw, filepath.Join(dir, "dump"))
	if err != nil {
		return "", err
	}
	if err := os.Remove(raw); err != nil {
		return "", fmt.Errorf("dump: %w", err)
	}
	return fmt.Sprintf("%d objects in the dump", objects), nil
}

var mysqlErrorLine = regexp.MustCompile(`^ERROR \d+ \(\w+\) at line (\d+): `)

// brokenViews are the views that read a table or a column that was dropped. mysqldump gives up on one, and the rows of every
// table would go unsaved with it, on the day a restore needs a copy of what is there.
func (s *Service) brokenViews(ctx context.Context, db resolved) ([]string, error) {
	views, err := s.mysqlNames(ctx, db, db.Database, "VIEW")
	if err != nil || len(views) == 0 {
		return nil, err
	}
	var script strings.Builder
	for _, view := range views {
		fmt.Fprintf(&script, "SELECT 1 FROM %s LIMIT 0;\n", myIdent(view))
	}
	cmd := mysqlClient("mysql", db, "--connect-timeout=15", "--force", db.Database)
	lines, err := s.my(ctx, db, nil, append([]string{"sh", "-c", `printf '%s' "$VIEWS" | "$@"`, "mysql"}, cmd...), "VIEWS="+script.String())
	var broken []string
	for _, l := range lines {
		if m := mysqlErrorLine.FindStringSubmatch(l); m != nil {
			if n, err := strconv.Atoi(m[1]); err == nil && n >= 1 && n <= len(views) {
				broken = append(broken, views[n-1])
			}
		}
	}
	if len(broken) == 0 {
		return nil, err
	}
	return broken, nil
}

// withoutDefiners copies a compressed dump without its DEFINER clauses, and reads it to its end like readMySQLDump.
func withoutDefiners(from, to string) (objects int, err error) {
	f, err := os.OpenFile(to, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return 0, fmt.Errorf("dump: %w", err)
	}
	defer func() {
		if cerr := f.Close(); err == nil && cerr != nil {
			err = fmt.Errorf("dump: %w", cerr)
		}
	}()
	z := gzip.NewWriter(f)
	if objects, err = readMySQLDump(from, z); err != nil {
		return 0, err
	}
	if err := z.Close(); err != nil {
		return 0, fmt.Errorf("dump: %w", err)
	}
	return objects, nil
}

const mysqlAccount = "`(?:[^`]|``)*`@`(?:[^`]|``)*`"

var (
	// definer is where mysqldump writes one, always at the head of a line: before a trigger or an event, in a view, and
	// before a routine.
	definer = regexp.MustCompile(`^(/\*!\d+ CREATE\*/ /\*!\d+ |/\*!\d+ |CREATE )DEFINER=` + mysqlAccount + ` ?`)
	// mysqlObject starts a line that makes something. A view is first made as a table, whose line is not the same.
	mysqlObject = regexp.MustCompile("^(CREATE TABLE `|CREATE (DEFINER|FUNCTION|PROCEDURE)|/\\*!\\d+ CREATE\\*/ |/\\*!50001 CREATE ALGORITHM)")
	dumpEnd     = []byte("-- Dump completed")
)

// readMySQLDump reads a compressed dump to its end, writes it to w without its DEFINER clauses, and returns how many
// objects it makes. mysqldump signs what it finished: a dump without its last line is cut short.
func readMySQLDump(path string, w io.Writer) (objects int, err error) {
	f, err := os.Open(path)
	if err != nil {
		return 0, fmt.Errorf("verify the dump: %w", err)
	}
	defer f.Close()
	z, err := gzip.NewReader(f)
	if err != nil {
		return 0, fmt.Errorf("verify the dump: %w", err)
	}
	r := bufio.NewReaderSize(z, 1<<20)
	head, complete := true, false
	for {
		// A line of rows can be longer than the buffer: it then comes in parts, and only the head of a line is looked at.
		part, err := r.ReadSlice('\n')
		if err != nil && err != io.EOF && !errors.Is(err, bufio.ErrBufferFull) {
			return 0, fmt.Errorf("verify the dump: its data cannot be read to the end (%w)", err)
		}
		if head && len(part) > 0 {
			if mysqlObject.Match(part) {
				objects++
			}
			complete = bytes.HasPrefix(part, dumpEnd) || complete && len(bytes.TrimSpace(part)) == 0
			if m := definer.FindSubmatchIndex(part); m != nil {
				if _, werr := w.Write(part[m[2]:m[3]]); werr != nil {
					return 0, fmt.Errorf("dump: %w", werr)
				}
				part = part[m[1]:]
			}
		}
		if _, werr := w.Write(part); werr != nil {
			return 0, fmt.Errorf("dump: %w", werr)
		}
		if err == io.EOF {
			break
		}
		head = err == nil
	}
	switch {
	case !complete:
		return 0, errors.New("verify the dump: it is cut short")
	case objects == 0:
		return 0, errNoObject
	}
	return objects, nil
}

// trySuffix names the database a backup is tried in before it replaces the live one.
const trySuffix = "_keelson_try"

// loadMySQL loads the staged dump into target. MySQL cannot take back a statement that makes or drops a table, so over the
// live database the dump is first loaded beside it, whole: what cannot be restored shows there, and nothing was touched.
func (s *Service) loadMySQL(ctx context.Context, db resolved, d stagedDump, target string, live bool) ([]string, error) {
	load := func(target, before string) ([]string, error) {
		// binary-mode: no command of the client is read in what is restored, and its line ends are kept as they are.
		cmd := mysqlClient("mysql", db, "--connect-timeout=15", "--max-allowed-packet=1G", "--binary-mode", target)
		return s.my(ctx, db, []string{d.dir + ":/in:ro"}, append([]string{"bash", "-c", `set -o pipefail; { printf '%s\n' "$BEFORE"; gunzip -c < /in/dump; } | "$@"`, "bash"}, cmd...), "BEFORE="+before)
	}
	if !live {
		return load(target, "")
	}
	try := identWithSuffix(db.Database, trySuffix)
	if err := s.dropDatabase(ctx, db, d.image, try); err != nil { // what a crash left
		return nil, err
	}
	err := s.createDatabase(ctx, db, d, try)
	if err == nil {
		_, err = load(try, "")
	}
	dctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), dropTimeout)
	defer cancel()
	if derr := s.dropDatabase(dctx, db, d.image, try); derr != nil && err == nil {
		err = fmt.Errorf("drop the copy %s: %w", try, derr)
	}
	if err != nil {
		return nil, fmt.Errorf("the backup was tried beside the live database, which is as it was: %w", err)
	}
	name := myIdent(target)
	lines, err := load(target, fmt.Sprintf("DROP DATABASE %s; CREATE DATABASE %s CHARACTER SET utf8mb4; USE %s;", name, name, name))
	if err != nil {
		return lines, fmt.Errorf("%w. The live database is incomplete: restore the backup taken just before", err)
	}
	return lines, nil
}

// myIdent quotes a name the catalogue gave as an identifier.
func myIdent(name string) string { return "`" + strings.ReplaceAll(name, "`", "``") + "`" }

// mysqlNames are the tables of a type in a database, in the byte order of their names.
func (s *Service) mysqlNames(ctx context.Context, db resolved, dbname, tableType string) ([]string, error) {
	lines, err := s.myQuery(ctx, db, dbname, "SELECT HEX(TABLE_NAME) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = '"+tableType+"' ORDER BY HEX(TABLE_NAME)")
	if err != nil {
		return nil, err
	}
	var names []string
	for _, l := range lines {
		if raw, err := hex.DecodeString(strings.TrimSpace(l)); err == nil && len(raw) > 0 {
			names = append(names, string(raw))
		}
	}
	return names, nil
}

// mysqlCounts counts the rows of the tables of a database, at most limit of them, in the byte order of their names, and
// says how many tables there are.
func (s *Service) mysqlCounts(ctx context.Context, db resolved, dbname string, limit int) (counts []tableCount, total int, err error) {
	names, err := s.mysqlNames(ctx, db, dbname, "BASE TABLE")
	if err != nil {
		return nil, 0, err
	}
	total = len(names)
	names = names[:min(total, limit)]
	if len(names) == 0 {
		return nil, total, nil
	}
	var selects []string
	for i, name := range names {
		selects = append(selects, fmt.Sprintf("SELECT %d, COUNT(*) FROM %s", i, myIdent(name)))
	}
	lines, err := s.myQuery(ctx, db, dbname, strings.Join(selects, "; "))
	if err != nil {
		return nil, 0, err
	}
	for _, l := range lines {
		at, rows, ok := strings.Cut(strings.TrimSpace(l), "\t")
		i, err1 := strconv.Atoi(at)
		n, err2 := strconv.ParseInt(rows, 10, 64)
		if ok && err1 == nil && err2 == nil && i < len(names) {
			counts = append(counts, tableCount{names[i], n})
		}
	}
	return counts, total, nil
}
