package databases

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

const (
	// rehearsalSuffix ends the name of the copy a deployment tries its migrations on. It is always the same: a copy that a
	// crash left behind is dropped by the next rehearsal, and there is never more than one.
	rehearsalSuffix = "_keelson_rehearsal"
	// rehearsalMargin is what has to stay free on the disk besides the copy.
	rehearsalMargin = 512 << 20
	// dropAttempts bounds the tries to drop a copy: PostgreSQL may take a moment to see that the step's connection is gone.
	dropAttempts = 5
)

// dropWait is the wait between those tries; tests shorten it.
var dropWait = time.Second

// Rehearse copies a PostgreSQL database as it is now beside it, for a migration to be tried on. The copy belongs to the
// same role, so its URL is that of the database with another name. An empty name means there is no room for a copy on the
// disk, which out has said: that is no reason to refuse a deployment, a database only grows. drop removes the copy and must
// be called. One rehearsal of a database runs at a time, the others wait for it until ctx ends.
func (s *Service) Rehearse(ctx context.Context, ref model.Ref, out func(string)) (name string, drop func() error, err error) {
	db, err := s.database(ref)
	if err != nil {
		return "", nil, err
	}
	if db.Engine != enginePostgres {
		return "", nil, &RequestError{fmt.Sprintf("%s is a %s database: only PostgreSQL is copied for a rehearsal", ref, db.Engine)}
	}
	if db, err = s.connect(db); err != nil {
		return "", nil, err
	}
	release, err := s.beginRehearsal(ctx, ref)
	if err != nil {
		return "", nil, err
	}
	defer func() {
		if name == "" {
			release()
		}
	}()

	image, err := s.clientImage(ctx, db)
	if err != nil {
		return "", nil, err
	}
	info, err := s.queryServer(ctx, db, image)
	if err != nil {
		return "", nil, err
	}
	dir, remove, err := s.stage()
	if err != nil {
		return "", nil, err
	}
	defer remove()
	free, err := freeSpace(dir)
	if err != nil {
		return "", nil, err
	}
	// The dump and the copy, each at most the size of the database.
	if need := uint64(info.sizeBytes)*2 + rehearsalMargin; free < need {
		out(fmt.Sprintf("no rehearsal: a copy of %s needs %s free on the disk, and %s is left", ref, size(int64(need)), size(int64(free))))
		return "", nil, nil
	}

	// Nothing restores over the database while it is read.
	unread, err := s.lockSource(ref)
	if err != nil {
		return "", nil, err
	}
	out(fmt.Sprintf("copying %s (%s) to try the migration on", ref, size(info.sizeBytes)))
	_, err = s.dumpPostgres(ctx, db, image, dir, func(string) {})
	unread()
	empty := errors.Is(err, errNoObject) // the first deployment of a project: its copy is empty too
	if err != nil && !empty {
		return "", nil, err
	}

	d, scratch := stagedDump{dir: dir, image: image}, identWithSuffix(db.Database, rehearsalSuffix)
	dropCopy := func() error {
		dctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), dropTimeout)
		defer cancel()
		for i := 1; ; i++ {
			err := s.dropDatabase(dctx, db, image, scratch)
			if err == nil {
				return nil
			}
			if i == dropAttempts || dctx.Err() != nil {
				return fmt.Errorf("the copy %s could not be dropped, the next rehearsal will: %w", scratch, err)
			}
			time.Sleep(dropWait)
		}
	}
	if err := dropCopy(); err != nil { // what a crash left
		return "", nil, err
	}
	if err = s.createDatabase(ctx, db, d, scratch); err == nil && !empty {
		_, err = s.pgRestore(ctx, db, d, scratch, false)
	}
	if err != nil {
		return "", nil, errors.Join(fmt.Errorf("copy %s: %w", ref, err), dropCopy())
	}
	return scratch, func() error { defer release(); return dropCopy() }, nil
}

// beginRehearsal waits for the turn of a database.
func (s *Service) beginRehearsal(ctx context.Context, ref model.Ref) (release func(), err error) {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return nil, ErrShuttingDown
	}
	turn := s.rehearsals[ref]
	if turn == nil {
		turn = make(chan struct{}, 1)
		s.rehearsals[ref] = turn
	}
	s.mu.Unlock()
	select {
	case turn <- struct{}{}:
		return func() { <-turn }, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}
