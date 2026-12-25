package databases

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"

	"filippo.io/age"

	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
	"github.com/0x2u/keelson/agent/internal/volumesnap"
)

// A volume database is backed up, checked and measured by the hidden volume-* commands of the agent, in a throwaway
// container that mounts the volume read-only.

// The names a restore test of a volume reports its two counts under, in the shape of the row counts of the tables.
const (
	countBytes = "bytes"
	countFiles = "files"
)

// requireVolume refuses to read a volume that does not exist: mounting it would create an empty one and back that up.
func (s *Service) requireVolume(ctx context.Context, name string) error {
	exists, err := s.eng.VolumeExists(ctx, name)
	if err != nil {
		return classify(ErrServer, err)
	}
	if !exists {
		return classify(ErrServer, fmt.Errorf("the volume %s does not exist yet: deploy the service that mounts it first", name))
	}
	return nil
}

func volumeSummary(lines []string, command string) (volumesnap.Summary, error) {
	return lastSummary(lines, command, func(s volumesnap.Summary) bool { return s.Complete })
}

// volumeRun runs one of the agent's volume commands and returns the summary it printed.
func (s *Service) volumeRun(ctx context.Context, db resolved, binds []string, args ...string) (volumesnap.Summary, error) {
	lines, err := s.agentRun(ctx, db, "", binds, args...)
	if err != nil {
		return volumesnap.Summary{}, err
	}
	return volumeSummary(lines, args[0])
}

// describeContent says how much a summary holds.
func describeContent(sum volumesnap.Summary) string {
	text := fmt.Sprintf("%d files and %d directories, %s", sum.Files, sum.Dirs, model.ByteSize(sum.Bytes))
	if sum.Databases > 0 {
		text += fmt.Sprintf(", %d SQLite databases copied consistently", sum.Databases)
	}
	return text
}

// requireVolumeSpace refuses to archive a volume the staging directory could not hold, when no earlier backup says how well
// its files compress: at worst not at all, and the archive and its encrypted copy are on disk at once.
func (s *Service) requireVolumeSpace(ctx context.Context, db resolved, staging string) error {
	free, err := freeSpace(staging)
	if err != nil {
		return nil // not measurable here, as in requireSpace
	}
	holds, err := s.measureVolume(ctx, db)
	if err != nil {
		return fmt.Errorf("measure the volume: %w", err)
	}
	if free < 2*uint64(holds.Bytes) {
		return fmt.Errorf("not enough free space on %s: %s free, and the volume holds %s, of which a first copy may need twice the size: free some first", staging, size(int64(free)), size(holds.Bytes))
	}
	return nil
}

// snapshotVolume archives the volume into dir/dump and reads the archive back to its end. It says what the archive holds.
func (s *Service) snapshotVolume(ctx context.Context, db resolved, image, dir string, out func(string)) (string, error) {
	if err := s.requireVolume(ctx, db.mount); err != nil {
		return "", err
	}
	// Made by the agent, so that the agent can remove what the container, running as root, puts in it.
	if err := os.Mkdir(filepath.Join(dir, "scratch"), 0o700); err != nil {
		return "", err
	}
	out(fmt.Sprintf("archiving the volume %s in %s", db.mount, image))
	sum, err := s.volumeRun(ctx, db, []string{db.mount + ":" + dataMount + ":ro", dir + ":" + outMount},
		"volume-snapshot", "--owner", s.user, dataMount, outMount+"/dump", outMount+"/scratch")
	if err != nil {
		return "", fmt.Errorf("snapshot: %w", err)
	}
	for _, note := range sum.Notes {
		out(note)
	}
	if sum.Changed+sum.Vanished+sum.Skipped > 0 {
		out(fmt.Sprintf("%d files changed while they were read, %d vanished, %d sockets, pipes or devices were left out", sum.Changed, sum.Vanished, sum.Skipped))
	}
	read, err := volumesnap.Check(ctx, filepath.Join(dir, "dump"))
	if err != nil {
		return "", fmt.Errorf("verify the archive: %w", err)
	}
	if read.Files != sum.Files || read.Bytes != sum.Bytes {
		return "", errors.New("verify the archive: it does not hold what was read from the volume")
	}
	return "the archive holds " + describeContent(sum) + ", read back", nil
}

// measureVolume counts what the volume holds now.
func (s *Service) measureVolume(ctx context.Context, db resolved) (volumesnap.Summary, error) {
	if err := s.requireVolume(ctx, db.mount); err != nil {
		return volumesnap.Summary{}, err
	}
	return s.volumeRun(ctx, db, []string{db.mount + ":" + dataMount + ":ro"}, "volume-measure", dataMount)
}

// probeVolume reads the size and the number of the files of the volume.
func (s *Service) probeVolume(ctx context.Context, db resolved, key string) (Live, error) {
	if err := s.ensureImage(ctx, agentImage, nil); err != nil {
		return Live{}, classify(ErrServer, err)
	}
	sum, err := s.measureVolume(ctx, db)
	if err != nil {
		return Live{}, classify(ErrServer, err)
	}
	live := Live{SizeBytes: sum.Bytes, Files: sum.Files, ClientImage: agentImage}
	s.mu.Lock()
	s.lives[key] = cached[Live]{live, s.now()}
	s.mu.Unlock()
	return live, nil
}

// restoreTestVolume decrypts the backup into a staging directory, reads the archive to its end, and counts the files and
// bytes of the live volume to compare: nothing is written but the staging directory, which is removed at the end.
func (s *Service) restoreTestVolume(ctx context.Context, db resolved, key string, identity age.Identity) ([]store.TableCount, error) {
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
	backup, err := volumesnap.Check(ctx, filepath.Join(dir, "dump"))
	if err != nil {
		return nil, fmt.Errorf("check the decrypted backup: %w", err)
	}
	live, err := s.measureVolume(ctx, db)
	if err != nil {
		return nil, fmt.Errorf("measure the live volume: %w", err)
	}
	count := func(name string, inBackup, inLive int64) store.TableCount {
		return store.TableCount{Name: name, BackupRows: &inBackup, LiveRows: &inLive}
	}
	return []store.TableCount{
		count(countBytes, backup.Bytes, live.Bytes),
		count(countFiles, int64(backup.Files), int64(live.Files)),
	}, nil
}

// volumeVerdict says whether a restore test of a volume passed: the archive was read to its end (the caller checks that),
// and it holds a file unless the live volume holds none either.
func volumeVerdict(tables []store.TableCount) error {
	for _, t := range tables {
		if t.Name == countFiles && *t.BackupRows == 0 && *t.LiveRows > 0 {
			return fmt.Errorf("the restored archive holds no file, and the volume holds %d", *t.LiveRows)
		}
	}
	return nil
}
