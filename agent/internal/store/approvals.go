package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"
)

// Decisions on an approval.
const (
	DecisionApproved = "approved"
	DecisionRejected = "rejected"
)

// ErrAlreadyDecided is returned when somebody decides an approval that has been decided, or that nobody is waiting for.
var ErrAlreadyDecided = errors.New("approval already decided")

// Approval is the manual gate of one deployment.
type Approval struct {
	DeploymentID string     `json:"deployment_id"`
	RequestedAt  time.Time  `json:"requested_at"`
	DecidedAt    *time.Time `json:"decided_at,omitempty"`
	DecidedBy    string     `json:"decided_by,omitempty"`
	// Decision is empty until somebody decides: DecisionApproved or DecisionRejected.
	Decision string `json:"decision,omitempty"`
}

// RequestApproval puts a pending deployment behind a manual gate: it waits for an approval until Decide. A deployment is
// gated once.
func (s *Store) RequestApproval(ctx context.Context, deploymentID string, at time.Time) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var status string
	if err := tx.QueryRowContext(ctx, `SELECT status FROM deployments WHERE id = ?`, deploymentID).Scan(&status); errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	} else if err != nil {
		return err
	}
	if status != StatusPending {
		return fmt.Errorf("%w: a %s deployment cannot wait for an approval", ErrInvalidTransition, status)
	}
	res, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO approvals (deployment_id, requested_at) VALUES (?,?)`, deploymentID, ms(at))
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil {
		return err
	} else if n == 0 {
		return fmt.Errorf("deployment %s was already gated", deploymentID)
	}
	if _, err := tx.ExecContext(ctx, `UPDATE deployments SET waiting_for = ? WHERE id = ?`, WaitApproval, deploymentID); err != nil {
		return err
	}
	return tx.Commit()
}

// Decide records the decision of who (DecisionApproved or DecisionRejected) on the approval of a deployment, once. An approval
// releases the deployment (it stays pending, no longer waiting for an approval: the engine starts it when it can); a
// rejection cancels it, with the rejection as its error.
func (s *Store) Decide(ctx context.Context, deploymentID, decision, who string, at time.Time) error {
	if decision != DecisionApproved && decision != DecisionRejected {
		return fmt.Errorf("a decision is %q or %q, not %q", DecisionApproved, DecisionRejected, decision)
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var current, status string
	err = tx.QueryRowContext(ctx,
		`SELECT a.decision, d.status FROM approvals a JOIN deployments d ON d.id = a.deployment_id WHERE a.deployment_id = ?`, deploymentID).
		Scan(&current, &status)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		return ErrNotFound
	case err != nil:
		return err
	case current != "":
		return ErrAlreadyDecided
	case status != StatusPending:
		return fmt.Errorf("%w: a %s deployment cannot be decided on", ErrInvalidTransition, status)
	}
	if _, err := tx.ExecContext(ctx,
		`UPDATE approvals SET decision = ?, decided_by = ?, decided_at = ? WHERE deployment_id = ?`,
		decision, who, ms(at), deploymentID); err != nil {
		return err
	}
	if decision == DecisionApproved {
		if _, err := tx.ExecContext(ctx, `UPDATE deployments SET waiting_for = '' WHERE id = ? AND waiting_for = ?`, deploymentID, WaitApproval); err != nil {
			return err
		}
		return tx.Commit()
	}
	reason := "rejected"
	if who != "" {
		reason += " by " + who
	}
	if err := transitionTx(ctx, tx, deploymentID, StatusCancelled, &outcome{err: reason}, at); err != nil {
		return err
	}
	return tx.Commit()
}

// GetApproval returns the approval of a deployment, ErrNotFound when it was never gated.
func (s *Store) GetApproval(ctx context.Context, deploymentID string) (Approval, error) {
	var a Approval
	var requested int64
	var decided sql.NullInt64
	err := s.db.QueryRowContext(ctx,
		`SELECT deployment_id, requested_at, decided_at, decided_by, decision FROM approvals WHERE deployment_id = ?`, deploymentID).
		Scan(&a.DeploymentID, &requested, &decided, &a.DecidedBy, &a.Decision)
	if errors.Is(err, sql.ErrNoRows) {
		return Approval{}, ErrNotFound
	}
	if err != nil {
		return Approval{}, err
	}
	a.RequestedAt, a.DecidedAt = time.UnixMilli(requested).UTC(), instant(decided)
	return a, nil
}
