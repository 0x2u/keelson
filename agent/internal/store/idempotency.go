package store

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

// IdempotencyTTL is how long the answer to a write with an idempotency key is kept, and so how long a retry of it is
// answered from the record.
const IdempotencyTTL = 24 * time.Hour

// ErrIdempotencyConflict is returned when a key that answered one request is used for another (a different method or path).
var ErrIdempotencyConflict = errors.New("idempotency key already used for another request")

// Replay is the recorded answer to a write.
type Replay struct {
	Status int
	Body   []byte
}

// Idempotent returns the answer recorded for key, when there is one that is younger than IdempotencyTTL at now. A key that
// answered another method or path is ErrIdempotencyConflict.
func (s *Store) Idempotent(ctx context.Context, key, method, path string, now time.Time) (cached Replay, ok bool, err error) {
	var m, p string
	err = s.db.QueryRowContext(ctx, `SELECT method, path, status, body FROM idempotency WHERE key = ? AND created_at > ?`,
		key, ms(now.Add(-IdempotencyTTL))).Scan(&m, &p, &cached.Status, &cached.Body)
	if errors.Is(err, sql.ErrNoRows) {
		return Replay{}, false, nil
	}
	if err != nil {
		return Replay{}, false, err
	}
	if m != method || p != path {
		return Replay{}, false, ErrIdempotencyConflict
	}
	return cached, true, nil
}

// RememberIdempotent records the answer to the write that carried key. The first answer wins: a key already recorded and
// still valid is left alone, one that expired is replaced.
func (s *Store) RememberIdempotent(ctx context.Context, key, method, path string, status int, body []byte, now time.Time) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `DELETE FROM idempotency WHERE created_at <= ?`, ms(now.Add(-IdempotencyTTL))); err != nil {
		return err
	}
	if body == nil {
		body = []byte{}
	}
	if _, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO idempotency (key, method, path, status, body, created_at) VALUES (?,?,?,?,?,?)`,
		key, method, path, status, body, ms(now)); err != nil {
		return err
	}
	return tx.Commit()
}
