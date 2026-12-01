package store

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

// Job run statuses.
const (
	JobRunning   = "running"
	JobSucceeded = "succeeded"
	JobFailed    = "failed"
	// JobSkipped records a firing that was dropped because the previous run of the same job was still going.
	JobSkipped = "skipped"
	// JobMissed records scheduled runs that did not happen because the agent, or the server, was not running.
	JobMissed = "missed"
)

// maxJobOutput bounds the output kept per run.
const maxJobOutput = 4096

// JobRun is one execution of a job.
type JobRun struct {
	ID string `json:"id"`
	model.Ref
	Trigger    string     `json:"trigger"`          // "schedule" or "manual"
	Status     string     `json:"status"`           //
	Detail     string     `json:"detail,omitempty"` // "HTTP 500", "exit status 3", "timed out after 1m"
	Output     string     `json:"output,omitempty"` // the tail of what it printed, or the start of the HTTP body
	StartedAt  time.Time  `json:"started_at"`
	FinishedAt *time.Time `json:"finished_at,omitempty"`
}

// CreateJobRun records the start of a run.
func (s *Store) CreateJobRun(ctx context.Context, r JobRun) error {
	_, err := s.db.ExecContext(ctx,
		`INSERT INTO job_runs (id, project, service, env, trigger, status, detail, started_at) VALUES (?,?,?,?,?,?,?,?)`,
		r.ID, r.Project, r.Service, r.Env, r.Trigger, r.Status, r.Detail, ms(r.StartedAt))
	return err
}

// FinishJobRun records how a run ended. The output is cut to its last 4 KiB.
func (s *Store) FinishJobRun(ctx context.Context, id, status, detail, output string, at time.Time) error {
	if len(output) > maxJobOutput {
		output = "…" + output[len(output)-maxJobOutput:]
	}
	_, err := s.db.ExecContext(ctx,
		`UPDATE job_runs SET status = ?, detail = ?, output = ?, finished_at = ? WHERE id = ?`,
		status, detail, output, ms(at), id)
	return err
}

const jobColumns = `id, project, service, env, trigger, status, detail, output, started_at, finished_at`

func scanJobRun(r scanner) (JobRun, error) {
	var j JobRun
	var started int64
	var finished sql.NullInt64
	if err := r.Scan(&j.ID, &j.Project, &j.Service, &j.Env, &j.Trigger, &j.Status, &j.Detail, &j.Output, &started, &finished); err != nil {
		return JobRun{}, err
	}
	j.StartedAt, j.FinishedAt = time.UnixMilli(started).UTC(), instant(finished)
	return j, nil
}

func (s *Store) queryJobRuns(ctx context.Context, q string, args ...any) ([]JobRun, error) {
	rows, err := s.db.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []JobRun
	for rows.Next() {
		r, err := scanJobRun(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// JobRuns returns one page of a job's runs, newest first by (start, id). cursor is the Next of the previous page, empty
// for the first; limit is the page size (50 when zero, at most 500).
func (s *Store) JobRuns(ctx context.Context, ref model.Ref, cursor string, limit int) (Page[JobRun], error) {
	limit = pageLimit(limit)
	q := `SELECT ` + jobColumns + ` FROM job_runs WHERE project = ? AND service = ? AND env = ?`
	args := []any{ref.Project, ref.Service, ref.Env}
	if cursor != "" {
		started, id, err := decodeCursor(cursor)
		if err != nil {
			return Page[JobRun]{}, err
		}
		q += ` AND (started_at < ? OR (started_at = ? AND id < ?))`
		args = append(args, started, started, id)
	}
	runs, err := s.queryJobRuns(ctx, q+` ORDER BY started_at DESC, id DESC LIMIT ?`, append(args, limit+1)...)
	if err != nil {
		return Page[JobRun]{}, err
	}
	page := Page[JobRun]{Items: runs}
	if len(runs) > limit {
		page.Items = runs[:limit]
		last := page.Items[limit-1]
		page.Next = encodeCursor(ms(last.StartedAt), last.ID)
	}
	if page.Items == nil {
		page.Items = []JobRun{}
	}
	return page, nil
}

// GetJobRun returns one run.
func (s *Store) GetJobRun(ctx context.Context, id string) (JobRun, error) {
	r, err := scanJobRun(s.db.QueryRowContext(ctx, `SELECT `+jobColumns+` FROM job_runs WHERE id = ?`, id))
	if errors.Is(err, sql.ErrNoRows) {
		return JobRun{}, ErrNotFound
	}
	return r, err
}

// RunningJobRuns returns runs that were never finished.
func (s *Store) RunningJobRuns(ctx context.Context) ([]JobRun, error) {
	return s.queryJobRuns(ctx, `SELECT `+jobColumns+` FROM job_runs WHERE status = ? ORDER BY started_at, id`, JobRunning)
}

// PruneJobRuns keeps only the newest keep runs of a job.
func (s *Store) PruneJobRuns(ctx context.Context, ref model.Ref, keep int) error {
	_, err := s.db.ExecContext(ctx,
		`DELETE FROM job_runs WHERE project = ?1 AND service = ?2 AND env = ?3 AND id NOT IN
		   (SELECT id FROM job_runs WHERE project = ?1 AND service = ?2 AND env = ?3 ORDER BY started_at DESC, id DESC LIMIT ?4)`,
		ref.Project, ref.Service, ref.Env, keep)
	return err
}
