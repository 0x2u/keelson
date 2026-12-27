package databases

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"filippo.io/age"

	"github.com/0x2u/keelson/agent/internal/model"
)

const (
	// maxRowCountTables caps the final row-count line.
	maxRowCountTables = 50
	maxRestoreLines   = 200
	maxTargetLen      = 63
)

var targetPattern = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]{0,62}$`)

// ValidTarget reports whether name is a plain identifier a restore may create.
func ValidTarget(name string) bool { return targetPattern.MatchString(name) }

// RestoreRequest asks for one backup to be restored. Identity is the age secret key that can read it: it is held in
// memory for the run and is never logged, stored, written to disk or passed to a container.
type RestoreRequest struct {
	Database model.Ref
	Backup   string
	Identity string
	// Target is the database to restore into; empty means a new "<database>_restore_<YYYYMMDD>". A sqlite file or a volume
	// is only restored over itself: Target is empty or the service's reference.
	Target string
	// Overwrite and Confirm are both needed to restore over the live data: Confirm must be the database's name, or the
	// service's reference for a sqlite file or a volume.
	Overwrite bool
	Confirm   string
}

// RestoreStarted is what a accepted restore reports at once.
type RestoreStarted struct {
	RunID  string
	Target string
}

// restoreJob is a validated request: the identity is parsed, the target resolved.
type restoreJob struct {
	key      string
	identity age.Identity
	target   string
	live     bool
}

// Restore checks a request and starts the restore in the background. It refuses before any run exists when the
// request is wrong: an unknown backup, a key that is not an age key, a target that is not a plain name, the live
// data without overwrite and its confirmation, or a restore already running for this database. A restore over a sqlite
// file or a volume also refuses when a service that mounts it is being deployed. The run is recorded in the store under
// the database's reference with the Trigger TriggerRestore.
func (s *Service) Restore(ctx context.Context, req RestoreRequest) (RestoreStarted, error) {
	db, err := s.database(req.Database)
	if err != nil {
		return RestoreStarted{}, err
	}
	if db, err = s.connect(db); err != nil {
		return RestoreStarted{}, err
	}
	if db.Backups == nil {
		return RestoreStarted{}, &RequestError{fmt.Sprintf("database %s has no backup section: there is nothing to restore from", db.Ref)}
	}
	if !isKeyOf(db, req.Backup) {
		return RestoreStarted{}, &RequestError{"backup is not the key of a backup of this database"}
	}
	id, err := parseIdentity(req.Identity)
	if err != nil {
		return RestoreStarted{}, err
	}

	job := restoreJob{key: req.Backup, identity: id, target: req.Target}
	if fileEngine(db.Engine) {
		job.target, job.live = db.Ref.String(), true
		if req.Target != "" && req.Target != job.target {
			return RestoreStarted{}, &RequestError{fmt.Sprintf("a %s database is restored over its own files: leave the target empty", db.Engine)}
		}
		if !req.Overwrite || req.Confirm != job.target {
			return RestoreStarted{}, &RequestError{fmt.Sprintf("restoring over the live data needs overwrite: true and confirm: %q", job.target)}
		}
	} else {
		if job.target == "" {
			job.target = defaultTarget(db.Database, s.now())
		}
		job.live = job.target == db.Database
		switch {
		case job.live:
			if !req.Overwrite || req.Confirm != db.Database {
				return RestoreStarted{}, &RequestError{fmt.Sprintf("restoring over the live database needs overwrite: true and confirm: %q", db.Database)}
			}
		case !targetPattern.MatchString(job.target):
			return RestoreStarted{}, &RequestError{fmt.Sprintf("target must match %s", targetPattern)}
		}
	}

	unlock, err := s.lockTarget(db.Ref)
	if err != nil {
		return RestoreStarted{}, err
	}
	done := unlock
	if fileEngine(db.Engine) {
		release, err := s.holdServices(ctx, db)
		if err != nil {
			unlock()
			return RestoreStarted{}, err
		}
		done = func() { release(); unlock() }
	}
	runID, err := s.background(ctx, db.Ref, TriggerRestore, done, func(ctx context.Context, runID string, out func(string)) error {
		if fileEngine(db.Engine) {
			return s.restoreFiles(ctx, db, runID, job, out)
		}
		return s.restore(ctx, db, job, out)
	}, "backup", job.key, "target", job.target)
	if err != nil {
		return RestoreStarted{}, err
	}
	return RestoreStarted{RunID: runID, Target: job.target}, nil
}

// isKeyOf says a key is that of a backup of this database, taken by its engine.
func isKeyOf(db resolved, key string) bool {
	_, ok := ParseKey(db.Name, key)
	return ok && strings.HasSuffix(key, suffixOf(db.Engine))
}

// parseIdentity reads an age secret key, post-quantum or not.
func parseIdentity(secret string) (age.Identity, error) {
	secret = strings.TrimSpace(secret)
	var id age.Identity
	var err error
	if strings.HasPrefix(secret, "AGE-SECRET-KEY-PQ-") {
		id, err = age.ParseHybridIdentity(secret)
	} else {
		id, err = age.ParseX25519Identity(secret)
	}
	if err != nil {
		return nil, &RequestError{"identity must be an age secret key (AGE-SECRET-KEY-1...)"}
	}
	return id, nil
}

// restoreFiles restores a sqlite file or a volume over its live files.
func (s *Service) restoreFiles(ctx context.Context, db resolved, runID string, job restoreJob, out func(string)) error {
	out(fmt.Sprintf("restoring %s over %s", job.key, describeFiles(db)))
	if err := s.ensureImage(ctx, agentImage, out); err != nil {
		return err
	}
	dir, remove, err := s.stage()
	if err != nil {
		return err
	}
	defer remove()
	if err := s.stageFiles(ctx, db, job.key, job.identity, dir, out); err != nil {
		return err
	}
	if err := s.overwriteFiles(ctx, db, runID, dir, out); err != nil {
		return err
	}
	out(fmt.Sprintf("restored %s over %s", job.key, describeFiles(db)))
	return nil
}

// defaultTarget names the database a restore creates when none is asked for. The name is made a plain identifier.
func defaultTarget(database string, now time.Time) string {
	return identWithSuffix(database, "_restore_"+now.UTC().Format("20060102"))
}

// identWithSuffix is database made a plain identifier (a name that starts with a digit gets a prefix), cut so that with the
// suffix it fits a database name.
func identWithSuffix(database, suffix string) string {
	base := strings.Map(func(r rune) rune {
		if r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '_' {
			return r
		}
		return '_'
	}, database)
	if base[0] >= '0' && base[0] <= '9' {
		base = "db_" + base
	}
	if len(base)+len(suffix) > maxTargetLen {
		base = base[:maxTargetLen-len(suffix)]
	}
	return base + suffix
}

func (s *Service) endRestore(ref model.Ref) {
	s.mu.Lock()
	delete(s.restoring, ref)
	s.mu.Unlock()
}

// output keeps the last lines of a run.
type output struct {
	mu    sync.Mutex
	lines []string
}

func (o *output) add(line string) {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.lines = append(o.lines, line)
	if len(o.lines) > maxRestoreLines {
		o.lines = o.lines[len(o.lines)-maxRestoreLines:]
	}
}

func (o *output) String() string {
	o.mu.Lock()
	defer o.mu.Unlock()
	return strings.Join(o.lines, "\n")
}

// stagedDump is a backup fetched, decrypted and checked, waiting in a private staging directory to be loaded.
type stagedDump struct {
	dir, image string
	entries    int
}

// stageDump brings a backup to the point where it can be restored: the client image is there, the object is fetched from
// the first destination that has it, decrypted with the identity and read to its end. Nothing on the
// server is touched. The caller removes the staging directory with the returned function once it is done with the dump;
// on an error it is removed here and the function is nil.
func (s *Service) stageDump(ctx context.Context, db resolved, key string, identity age.Identity, out func(string)) (d stagedDump, cleanup func(), err error) {
	dests, err := s.newDests(db.Backups)
	if err != nil {
		return d, nil, err
	}
	if d.image, err = s.clientImage(ctx, db); err != nil {
		return d, nil, err
	}
	if err := s.ensureImage(ctx, d.image, out); err != nil {
		return d, nil, err
	}
	dir, remove, err := s.stage()
	if err != nil {
		return d, nil, err
	}
	d.dir = dir
	defer func() {
		if err != nil {
			remove()
		}
	}()

	if err = fetch(ctx, dests, key, identity, d.dir); err != nil {
		return d, nil, err
	}
	out("the backup is fetched and decrypted")

	// Nothing is created or dropped before the dump is known to be readable.
	info, err := s.verifyDump(ctx, db, d.image, d.dir)
	if err != nil {
		return d, nil, err
	}
	d.entries = info.objects
	if info.behind() {
		// Written by tools that were behind their server: only a PostgreSQL as recent as that server is sure to read it.
		s.refreshTools(ctx, d.image, info, out)
	}
	out(fmt.Sprintf("the dump is verified: %d objects", d.entries))
	return d, remove, nil
}

// fetch brings a backup into dir/dump, decrypted with the identity: from the first destination that has it. The encrypted
// copy is removed once it is decrypted.
func fetch(ctx context.Context, dests []namedDest, key string, identity age.Identity, dir string) error {
	encrypted := filepath.Join(dir, "dump.age")
	var getErr error
	for _, dest := range dests { // every destination holds every backup: the first that answers will do
		if getErr = dest.dest.Get(ctx, key, encrypted); getErr == nil {
			break
		}
	}
	if getErr != nil {
		return fmt.Errorf("fetch %s: %w", key, getErr)
	}
	if err := decryptFile(encrypted, filepath.Join(dir, "dump"), identity); err != nil {
		return err
	}
	return os.Remove(encrypted)
}

// createDatabase creates an empty database on the server.
func (s *Service) createDatabase(ctx context.Context, db resolved, d stagedDump, name string) error {
	if db.Engine == engineMySQL {
		return s.mysql.CreateDatabase(ctx, db.Ref, name)
	}
	create := append([]string{"psql"}, conn(db, "postgres")...)
	create = append(create, "-X", "-v", "ON_ERROR_STOP=1", "-c", `CREATE DATABASE "`+name+`"`)
	_, err := s.pg(ctx, db, d.image, nil, create)
	return err
}

// dropDatabase removes a database if it exists.
func (s *Service) dropDatabase(ctx context.Context, db resolved, image, name string) error {
	if db.Engine == engineMySQL {
		return s.mysql.DropDatabase(ctx, db.Ref, name)
	}
	drop := append([]string{"psql"}, conn(db, "postgres")...)
	drop = append(drop, "-X", "-v", "ON_ERROR_STOP=1", "-c", `DROP DATABASE IF EXISTS "`+name+`"`)
	_, err := s.pg(ctx, db, image, nil, drop)
	return err
}

// load loads the staged dump into target. Into the live database it replaces what is there.
func (s *Service) load(ctx context.Context, db resolved, d stagedDump, target string, live bool) ([]string, error) {
	if db.Engine == engineMySQL {
		return s.loadMySQL(ctx, db, d, target, live)
	}
	restore := append([]string{"pg_restore"}, conn(db, target)...)
	restore = append(restore, "--exit-on-error", "--no-owner", "--no-privileges")
	if live {
		// One transaction: a failure leaves the live database as it was instead of half dropped and half restored.
		restore = append(restore, "--clean", "--if-exists", "--single-transaction")
	}
	restore = append(restore, "/in/dump")
	lines, err := s.pg(ctx, db, d.image, []string{d.dir + ":/in:ro"}, restore)
	if err != nil {
		err = fmt.Errorf("pg_restore: %w", err)
	}
	return lines, err
}

func (s *Service) restore(ctx context.Context, db resolved, job restoreJob, out func(string)) error {
	out(fmt.Sprintf("restoring %s into %s on %s:%d", job.key, job.target, db.Host, db.Port))
	d, cleanup, err := s.stageDump(ctx, db, job.key, job.identity, out)
	if err != nil {
		return err
	}
	defer cleanup()

	// Over the live database nothing can be undone by this restore alone: a backup of what is there now comes first, and
	// without it nothing is overwritten.
	if job.live {
		out("taking a safety backup of the live database before it is overwritten")
		if err := s.doBackup(ctx, db, KindPreRestore, out); err != nil {
			return fmt.Errorf("the safety backup before the restore failed, so nothing was overwritten: %w", err)
		}
	}

	created := false
	if !job.live {
		if err := s.createDatabase(ctx, db, d, job.target); err != nil {
			if strings.Contains(err.Error(), "already exists") {
				return fmt.Errorf("database %s already exists: nothing was changed, pick another target", job.target)
			}
			return fmt.Errorf("create database %s: %w", job.target, err)
		}
		created = true
		out("created database " + job.target)
	}

	lines, err := s.load(ctx, db, d, job.target, job.live)
	for _, l := range lines {
		out(l)
	}
	if err != nil {
		if created {
			return fmt.Errorf("%w (database %s was created and is left as it is)", err, job.target)
		}
		return err
	}
	out(fmt.Sprintf("restored %s into %s", job.key, job.target))
	out(s.rowCounts(ctx, db, d.image, job.target))
	return nil
}

// rowCounts is the last line of a restore: the rows of each table of the public schema, to compare with the source.
// It never fails the restore, which has already succeeded.
func (s *Service) rowCounts(ctx context.Context, db resolved, image, target string) string {
	if db.Engine == engineMySQL {
		found, total, err := s.mysqlCounts(ctx, db, target, maxRowCountTables)
		if err != nil {
			return "row counts unavailable: " + err.Error()
		}
		counts := make([]string, len(found))
		for i, c := range found {
			counts[i] = fmt.Sprintf("%s=%d", c.name, c.rows)
		}
		return countLine(counts, total, "")
	}
	query := `select case when table_schema = 'public' then table_name else table_schema || '.' || table_name end || '|' || (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', table_schema, table_name), false, true, '')))[1]::text || '|' || count(*) over () ` +
		`from information_schema.tables where table_schema not in ('pg_catalog', 'information_schema', 'pg_toast') and table_type = 'BASE TABLE' order by table_schema, table_name limit ` + strconv.Itoa(maxRowCountTables)
	cmd := append([]string{"psql"}, conn(db, target)...)
	cmd = append(cmd, "-X", "-At", "-v", "ON_ERROR_STOP=1", "-c", query)
	lines, err := s.pg(ctx, db, image, nil, cmd)
	if err != nil {
		return "row counts unavailable: " + err.Error()
	}
	var counts []string
	total := 0
	for _, l := range lines {
		rest, totalText, ok1 := cutLast(strings.TrimSpace(l), "|")
		name, rows, ok2 := cutLast(rest, "|")
		n, err := strconv.Atoi(totalText)
		if !ok1 || !ok2 || err != nil {
			continue
		}
		total = n
		counts = append(counts, name+"="+rows)
	}
	return countLine(counts, total, ", public ones by name, the others as schema.table")
}

// countLine is the line of the row counts of a database that has total tables; how says how they are named.
func countLine(counts []string, total int, how string) string {
	if len(counts) == 0 {
		return "row counts: no table"
	}
	head := fmt.Sprintf("row counts (%d tables%s)", total, how)
	if total > len(counts) {
		head = fmt.Sprintf("row counts (first %d of %d tables%s)", len(counts), total, how)
	}
	return head + ": " + strings.Join(counts, ", ")
}

func cutLast(s, sep string) (before, after string, ok bool) {
	i := strings.LastIndex(s, sep)
	if i < 0 {
		return s, "", false
	}
	return s[:i], s[i+len(sep):], true
}
