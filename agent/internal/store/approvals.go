package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

// Decisions on an approval.
const (
	DecisionApproved = "approved"
	DecisionRejected = "rejected"
)

// ErrAlreadyDecided is returned when somebody decides an approval that has been decided, or that nobody is waiting for.
var ErrAlreadyDecided = errors.New("approval already decided")

// ErrAlreadyApproved is returned to somebody who approves a deployment twice: each approval is another person's.
var ErrAlreadyApproved = errors.New("you have approved this deployment: the other approvals must come from other people")

// ErrOwnDeployment is returned to who asked for a deployment whose gate wants somebody else.
var ErrOwnDeployment = errors.New("you asked for this deployment: somebody else must approve it")

// Vote is one person's approval.
type Vote struct {
	By string    `json:"by"`
	At time.Time `json:"at"`
}

// Approval is the manual gate of one deployment.
type Approval struct {
	DeploymentID string     `json:"deployment_id"`
	RequestedAt  time.Time  `json:"requested_at"`
	DecidedAt    *time.Time `json:"decided_at,omitempty"`
	DecidedBy    string     `json:"decided_by,omitempty"`
	// Decision is empty until somebody decides: DecisionApproved or DecisionRejected.
	Decision string `json:"decision,omitempty"`
	// Needed is how many people must approve, Approvals who did so far, in order. SelfApproval says whether the one who
	// asked for the deployment may be one of them.
	Needed       int    `json:"needed"`
	Approvals    []Vote `json:"approvals"`
	SelfApproval bool   `json:"self_approval"`
}

// RequestApproval puts a pending deployment behind a manual gate: it waits for an approval until enough people approved, or one
// rejected (Decide). What the gate asks for is kept with it: a later change of the file does not loosen it. A deployment is
// gated once.
func (s *Store) RequestApproval(ctx context.Context, deploymentID string, gate model.Approvals, at time.Time) error {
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
	res, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO approvals (deployment_id, requested_at, needed, self_approval) VALUES (?,?,?,?)`, deploymentID, ms(at), max(gate.Needed, 1), gate.Self)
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

// Decide records what who says (DecisionApproved or DecisionRejected) of a deployment that waits. The last approval needed
// releases the deployment (it stays pending, no longer waiting for an approval: the engine starts it when it can), and left
// is then 0; before it, left is how many are still missing. One rejection cancels it, with the rejection as its error.
func (s *Store) Decide(ctx context.Context, deploymentID, decision, who string, at time.Time) (left int, err error) {
	if decision != DecisionApproved && decision != DecisionRejected {
		return 0, fmt.Errorf("a decision is %q or %q, not %q", DecisionApproved, DecisionRejected, decision)
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	var current, status, asker string
	var needed int
	var self bool
	err = tx.QueryRowContext(ctx,
		`SELECT a.decision, d.status, d.actor, a.needed, a.self_approval FROM approvals a JOIN deployments d ON d.id = a.deployment_id WHERE a.deployment_id = ?`, deploymentID).
		Scan(&current, &status, &asker, &needed, &self)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		return 0, ErrNotFound
	case err != nil:
		return 0, err
	case current != "":
		return 0, ErrAlreadyDecided
	case status != StatusPending:
		return 0, fmt.Errorf("%w: a %s deployment cannot be decided on", ErrInvalidTransition, status)
	}
	if decision == DecisionApproved {
		if !self && strings.EqualFold(who, asker) {
			return 0, ErrOwnDeployment
		}
		res, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO approval_votes (deployment_id, who, at) VALUES (?,?,?)`, deploymentID, who, ms(at))
		if err != nil {
			return 0, err
		}
		if n, err := res.RowsAffected(); err != nil {
			return 0, err
		} else if n == 0 {
			return 0, ErrAlreadyApproved
		}
		var votes int
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM approval_votes WHERE deployment_id = ?`, deploymentID).Scan(&votes); err != nil {
			return 0, err
		}
		if votes < needed {
			return needed - votes, tx.Commit()
		}
	}
	if _, err := tx.ExecContext(ctx,
		`UPDATE approvals SET decision = ?, decided_by = ?, decided_at = ? WHERE deployment_id = ?`,
		decision, who, ms(at), deploymentID); err != nil {
		return 0, err
	}
	if decision == DecisionApproved {
		if _, err := tx.ExecContext(ctx, `UPDATE deployments SET waiting_for = '' WHERE id = ? AND waiting_for = ?`, deploymentID, WaitApproval); err != nil {
			return 0, err
		}
		return 0, tx.Commit()
	}
	reason := "rejected"
	if who != "" {
		reason += " by " + who
	}
	if err := transitionTx(ctx, tx, deploymentID, StatusCancelled, &outcome{err: reason}, at); err != nil {
		return 0, err
	}
	return 0, tx.Commit()
}

// GetApproval returns the approval of a deployment, ErrNotFound when it was never gated.
func (s *Store) GetApproval(ctx context.Context, deploymentID string) (Approval, error) {
	var a Approval
	var requested int64
	var decided sql.NullInt64
	err := s.db.QueryRowContext(ctx,
		`SELECT deployment_id, requested_at, decided_at, decided_by, decision, needed, self_approval FROM approvals WHERE deployment_id = ?`, deploymentID).
		Scan(&a.DeploymentID, &requested, &decided, &a.DecidedBy, &a.Decision, &a.Needed, &a.SelfApproval)
	if errors.Is(err, sql.ErrNoRows) {
		return Approval{}, ErrNotFound
	}
	if err != nil {
		return Approval{}, err
	}
	a.RequestedAt, a.DecidedAt = time.UnixMilli(requested).UTC(), instant(decided)
	rows, err := s.db.QueryContext(ctx, `SELECT who, at FROM approval_votes WHERE deployment_id = ? ORDER BY at, who`, deploymentID)
	if err != nil {
		return Approval{}, err
	}
	defer rows.Close()
	a.Approvals = []Vote{}
	for rows.Next() {
		var v Vote
		var at int64
		if err := rows.Scan(&v.By, &at); err != nil {
			return Approval{}, err
		}
		v.At = time.UnixMilli(at).UTC()
		a.Approvals = append(a.Approvals, v)
	}
	return a, rows.Err()
}
