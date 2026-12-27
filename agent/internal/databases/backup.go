package databases

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

const (
	// spaceFactor is how many times the size of the last backup a free filesystem must hold before a dump starts: the plain
	// dump in staging, the encrypted copy beside it, and some margin for a database that grew.
	spaceFactorNum, spaceFactorDen = 5, 2
	// recentBackup is how young another backup of the database must be for a deployment to reuse it instead of dumping again.
	recentBackup = 2 * time.Minute
	// backupWait is how long a backup waits for another backup of the same database to end before it gives up.
	backupWait = 10 * time.Minute
)

// Backup dumps a database, checks the dump can be read, encrypts it, stores it, checks the stored copy and applies
// the retention rules. Nothing is stored unless the dump was verified. Every line it writes to out goes to the run
// output of the job; the summary is last, because the store keeps the tail of the output. It is the scheduled (and
// manual) backup: one backup of a database runs at a time, so a second one waits for the first. The scheduler calls it
// (jobs.Backups) and records the run under the database's reference.
func (s *Service) Backup(ctx context.Context, ref model.Ref, out func(line string)) error {
	return s.runBackup(ctx, ref, KindScheduled, out)
}

// BackupBeforeDeploy is the backup of a `backup` step. It is the same backup, kept apart (keep_pre_deploy), and it
// reuses a backup of the database taken in the last two minutes by anyone else (the nightly one finishing as a deployment
// starts): a deployment never waits for a second dump of data that has not moved.
func (s *Service) BackupBeforeDeploy(ctx context.Context, ref model.Ref, out func(line string)) error {
	return s.runBackup(ctx, ref, KindPreDeploy, out)
}

func (s *Service) runBackup(ctx context.Context, ref model.Ref, kind string, out func(line string)) error {
	db, err := s.database(ref)
	if err != nil {
		return err
	}
	if db, err = s.connect(db); err != nil {
		return err
	}
	if err := s.waitBackup(ctx, ref, out); err != nil {
		return err
	}
	defer s.endBackup(ref)
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	defer context.AfterFunc(s.ctx, cancel)() // the agent's shutdown cancels a backup in flight
	return s.doBackup(ctx, db, kind, out)
}

// waitBackup registers a backup of the database once no other one runs for it (two dumps at once only slow each other
// down and take twice the disk). A restore of the same database is refused at once, as before.
func (s *Service) waitBackup(ctx context.Context, ref model.Ref, out func(string)) error {
	deadline := time.NewTimer(backupWait)
	defer deadline.Stop()
	told := false
	for {
		err := s.beginBackup(ref)
		if !errors.Is(err, errBackupRunning) {
			return err
		}
		if !told {
			out("another backup of this database is running: waiting for it to end")
			told = true
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-deadline.C:
			return fmt.Errorf("backup of %s: %w", ref, ErrBackupBusy)
		case <-time.After(250 * time.Millisecond):
		}
	}
}

// doBackup is the backup itself, with the database already registered as being backed up (or restored, for the safety
// backup a restore takes before it overwrites anything).
func (s *Service) doBackup(ctx context.Context, db resolved, kind string, out func(line string)) error {
	b := db.Backups
	if b == nil {
		return fmt.Errorf("database %s has no backup section", db.Ref)
	}
	if len(b.Recipients) == 0 {
		return errors.New(model.NoBackupKey)
	}
	started := s.now()

	dests, err := s.newDests(b)
	if err != nil {
		return err
	}
	existing, err := dests[0].dest.List(ctx, db.Name+"/")
	if err != nil {
		return classify(ErrDestination, err)
	}
	known := backupsOf(db.Name, existing)
	if kind == KindPreDeploy && len(known) > 0 && started.Sub(known[0].CreatedAt) >= 0 && started.Sub(known[0].CreatedAt) < recentBackup {
		out(fmt.Sprintf("reusing %s, taken %s ago: the data has not moved since", known[0].Key, started.Sub(known[0].CreatedAt).Round(time.Second)))
		return nil
	}
	image, err := s.toolImage(ctx, db)
	if err != nil {
		return err
	}
	if err := s.ensureImage(ctx, image, out); err != nil {
		return err
	}
	dir, cleanup, err := s.stage()
	if err != nil {
		return err
	}
	defer cleanup()
	if err := s.requireSpace(dir, b, known); err != nil {
		return err
	}
	if db.Engine == engineVolume && len(known) == 0 {
		if err := s.requireVolumeSpace(ctx, db, dir); err != nil {
			return err
		}
	}

	// The dump is dir/dump, read back and checked before anything is stored; content says what it holds.
	var content string
	content, err = s.dump(ctx, db, image, dir, out)
	if errors.Is(err, errNoObject) {
		// A new database, before its first migration or before what was saved elsewhere is restored into it. One that has
		// backups and is empty lost its data: that is told, not saved over.
		if kind == KindPreRestore || len(known) == 0 {
			out("the database is empty: there is nothing to save")
			return nil
		}
		return fmt.Errorf("the database is empty although it has backups: restore one of them (%w)", err)
	}
	if err != nil {
		return err
	}
	dumped := s.now()
	dump := filepath.Join(dir, "dump")
	info, err := os.Stat(dump)
	if err != nil {
		return fmt.Errorf("dump: %w", err)
	}

	encrypted := filepath.Join(dir, "dump.age")
	encSize, err := encryptFile(dump, encrypted, b.Recipients)
	if err != nil {
		return fmt.Errorf("encrypt: %w", err)
	}
	if err := os.Remove(dump); err != nil { // the plaintext does not wait for the end of the run
		return fmt.Errorf("remove the plaintext dump: %w", err)
	}

	keyAt := func(t time.Time) string { return backupKey(db.Name, kind, suffixOf(db.Engine), t) }
	key, err := putNew(ctx, dests, keyAt, started, encrypted, out)
	if err != nil {
		return fmt.Errorf("upload %s: %w", key, err)
	}
	uploaded := s.now()

	var retention []string
	for _, d := range dests {
		summary := s.applyRetention(ctx, d.dest, db, key, out)
		if len(dests) > 1 {
			summary = d.name + ": " + summary
		}
		retention = append(retention, summary)
	}

	out(fmt.Sprintf("backup %s: %s, %s plain, %s encrypted; dump %s, upload %s, upload verified; %s",
		key, content, size(info.Size()), size(encSize), dumped.Sub(started).Round(time.Second), uploaded.Sub(dumped).Round(time.Second), strings.Join(retention, "; ")))
	return nil
}

// dump writes the database into dir/dump, a pg_dump, a mysqldump, a copy of the file or an archive of the volume, and reads it back.
// It says what the dump holds.
func (s *Service) dump(ctx context.Context, db resolved, image, dir string, out func(string)) (string, error) {
	switch db.Engine {
	case engineSQLite:
		return s.snapshotSQLite(ctx, db, image, dir, out)
	case engineVolume:
		return s.snapshotVolume(ctx, db, image, dir, out)
	case engineMySQL:
		return s.dumpMySQL(ctx, db, dir, out)
	}
	return s.dumpPostgres(ctx, db, image, dir, out)
}

// dumpPostgres is pgDump, made again when its tools were behind the server and newer ones could be had.
func (s *Service) dumpPostgres(ctx context.Context, db resolved, image, dir string, out func(string)) (string, error) {
	info, err := s.pgDump(ctx, db, image, dir, out)
	if err == nil && info.behind() && s.refreshTools(ctx, image, info, out) {
		info, err = s.pgDump(ctx, db, image, dir, out)
	}
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("%d objects in the dump", info.objects), nil
}

// pgDump runs pg_dump into dir/dump and reads the dump back (verifyDump).
func (s *Service) pgDump(ctx context.Context, db resolved, image, dir string, out func(string)) (dumpInfo, error) {
	out(fmt.Sprintf("dumping %s (%s:%d) with %s", db.Database, db.Host, db.Port, image))
	dumpCmd := append([]string{"pg_dump"}, conn(db, db.Database)...)
	dumpCmd = append(dumpCmd, "--format=custom", "--compress=6", "--no-owner", "--no-privileges", "--file", "/out/dump")
	lines, err := s.pg(ctx, db, image, []string{dir + ":/out"}, dumpCmd)
	for _, l := range lines {
		out(l)
	}
	if err != nil {
		return dumpInfo{}, fmt.Errorf("dump: %w", err)
	}
	info, err := os.Stat(filepath.Join(dir, "dump"))
	if err != nil {
		return dumpInfo{}, fmt.Errorf("dump: %w", err)
	}
	if info.Size() == 0 {
		return dumpInfo{}, errors.New("dump: pg_dump wrote an empty file")
	}
	return s.verifyDump(ctx, db, image, dir)
}

// requireSpace refuses a dump that the disk could not hold: Postgres and Docker share the volume the staging directory and
// a local destination live on, and a backup that fills it takes the database down with it. The room needed is a multiple of
// the last backup's size (with none to compare with, nothing is known and nothing is refused).
func (s *Service) requireSpace(staging string, b *model.Backups, known []Backup) error {
	if len(known) == 0 || known[0].SizeBytes == 0 {
		return nil
	}
	need := uint64(known[0].SizeBytes) * spaceFactorNum / spaceFactorDen
	paths := []string{staging}
	for _, d := range s.destinations(b) {
		if d.Local != "" {
			paths = append(paths, d.Local)
		}
	}
	for _, p := range paths {
		free, err := freeSpace(p)
		if err != nil {
			continue // not measurable here: the dump will fail by itself if the disk is full
		}
		if free < need {
			return fmt.Errorf("not enough free space on %s: %s free, and a backup needs about %s (2.5 times the last one, %s): free some, or the dump would fill the disk the database shares", p, size(int64(free)), size(int64(need)), size(known[0].SizeBytes))
		}
	}
	return nil
}

// freeSpace is freeBytes; a variable so that a test can say how much room there is.
var freeSpace = freeBytes

// freeBytes is the space an unprivileged process can still use on the filesystem holding path (or, for a directory that
// does not exist yet, the nearest parent that does).
func freeBytes(path string) (uint64, error) {
	for {
		var st syscall.Statfs_t
		err := syscall.Statfs(path, &st)
		if err == nil {
			return uint64(st.Bavail) * uint64(st.Bsize), nil
		}
		parent := filepath.Dir(path)
		if !os.IsNotExist(err) || parent == path {
			return 0, err
		}
		path = parent
	}
}

// maxKeyAttempts bounds how many keys putNew tries.
const maxKeyAttempts = 10

// namedDest is a destination with the name an operator knows it by.
type namedDest struct {
	dest Destination
	name string
}

// putNew stores the file under the key of a backup taken at t, in every destination, and returns the key it used. A backup never replaces an object (Put refuses with ErrExists), and a taken key is rare: the clock was set back,
// or someone copied a file in. Then the next second is tried, up to maxKeyAttempts keys, and the run fails if they are all
// taken. The key stays in the naming scheme, so listing, restore and retention treat it like any other backup.
//
// The same key is used everywhere. When a later destination fails, the copies already stored are removed again: a backup
// that is not where it was promised to be is not a backup of record.
func putNew(ctx context.Context, dests []namedDest, keyAt func(time.Time) string, t time.Time, src string, out func(string)) (string, error) {
	var key string
	stored := false
	for i := range maxKeyAttempts {
		key = keyAt(t.Add(time.Duration(i) * time.Second))
		err := dests[0].dest.Put(ctx, key, src)
		if errors.Is(err, ErrExists) {
			out(fmt.Sprintf("%s already exists and is kept: trying the next second", key))
			continue
		}
		if err != nil {
			return key, err
		}
		stored = true
		break
	}
	if !stored {
		return key, fmt.Errorf("%d keys in a row are taken: %w", maxKeyAttempts, ErrExists)
	}
	for i, d := range dests[1:] {
		if err := d.dest.Put(ctx, key, src); err != nil {
			for _, done := range dests[:i+1] {
				if derr := done.dest.Delete(context.WithoutCancel(ctx), key); derr != nil {
					out(fmt.Sprintf("could not remove the copy in %s after the failure in %s: %v", done.name, d.name, derr))
				}
			}
			return key, fmt.Errorf("%s: %w", d.name, err)
		}
	}
	return key, nil
}

// errNoObject is a dump that holds nothing: the database is empty.
var errNoObject = errors.New("verify the dump: there is no object in it")

// verifyDump reads the dump back with pg_restore: a file pg_restore cannot read, one with nothing in it, and one that is cut
// short are not backups. First its table of contents is listed, then all of its data is read (to /dev/null): the list alone
// comes from the head of the file, and a dump truncated at 60% still listed. It returns what the list says.
func (s *Service) verifyDump(ctx context.Context, db resolved, image, dir string) (dumpInfo, error) {
	if db.Engine == engineMySQL {
		objects, err := readMySQLDump(filepath.Join(dir, "dump"), io.Discard)
		return dumpInfo{objects: objects}, err
	}
	lines, err := s.pg(ctx, db, image, []string{dir + ":/out:ro"}, []string{"pg_restore", "--list", "/out/dump"})
	if err != nil {
		return dumpInfo{}, fmt.Errorf("verify the dump: %w", err)
	}
	info := readTOC(lines)
	if info.objects == 0 {
		return info, errNoObject
	}
	if _, err := s.pg(ctx, db, image, []string{dir + ":/out:ro"}, []string{"pg_restore", "-f", "/dev/null", "/out/dump"}); err != nil {
		return dumpInfo{}, fmt.Errorf("verify the dump: its data cannot be read to the end (%w)", err)
	}
	return info, nil
}

// applyRetention deletes the backups the retention rules no longer keep: the scheduled ones by keep and keep_days, the ones
// taken before a deployment or before a restore by keep_pre_deploy, each kind apart so that one never pushes another out. The
// backup just made (fresh) is never deleted, whatever its date says: the date comes from the clock, and a clock set back would
// otherwise make the new backup the oldest. A failure here never fails the backup: it is reported in the output.
func (s *Service) applyRetention(ctx context.Context, dest Destination, db resolved, fresh string, out func(string)) string {
	objects, err := dest.List(ctx, db.Name+"/")
	if err != nil {
		out("retention: could not list the backups: " + err.Error())
		return "retention skipped"
	}
	backups := backupsOf(db.Name, objects)
	var failed []string
	deleted := 0
	drop := expired(ofKind(backups, KindScheduled), db.Backups.KeepCount(), db.Backups.KeepDays, s.now())
	keepPre := db.Backups.KeepPreDeployCount()
	if keepPre <= 0 {
		keepPre = model.DefaultBackupKeepPreDeploy
	}
	for _, kind := range []string{KindPreDeploy, KindPreRestore} {
		drop = append(drop, expired(ofKind(backups, kind), keepPre, 0, s.now())...)
	}
	for _, e := range drop {
		if e.Key == fresh {
			continue
		}
		if err := dest.Delete(ctx, e.Key); err != nil {
			out(fmt.Sprintf("retention: could not delete %s: %v", e.Key, err))
			failed = append(failed, e.Key)
			continue
		}
		deleted++
	}
	summary := fmt.Sprintf("retention kept %d, deleted %d", len(backups)-deleted, deleted)
	if len(failed) > 0 {
		summary += fmt.Sprintf(", %d could not be deleted", len(failed))
	}
	return summary
}

// size formats a byte count for a person.
func size(n int64) string {
	const unit = 1024
	if n < unit {
		return fmt.Sprintf("%d B", n)
	}
	div, exp := int64(unit), 0
	for m := n / unit; m >= unit; m /= unit {
		div *= unit
		exp++
	}
	return strings.TrimSuffix(fmt.Sprintf("%.1f", float64(n)/float64(div)), ".0") + " " + string("KMGTPE"[exp]) + "iB"
}
