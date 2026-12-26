package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

// Deployment statuses.
const (
	StatusPending        = "pending" // created, not started: WaitingFor says what it waits for
	StatusRunning        = "running"
	StatusSucceeded      = "succeeded"
	StatusFailed         = "failed"          // failed before what served was touched, or no previous version existed
	StatusRolledBack     = "rolled_back"     // failed, previous version restored and healthy
	StatusRollbackFailed = "rollback_failed" // failed and the previous version could not be restored
	StatusCancelled      = "cancelled"       // stopped on request, or refused at its gate
	StatusBlocked        = "blocked"         // a dependency it needs (a connection, for one) is missing
)

// What a pending deployment waits for (Deployment.WaitingFor).
const (
	WaitApproval = "approval" // a manual gate: somebody has to approve it
	WaitSlot     = "slot"     // another deployment of the same service is running
)

// Steps of a deployment, in the order the engine runs them. A deployment records the steps it planned, reached or
// deliberately skipped; activate and verify depend on the kind of service.
const (
	StepSource         = "source"
	StepBeforeBuild    = "before_build"
	StepBuild          = "build"
	StepScan           = "scan"
	StepBeforeActivate = "before_activate"
	StepActivate       = "activate"
	StepVerify         = "verify"
	StepAfterActivate  = "after_activate"
	StepLive           = "live"
)

// Step statuses.
const (
	StepPending = "pending" // planned, not reached yet
	StepRunning = "running"
	StepDone    = "done"
	StepFailed  = "failed"
	StepSkipped = "skipped"
)

// kindJob is the kind of a deployment that is one run of a job.
const kindJob = "job"

// ErrInvalidTransition is returned when a deployment is asked to change status in a way it never does: a finished
// deployment does not start again, a pending one does not succeed without running.
var ErrInvalidTransition = errors.New("invalid status transition")

// allowedTransitions[from] is every status a deployment in from may move to. A status with no entry is final.
var allowedTransitions = map[string][]string{
	StatusPending: {StatusRunning, StatusCancelled, StatusBlocked},
	StatusRunning: {StatusSucceeded, StatusFailed, StatusRolledBack, StatusRollbackFailed, StatusCancelled, StatusBlocked},
}

// Final reports whether status is one a deployment never leaves.
func Final(status string) bool { return allowedTransitions[status] == nil }

// Deployment is one attempt to put a version of a service into service, whatever the kind of the service.
type Deployment struct {
	ID string `json:"id"`
	model.Ref
	Kind string `json:"kind"`
	// Version is a string of the kind: an image reference, a version identifier, a run number, a migration or backup
	// identifier.
	Version         string `json:"version"`
	PreviousVersion string `json:"previous_version,omitempty"`
	// ServingVersion is what serves once the deployment is over (empty while it runs, and when nothing known serves).
	ServingVersion string `json:"serving_version,omitempty"`
	Status         string `json:"status"`
	// WaitingFor says what a pending deployment waits for (WaitApproval, WaitSlot); empty otherwise.
	WaitingFor string `json:"waiting_for,omitempty"`
	Trigger    string `json:"trigger"` // "api", "cli", "push", "rollback", "promotion", "schedule"...
	Actor      string `json:"actor,omitempty"`
	// ChangeID groups the deployments one change (a commit) caused: one per service it touched.
	ChangeID  string `json:"change_id,omitempty"`
	CommitSHA string `json:"commit_sha,omitempty"`
	Branch    string `json:"branch,omitempty"`
	// Detail is JSON typed by Kind.
	Detail    json.RawMessage `json:"detail,omitempty"`
	Error     string          `json:"error,omitempty"`
	CreatedAt time.Time       `json:"created_at"`
	// StartedAt is nil while the deployment is pending, and for one that never ran.
	StartedAt  *time.Time `json:"started_at,omitempty"`
	FinishedAt *time.Time `json:"finished_at,omitempty"`
	// CommittedAt is when the code this deployment carries was committed, for the lead time of a change. It is set only
	// by a caller that knows it (the dashboard, from the repository); nil otherwise.
	CommittedAt *time.Time `json:"committed_at,omitempty"`
	// Steps are the steps planned or reached, in order.
	Steps []Step `json:"steps,omitempty"`
}

// Step is one step of a deployment.
type Step struct {
	Name       string     `json:"name"`
	Status     string     `json:"status"`
	StartedAt  *time.Time `json:"started_at,omitempty"`
	FinishedAt *time.Time `json:"finished_at,omitempty"`
	Detail     string     `json:"detail,omitempty"`
}

// Event is one line of a deployment's log.
type Event struct {
	Seq     int64     `json:"seq"`
	Time    time.Time `json:"time"`
	Level   string    `json:"level"` // "info", "warn", "error"
	Message string    `json:"message"`
	// Step is the step that was running when the line was written; empty outside any step.
	Step string `json:"step,omitempty"`
}

// Reached reports whether the deployment got to the step: it runs, ran or failed; a step that was only planned or was
// skipped was not reached.
func (d Deployment) Reached(step string) bool {
	return slices.ContainsFunc(d.Steps, func(s Step) bool {
		return s.Name == step && (s.Status == StepRunning || s.Status == StepDone || s.Status == StepFailed)
	})
}

// ServingAfter is the version that serves once the deployment ends with status, and whether the record can tell. A success
// serves its own version, unless it never reached the activation (a version built for another server runs nowhere here).
// A failure that did not get to replace anything leaves what served before; one that did leaves the previous version it
// recorded, if there was one, and a failed restore leaves nothing known to serve. When none of that says (no previous
// version recorded, nothing activated), known is false: what serves is for the caller to read from the running system.
func (d Deployment) ServingAfter(status string) (version string, known bool) {
	switch {
	case status == StatusSucceeded:
		if d.Reached(StepActivate) {
			return d.Version, true
		}
		return "", true
	case status == StatusRollbackFailed:
		return "", true
	case d.PreviousVersion != "":
		return d.PreviousVersion, true
	case d.Reached(StepActivate):
		return "", true
	}
	return "", false
}

// DeploymentFilter selects deployments. A zero field matches everything.
type DeploymentFilter struct {
	Project, Service, Env string
	Status                string
	Kind                  string
	Trigger               string
	ChangeID              string
	WaitingFor            string
	// Since keeps only deployments created at or after it.
	Since time.Time
}

const depColumns = `id, project, service, env, kind, version, previous_version, serving_version, status, waiting_for, trigger, actor,
	change_id, commit_sha, branch, detail, error, created_at, started_at, finished_at, committed_at`

func scanDeployment(r scanner) (Deployment, error) {
	var d Deployment
	var detail string
	var created int64
	var started, finished, committed sql.NullInt64
	if err := r.Scan(&d.ID, &d.Project, &d.Service, &d.Env, &d.Kind, &d.Version, &d.PreviousVersion, &d.ServingVersion, &d.Status,
		&d.WaitingFor, &d.Trigger, &d.Actor, &d.ChangeID, &d.CommitSHA, &d.Branch, &detail, &d.Error, &created, &started, &finished, &committed); err != nil {
		return Deployment{}, err
	}
	if detail != "" {
		d.Detail = json.RawMessage(detail)
	}
	d.CreatedAt = time.UnixMilli(created).UTC()
	d.StartedAt, d.FinishedAt, d.CommittedAt = instant(started), instant(finished), instant(committed)
	return d, nil
}

// CreateDeployment inserts a deployment, pending: StartDeployment starts it, when nothing holds it back. The deployment's
// status, steps and finish times are the store's to set and are ignored; WaitingFor, when set, says what it waits for.
func (s *Store) CreateDeployment(ctx context.Context, d Deployment) error {
	switch {
	case d.ID == "":
		return errors.New("deployment: no id")
	case !d.Ref.Valid():
		return fmt.Errorf("deployment %s: %q is not a valid reference", d.ID, d.Ref)
	case d.Kind == "":
		return fmt.Errorf("deployment %s: no kind", d.ID)
	case d.CreatedAt.IsZero():
		return fmt.Errorf("deployment %s: no creation time", d.ID)
	case d.WaitingFor != "" && d.WaitingFor != WaitApproval && d.WaitingFor != WaitSlot:
		return fmt.Errorf("deployment %s: cannot wait for %q", d.ID, d.WaitingFor)
	case len(d.Detail) > 0 && !json.Valid(d.Detail):
		return fmt.Errorf("deployment %s: detail is not JSON", d.ID)
	}
	_, err := s.db.ExecContext(ctx,
		`INSERT INTO deployments (id, project, service, env, kind, version, previous_version, status, waiting_for, trigger, actor,
		   change_id, commit_sha, branch, detail, created_at, committed_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
		d.ID, d.Project, d.Service, d.Env, d.Kind, d.Version, d.PreviousVersion, StatusPending, d.WaitingFor, d.Trigger, d.Actor,
		d.ChangeID, d.CommitSHA, d.Branch, string(d.Detail), ms(d.CreatedAt), msOrNil(d.CommittedAt))
	return err
}

// SetPreviousVersion records the version that was serving before the deployment.
func (s *Store) SetPreviousVersion(ctx context.Context, id, version string) error {
	return s.updateDeployment(ctx, `UPDATE deployments SET previous_version = ? WHERE id = ?`, version, id)
}

// SetDetail replaces the kind-specific detail of a deployment, a JSON document (or empty).
func (s *Store) SetDetail(ctx context.Context, id string, detail json.RawMessage) error {
	if len(detail) > 0 && !json.Valid(detail) {
		return errors.New("deployment detail is not JSON")
	}
	return s.updateDeployment(ctx, `UPDATE deployments SET detail = ? WHERE id = ?`, string(detail), id)
}

// SetWaiting changes what a pending deployment waits for: WaitApproval, WaitSlot, or empty when nothing holds it back.
func (s *Store) SetWaiting(ctx context.Context, id, waitingFor string) error {
	if waitingFor != "" && waitingFor != WaitApproval && waitingFor != WaitSlot {
		return fmt.Errorf("cannot wait for %q", waitingFor)
	}
	res, err := s.db.ExecContext(ctx, `UPDATE deployments SET waiting_for = ? WHERE id = ? AND status = ?`, waitingFor, id, StatusPending)
	if err != nil {
		return err
	}
	return s.pendingOrMissing(ctx, res, id, "wait")
}

// updateDeployment runs an update of one deployment and reports a missing one.
func (s *Store) updateDeployment(ctx context.Context, q string, args ...any) error {
	res, err := s.db.ExecContext(ctx, q, args...)
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil {
		return err
	} else if n == 0 {
		return ErrNotFound
	}
	return nil
}

// pendingOrMissing turns an update that touched nothing into the right error: the deployment is not there, or is not pending.
func (s *Store) pendingOrMissing(ctx context.Context, res sql.Result, id, what string) error {
	n, err := res.RowsAffected()
	if err != nil || n > 0 {
		return err
	}
	var status string
	if err := s.db.QueryRowContext(ctx, `SELECT status FROM deployments WHERE id = ?`, id).Scan(&status); errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	} else if err != nil {
		return err
	}
	return fmt.Errorf("%w: a %s deployment cannot %s", ErrInvalidTransition, status, what)
}

// outcome is what a deployment that ends records besides its status.
type outcome struct{ err, serving string }

// StartDeployment moves a pending deployment to running. One that still waits for an approval does not start.
func (s *Store) StartDeployment(ctx context.Context, id string, at time.Time) error {
	return s.transition(ctx, id, StatusRunning, nil, at)
}

// SetStatus moves a deployment to status when that is a transition deployments make (see ErrInvalidTransition): pending to
// running, cancelled or blocked; running to a final status. Moving to a final status ends the deployment: its running step
// ends (done for a success, failed otherwise) and its planned steps that were never reached are skipped. Finish is the way
// to end a deployment that has something to say about it.
func (s *Store) SetStatus(ctx context.Context, id, status string, at time.Time) error {
	return s.transition(ctx, id, status, nil, at)
}

// Finish ends a deployment with its final status, the error that ended it (empty for a success) and the version that serves
// after it (empty: none known to; Deployment.ServingAfter says what the record knows). The status must be reachable from the
// current one, as for SetStatus, and final.
func (s *Store) Finish(ctx context.Context, id, status, errMsg, serving string, at time.Time) error {
	if !Final(status) {
		return fmt.Errorf("%w: %s is not a final status", ErrInvalidTransition, status)
	}
	return s.transition(ctx, id, status, &outcome{err: errMsg, serving: serving}, at)
}

func (s *Store) transition(ctx context.Context, id, to string, out *outcome, at time.Time) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := transitionTx(ctx, tx, id, to, out, at); err != nil {
		return err
	}
	return tx.Commit()
}

// transitionTx is transition inside a transaction the caller owns.
func transitionTx(ctx context.Context, tx *sql.Tx, id, to string, out *outcome, at time.Time) error {
	var from, waiting string
	if err := tx.QueryRowContext(ctx, `SELECT status, waiting_for FROM deployments WHERE id = ?`, id).Scan(&from, &waiting); errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	} else if err != nil {
		return err
	}
	if !slices.Contains(allowedTransitions[from], to) {
		return fmt.Errorf("%w: %s to %s", ErrInvalidTransition, from, to)
	}
	if to == StatusRunning {
		if waiting == WaitApproval {
			return fmt.Errorf("%w: the deployment waits for an approval", ErrInvalidTransition)
		}
		_, err := tx.ExecContext(ctx, `UPDATE deployments SET status = ?, waiting_for = '', started_at = ? WHERE id = ?`, to, ms(at), id)
		return err
	}
	if err := endSteps(ctx, tx, id, to, at); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE deployments SET status = ?, waiting_for = '', finished_at = ? WHERE id = ?`, to, ms(at), id); err != nil {
		return err
	}
	if out != nil {
		if _, err := tx.ExecContext(ctx, `UPDATE deployments SET error = ?, serving_version = ? WHERE id = ?`, out.err, out.serving, id); err != nil {
			return err
		}
	}
	return nil
}

// endSteps ends the steps of a deployment that ends with status: the running one is done for a success and failed
// otherwise; the ones never reached are skipped.
func endSteps(ctx context.Context, tx *sql.Tx, id, status string, at time.Time) error {
	closing := StepDone
	if status != StatusSucceeded {
		closing = StepFailed
	}
	if _, err := tx.ExecContext(ctx, closeStep, closing, ms(at), id, StepRunning); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, `UPDATE deployment_steps SET status = ? WHERE deployment_id = ? AND status = ?`, StepSkipped, id, StepPending)
	return err
}

const closeStep = `UPDATE deployment_steps SET status = ?, finished_at = ? WHERE deployment_id = ? AND status = ?`

// PlanSteps draws the steps of a deployment up front, pending and in order, so that a reader sees the whole rail. BeginStep
// starts a planned step by name; whatever is never reached is skipped when the deployment ends.
func (s *Store) PlanSteps(ctx context.Context, id string, names []string) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, name := range names {
		if _, err := tx.ExecContext(ctx, `INSERT INTO deployment_steps (deployment_id, name, status) VALUES (?,?,?)`, id, name, StepPending); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// BeginStep starts a step of a deployment, the planned one of that name or a new one. The step that was running ends as done:
// steps run one after the other.
func (s *Store) BeginStep(ctx context.Context, id, name string, at time.Time) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, closeStep, StepDone, ms(at), id, StepRunning); err != nil {
		return err
	}
	res, err := tx.ExecContext(ctx,
		`UPDATE deployment_steps SET status = ?, started_at = ? WHERE seq = (
		   SELECT MIN(seq) FROM deployment_steps WHERE deployment_id = ? AND name = ? AND status = ?)`,
		StepRunning, ms(at), id, name, StepPending)
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil {
		return err
	} else if n == 0 {
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO deployment_steps (deployment_id, name, status, started_at) VALUES (?,?,?,?)`, id, name, StepRunning, ms(at)); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// EndStep ends the running step of a deployment with status (done, failed or skipped) and a detail, empty for none. Nothing
// running is no error.
func (s *Store) EndStep(ctx context.Context, id, status, detail string, at time.Time) error {
	if status != StepDone && status != StepFailed && status != StepSkipped {
		return fmt.Errorf("a step ends as done, failed or skipped, not %q", status)
	}
	_, err := s.db.ExecContext(ctx,
		`UPDATE deployment_steps SET status = ?, finished_at = ?, detail = ? WHERE deployment_id = ? AND status = ?`,
		status, ms(at), detail, id, StepRunning)
	return err
}

// SkipStep records that a step deliberately did not run, and why (detail, empty for none): the planned step of that name, or
// a new one.
func (s *Store) SkipStep(ctx context.Context, id, name, detail string, at time.Time) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	res, err := tx.ExecContext(ctx,
		`UPDATE deployment_steps SET status = ?, finished_at = ?, detail = ? WHERE seq = (
		   SELECT MIN(seq) FROM deployment_steps WHERE deployment_id = ? AND name = ? AND status = ?)`,
		StepSkipped, ms(at), detail, id, name, StepPending)
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil {
		return err
	} else if n == 0 {
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO deployment_steps (deployment_id, name, status, started_at, finished_at, detail) VALUES (?,?,?,?,?,?)`,
			id, name, StepSkipped, ms(at), ms(at), detail); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// AddEvent appends a line to a deployment's log, marked with the step that is running.
func (s *Store) AddEvent(ctx context.Context, depID, level, msg string, at time.Time) error {
	_, err := s.db.ExecContext(ctx,
		`INSERT INTO deployment_events (deployment_id, time, level, message, step) VALUES (?,?,?,?,
		  COALESCE((SELECT name FROM deployment_steps WHERE deployment_id = ? AND status = ? ORDER BY seq DESC LIMIT 1), ''))`,
		depID, ms(at), level, msg, depID, StepRunning)
	return err
}

// Events returns a deployment's log lines with seq greater than after.
func (s *Store) Events(ctx context.Context, depID string, after int64) ([]Event, error) {
	rows, err := s.db.QueryContext(ctx,
		`SELECT seq, time, level, message, step FROM deployment_events WHERE deployment_id = ? AND seq > ? ORDER BY seq`, depID, after)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Event
	for rows.Next() {
		var e Event
		var t int64
		if err := rows.Scan(&e.Seq, &t, &e.Level, &e.Message, &e.Step); err != nil {
			return nil, err
		}
		e.Time = time.UnixMilli(t).UTC()
		out = append(out, e)
	}
	return out, rows.Err()
}

// GetDeployment returns one deployment with its steps.
func (s *Store) GetDeployment(ctx context.Context, id string) (Deployment, error) {
	list, err := s.queryDeployments(ctx, `SELECT `+depColumns+` FROM deployments WHERE id = ?`, id)
	if err != nil {
		return Deployment{}, err
	}
	if len(list) == 0 {
		return Deployment{}, ErrNotFound
	}
	return list[0], nil
}

// queryDeployments runs a deployment query and attaches the steps of what it found.
func (s *Store) queryDeployments(ctx context.Context, q string, args ...any) ([]Deployment, error) {
	rows, err := s.db.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Deployment
	for rows.Next() {
		d, err := scanDeployment(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows.Close() // the single connection is needed for the steps
	return out, s.attachSteps(ctx, out)
}

func (s *Store) attachSteps(ctx context.Context, deps []Deployment) error {
	if len(deps) == 0 {
		return nil
	}
	index := make(map[string]int, len(deps))
	args := make([]any, len(deps))
	marks := make([]string, len(deps))
	for i, d := range deps {
		index[d.ID], args[i], marks[i] = i, d.ID, "?"
	}
	rows, err := s.db.QueryContext(ctx,
		`SELECT deployment_id, name, status, started_at, finished_at, detail FROM deployment_steps WHERE deployment_id IN (`+strings.Join(marks, ",")+`) ORDER BY seq`, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		var st Step
		var started, finished sql.NullInt64
		if err := rows.Scan(&id, &st.Name, &st.Status, &started, &finished, &st.Detail); err != nil {
			return err
		}
		st.StartedAt, st.FinishedAt = instant(started), instant(finished)
		deps[index[id]].Steps = append(deps[index[id]].Steps, st)
	}
	return rows.Err()
}

// ListDeployments returns one page of the deployments that match the filter, newest first by (creation time, id): the order
// is total, so deployments created in the same millisecond neither repeat nor vanish across pages. cursor is the Next of the
// previous page, empty for the first; limit is the page size (50 when zero, at most 500).
func (s *Store) ListDeployments(ctx context.Context, f DeploymentFilter, cursor string, limit int) (Page[Deployment], error) {
	limit = pageLimit(limit)
	var where []string
	var args []any
	add := func(col, val string) {
		if val != "" {
			where, args = append(where, col+" = ?"), append(args, val)
		}
	}
	add("project", f.Project)
	add("service", f.Service)
	add("env", f.Env)
	add("status", f.Status)
	add("kind", f.Kind)
	add("trigger", f.Trigger)
	add("change_id", f.ChangeID)
	add("waiting_for", f.WaitingFor)
	if !f.Since.IsZero() {
		where, args = append(where, "created_at >= ?"), append(args, ms(f.Since))
	}
	if cursor != "" {
		created, id, err := decodeCursor(cursor)
		if err != nil {
			return Page[Deployment]{}, err
		}
		where, args = append(where, "(created_at < ? OR (created_at = ? AND id < ?))"), append(args, created, created, id)
	}
	q := `SELECT ` + depColumns + ` FROM deployments`
	if len(where) > 0 {
		q += ` WHERE ` + strings.Join(where, " AND ")
	}
	deps, err := s.queryDeployments(ctx, q+` ORDER BY created_at DESC, id DESC LIMIT ?`, append(args, limit+1)...)
	if err != nil {
		return Page[Deployment]{}, err
	}
	page := Page[Deployment]{Items: deps}
	if len(deps) > limit {
		page.Items = deps[:limit]
		last := page.Items[limit-1]
		page.Next = encodeCursor(ms(last.CreatedAt), last.ID)
	}
	if page.Items == nil {
		page.Items = []Deployment{}
	}
	return page, nil
}

// Running returns the deployments that are running, oldest first: after a restart, the ones the agent died in.
func (s *Store) Running(ctx context.Context) ([]Deployment, error) {
	return s.queryDeployments(ctx, `SELECT `+depColumns+` FROM deployments WHERE status = ? ORDER BY started_at, id`, StatusRunning)
}

// Pending returns the deployments that wait (for a slot or for an approval), oldest first, which is the order they were
// asked in.
func (s *Store) Pending(ctx context.Context) ([]Deployment, error) {
	return s.queryDeployments(ctx, `SELECT `+depColumns+` FROM deployments WHERE status = ? ORDER BY created_at, id`, StatusPending)
}

// Succeeded returns the n most recent successful deployments of a service of an environment, newest first by start: what a
// rollback chooses from.
func (s *Store) Succeeded(ctx context.Context, ref model.Ref, n int) ([]Deployment, error) {
	return s.queryDeployments(ctx,
		`SELECT `+depColumns+` FROM deployments WHERE project = ? AND service = ? AND env = ? AND status = ? ORDER BY started_at DESC, id DESC LIMIT ?`,
		ref.Project, ref.Service, ref.Env, StatusSucceeded, n)
}

// VersionsOf returns every version of an image repository this server deployed, tried to, built or received, for any
// service, with the detail of the deployment when there is one: what the agent may have put on the engine itself.
func (s *Store) VersionsOf(ctx context.Context, repo string) ([]Deployment, error) {
	rows, err := s.db.QueryContext(ctx,
		`SELECT version, detail FROM deployments WHERE substr(version, 1, length(?1) + 1) IN (?1 || ':', ?1 || '@')
		 UNION SELECT version, '' FROM versions WHERE substr(version, 1, length(?1) + 1) IN (?1 || ':', ?1 || '@')`, repo)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Deployment
	for rows.Next() {
		var d Deployment
		var detail string
		if err := rows.Scan(&d.Version, &detail); err != nil {
			return nil, err
		}
		d.Detail = json.RawMessage(detail)
		out = append(out, d)
	}
	return out, rows.Err()
}

// ChangeDeployments returns the deployments one change caused, in the order they were created.
func (s *Store) ChangeDeployments(ctx context.Context, changeID string) ([]Deployment, error) {
	if changeID == "" {
		return nil, nil
	}
	return s.queryDeployments(ctx, `SELECT `+depColumns+` FROM deployments WHERE change_id = ? ORDER BY created_at, id`, changeID)
}
