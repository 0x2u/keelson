package databases

import (
	"context"
	"fmt"

	"filippo.io/age"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/model"
)

// Clone replaces the data of the database target with a copy of the database req.From of this server: of the same engine,
// copied now or taken from one of its backups. It is a restore over the live data of the target whose dump comes from
// somewhere else, and goes the same way: the copy is read back first, then a safety backup of the target is taken, then the
// target is overwritten (the services that mount a sqlite file or a volume being stopped meanwhile). It refuses before any
// run exists what cannot work. The run is recorded under the target with the Trigger TriggerClone. The caller has checked
// that the operator confirmed it (req.Confirm).
func (s *Service) Clone(ctx context.Context, target model.Ref, req apitypes.CloneRequest) (string, error) {
	to, err := s.database(target)
	if err != nil {
		return "", err
	}
	if to, err = s.connect(to); err != nil {
		return "", err
	}
	from, err := s.database(req.From)
	if err != nil {
		return "", err
	}
	if from, err = s.connect(from); err != nil {
		return "", err
	}
	if err := clonable(from, to); err != nil {
		return "", err
	}
	var identity age.Identity
	if req.Backup != "" {
		if from.Backups == nil {
			return "", &RequestError{fmt.Sprintf("database %s has no backup section: there is no backup of it to copy", from.Ref)}
		}
		if !isKeyOf(from, req.Backup) {
			return "", &RequestError{fmt.Sprintf("backup is not the key of a backup of %s", from.Ref)}
		}
		if identity, err = parseIdentity(req.Identity); err != nil {
			return "", err
		}
	}

	unlock, err := s.lockTarget(to.Ref)
	if err != nil {
		return "", err
	}
	unread, err := s.lockSource(from.Ref)
	if err != nil {
		unlock()
		return "", err
	}
	done := func() { unread(); unlock() }
	if fileEngine(to.Engine) {
		release, err := s.holdServices(ctx, to)
		if err != nil {
			done()
			return "", err
		}
		done = func() { release(); unread(); unlock() }
	}
	return s.background(ctx, to.Ref, TriggerClone, done, func(ctx context.Context, runID string, out func(string)) error {
		return s.clone(ctx, from, to, req.Backup, identity, runID, out)
	}, "from", from.Ref)
}

// clonable refuses the pairs a clone cannot be made of.
func clonable(from, to resolved) error {
	switch {
	case from.Ref == to.Ref:
		return &RequestError{"a database cannot be cloned onto itself"}
	case from.Engine != to.Engine:
		return &RequestError{fmt.Sprintf("%s is a %s database and %s a %s one: a clone copies between databases of the same engine", from.Ref, from.Engine, to.Ref, to.Engine)}
	case to.Backups == nil:
		return &RequestError{fmt.Sprintf("database %s has no backup section: a clone first saves what it overwrites, so give the target one", to.Ref)}
	case fileEngine(to.Engine) && from.mount == to.mount && from.file == to.file,
		!fileEngine(to.Engine) && from.Host == to.Host && from.Port == to.Port && from.Database == to.Database && from.Network == to.Network:
		return &RequestError{fmt.Sprintf("%s and %s are the same data: there is nothing to copy", from.Ref, to.Ref)}
	}
	return nil
}

// lockSource marks a database as being copied: it is not restored over meanwhile.
func (s *Service) lockSource(ref model.Ref) (unlock func(), err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.restoring[ref] || s.restoringFilesOf(ref) {
		return nil, fmt.Errorf("clone of %s refused: %w", ref, ErrRestoreBusy)
	}
	s.reading[ref]++
	return func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		if s.reading[ref]--; s.reading[ref] == 0 {
			delete(s.reading, ref)
		}
	}, nil
}

// majorOf is the major version of a PostgreSQL client image (versionImage).
func majorOf(image string) int {
	var major int
	_, _ = fmt.Sscanf(image, "postgres:%d", &major)
	return major
}

// clone copies from over to. Nothing of the target is touched before the copy of the source is read back.
func (s *Service) clone(ctx context.Context, from, to resolved, key string, identity age.Identity, runID string, out func(string)) error {
	if key == "" {
		out(fmt.Sprintf("cloning %s as it is now over %s", from.Ref, to.Ref))
	} else {
		out(fmt.Sprintf("cloning the backup %s of %s over %s", key, from.Ref, to.Ref))
	}
	fromImage, err := s.toolImage(ctx, from)
	if err != nil {
		return err
	}
	toImage, err := s.toolImage(ctx, to)
	if err != nil {
		return err
	}
	if !fileEngine(to.Engine) && majorOf(fromImage) > majorOf(toImage) {
		return fmt.Errorf("%s runs PostgreSQL %d and %s PostgreSQL %d: a dump of a newer server cannot be restored into an older one, nothing was changed",
			from.Ref, majorOf(fromImage), to.Ref, majorOf(toImage))
	}
	for _, image := range []string{fromImage, toImage} {
		if err := s.ensureImage(ctx, image, out); err != nil {
			return err
		}
	}

	var dir string
	if key != "" && !fileEngine(from.Engine) {
		staged, cleanup, err := s.stageDump(ctx, from, key, identity, out)
		if err != nil {
			return err
		}
		defer cleanup()
		dir = staged.dir
	} else {
		staging, remove, err := s.stage()
		if err != nil {
			return err
		}
		defer remove()
		dir = staging
		if key != "" {
			err = s.stageFiles(ctx, from, key, identity, dir, out)
		} else {
			if from.Engine == engineVolume {
				err = s.requireVolumeSpace(ctx, from, dir)
			}
			if err == nil {
				var content string
				if content, err = s.dump(ctx, from, fromImage, dir, out); err == nil {
					out(content)
				}
			}
		}
		if err != nil {
			return fmt.Errorf("copy %s: %w: nothing was changed", from.Ref, err)
		}
	}

	if fileEngine(to.Engine) {
		if err := s.overwriteFiles(ctx, to, runID, dir, out); err != nil {
			return err
		}
	} else {
		if err := s.safetyBackup(ctx, to, out); err != nil {
			return err
		}
		lines, err := s.pgRestore(ctx, to, stagedDump{dir: dir, image: toImage}, to.Database, true)
		for _, l := range lines {
			out(l)
		}
		if err != nil {
			return fmt.Errorf("pg_restore: %w", err)
		}
	}
	out(fmt.Sprintf("cloned %s over %s", from.Ref, to.Ref))
	if !fileEngine(to.Engine) {
		out(s.rowCounts(ctx, to, toImage, to.Database))
	}
	return nil
}
