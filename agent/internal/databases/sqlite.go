package databases

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"strings"

	"filippo.io/age"

	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/sqlitesnap"
	"github.com/0x2u/keelson/agent/internal/store"
)

// Where the containers that read a sqlite file mount what they need.
const (
	// agentMount is the agent's own binary, read-only: it is the container's entrypoint.
	agentMount = "/keelson-agent"
	// dataMount is the volume or the directory that holds the database file. It is mounted read-write: a reader of a WAL
	// database may have to create the shared-memory index (-shm) beside it. The commands open the file read-only, and
	// nothing else in the directory is written.
	dataMount = "/src"
	// outMount is the run's staging directory.
	outMount = "/out"
)

// filesOf is where the files of a sqlite or volume database are. For a volume database, the project's Docker volume. For a
// sqlite file, the volume and the file's path in it, or the directory on the server and the file's name: either way the
// whole of the first is mounted, so that the write-ahead log and its index beside the file are seen with it.
func filesOf(ref model.Ref, spec *model.Database) (mount, file string) {
	if spec.Engine == engineVolume {
		return ref.Volume(spec.Volume), ""
	}
	if spec.Volume != "" {
		return ref.Volume(spec.Volume), path.Clean(spec.Path)
	}
	clean := path.Clean(spec.Path)
	return path.Dir(clean), path.Base(clean)
}

// describeFiles names the files of a sqlite or volume database for the output of a run.
func describeFiles(db resolved) string {
	if db.Engine == engineVolume {
		return "the volume " + db.mount
	}
	if strings.HasPrefix(db.mount, "/") {
		return path.Join(db.mount, db.file)
	}
	return db.file + " in the volume " + db.mount
}

// agentBinary is the agent's executable on this server, its links resolved: what the Docker engine mounts.
func (s *Service) agentBinary() (string, error) {
	if s.agentBin != "" {
		return s.agentBin, nil
	}
	exe, err := os.Executable()
	if err == nil {
		exe, err = filepath.EvalSymlinks(exe)
	}
	if err != nil {
		return "", fmt.Errorf("find the agent's executable to run in the container (was it replaced? restart the agent): %w", err)
	}
	return exe, nil
}

// sqliteCmd runs one of the agent's hidden sqlite commands (sqlite-snapshot, sqlite-check) in a throwaway container and
// returns the summary it printed.
func (s *Service) sqliteCmd(ctx context.Context, db resolved, binds []string, args ...string) (sqlitesnap.Summary, error) {
	lines, err := s.agentRun(ctx, db, "", binds, args...)
	if err != nil {
		return sqlitesnap.Summary{}, err
	}
	return sqliteSummary(lines, args[0])
}

func sqliteSummary(lines []string, command string) (sqlitesnap.Summary, error) {
	return lastSummary(lines, command, func(s sqlitesnap.Summary) bool { return s.SQLiteVersion != "" })
}

// lastSummary reads the last line of a hidden command's output that is the summary it prints.
func lastSummary[T any](lines []string, command string, valid func(T) bool) (T, error) {
	for i := len(lines) - 1; i >= 0; i-- {
		var sum T
		if json.Unmarshal([]byte(strings.TrimSpace(lines[i])), &sum) == nil && valid(sum) {
			return sum, nil
		}
	}
	var none T
	return none, fmt.Errorf("%s printed no summary", command)
}

// agentRun runs one of the agent's hidden commands in a throwaway container, named name when one is given, and returns
// what it printed. The container runs the mounted agent binary as root, so that it can read and write files whatever their
// owner, with no network; binds add the database's files and the staging directory.
func (s *Service) agentRun(ctx context.Context, db resolved, name string, binds []string, args ...string) ([]string, error) {
	exe, err := s.agentBinary()
	if err != nil {
		return nil, err
	}
	return s.throwaway(ctx, db, docker.ContainerSpec{
		Name:        name,
		Image:       agentImage,
		Entrypoint:  []string{agentMount},
		Cmd:         args,
		Binds:       append([]string{exe + ":" + agentMount + ":ro"}, binds...),
		NetworkMode: "none",
		User:        "0:0",
	})
}

// liveFile is the database file as the containers see it.
func liveFile(db resolved) string { return dataMount + "/" + db.file }

// snapshotSQLite copies the database file, as one read transaction sees it, into dir/dump and checks the copy's
// integrity: both in one container. It says what the copy holds.
func (s *Service) snapshotSQLite(ctx context.Context, db resolved, image, dir string, out func(string)) (string, error) {
	out(fmt.Sprintf("copying %s with sqlite-snapshot (VACUUM INTO) in %s", describeFiles(db), image))
	sum, err := s.sqliteCmd(ctx, db, []string{db.mount + ":" + dataMount, dir + ":" + outMount},
		"sqlite-snapshot", "--owner", s.user, liveFile(db), outMount+"/dump")
	if err != nil {
		return "", fmt.Errorf("snapshot: %w", err)
	}
	if sum.Integrity != "ok" {
		return "", errors.New("snapshot: the copy's integrity was not checked")
	}
	return fmt.Sprintf("%d tables in the snapshot (SQLite %s, %d pages), integrity ok", sum.Tables, sum.SQLiteVersion, sum.PageCount), nil
}

// probeSQLite reads the version of SQLite and the size of the file, without the integrity check: the page asks often.
func (s *Service) probeSQLite(ctx context.Context, db resolved, key string) (Live, error) {
	if err := s.ensureImage(ctx, agentImage, nil); err != nil {
		return Live{}, classify(ErrServer, err)
	}
	sum, err := s.sqliteCmd(ctx, db, []string{db.mount + ":" + dataMount}, "sqlite-check", "--no-integrity", liveFile(db))
	if err != nil {
		return Live{}, classify(ErrServer, err)
	}
	live := Live{ServerVersion: sum.SQLiteVersion, SizeBytes: sum.SizeBytes, ClientImage: agentImage}
	s.mu.Lock()
	s.lives[key] = cached[Live]{live, s.now()}
	s.mu.Unlock()
	return live, nil
}

// restoreTestSQLite decrypts the backup into a staging directory, checks the copy's integrity and counts the rows of its
// tables, then counts those of the live file: nothing is written but the staging directory, which is removed at the end.
func (s *Service) restoreTestSQLite(ctx context.Context, db resolved, key string, identity age.Identity) ([]store.TableCount, error) {
	dests, err := s.newDests(db.Backups)
	if err != nil {
		return nil, err
	}
	if err := s.ensureImage(ctx, agentImage, nil); err != nil {
		return nil, err
	}
	dir, remove, err := s.stage()
	if err != nil {
		return nil, err
	}
	defer remove()
	if err := fetch(ctx, dests, key, identity, dir); err != nil {
		return nil, err
	}
	backup, err := s.sqliteCmd(ctx, db, []string{dir + ":" + outMount}, "sqlite-check", "--rows", outMount+"/dump")
	if err != nil {
		return nil, fmt.Errorf("check the decrypted backup: %w", err)
	}
	live, err := s.sqliteCmd(ctx, db, []string{db.mount + ":" + dataMount}, "sqlite-check", "--rows", "--no-integrity", liveFile(db))
	if err != nil {
		return nil, fmt.Errorf("count the rows of the live database: %w", err)
	}
	return mergeCounts(rowsOf(backup), rowsOf(live), backup.RowsCapped, live.RowsCapped), nil
}

func rowsOf(sum sqlitesnap.Summary) []tableCount {
	out := make([]tableCount, len(sum.Rows))
	for i, r := range sum.Rows {
		out[i] = tableCount{r.Name, r.Rows}
	}
	return out
}
