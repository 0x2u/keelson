package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"
)

// Environment is one generated environment: the instance of an environment template for an event (a preview for a pull
// request). It lives here and not in the project's file.
type Environment struct {
	Project string `json:"project"`
	// Name is the environment name the services of the instance are keyed by ("pr-12").
	Name string `json:"name"`
	// Template is the name of the environment of the file that defines it (per: pull_request), Key what generated this
	// instance (the pull request number).
	Template string `json:"template"`
	Key      string `json:"key"`
	// Domain is the host the instance was last deployed under.
	Domain string `json:"domain"`
	// Version is the version of the latest deployment requested for the instance.
	Version      string    `json:"version"`
	DeploymentID string    `json:"deployment_id,omitempty"`
	CreatedAt    time.Time `json:"created_at"`
	UpdatedAt    time.Time `json:"updated_at"`
	ExpiresAt    time.Time `json:"expires_at"`
}

const environmentColumns = `project, name, template, key, domain, version, deployment_id, created_at, updated_at, expires_at`

func scanEnvironment(r scanner) (Environment, error) {
	var e Environment
	var created, updated, expires int64
	if err := r.Scan(&e.Project, &e.Name, &e.Template, &e.Key, &e.Domain, &e.Version, &e.DeploymentID, &created, &updated, &expires); err != nil {
		return Environment{}, err
	}
	e.CreatedAt, e.UpdatedAt, e.ExpiresAt = time.UnixMilli(created).UTC(), time.UnixMilli(updated).UTC(), time.UnixMilli(expires).UTC()
	return e, nil
}

// UpsertEnvironment records an instance for a new deployment: it creates the row, or updates the domain, version, deployment
// and expiry of an existing one (its creation time stays). It reports whether the row is new. Two names for one
// (project, template, key) are refused.
func (s *Store) UpsertEnvironment(ctx context.Context, e Environment, at time.Time) (created bool, err error) {
	if e.Project == "" || e.Name == "" || e.Template == "" || e.Key == "" {
		return false, fmt.Errorf("environment %q: project, name, template and key are required", e.Name)
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	var n int
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM environments WHERE project = ? AND name = ?`, e.Project, e.Name).Scan(&n); err != nil {
		return false, err
	}
	if n == 0 {
		_, err = tx.ExecContext(ctx, `INSERT INTO environments (`+environmentColumns+`) VALUES (?,?,?,?,?,?,?,?,?,?)`,
			e.Project, e.Name, e.Template, e.Key, e.Domain, e.Version, e.DeploymentID, ms(at), ms(at), ms(e.ExpiresAt))
	} else {
		_, err = tx.ExecContext(ctx,
			`UPDATE environments SET domain = ?, version = ?, deployment_id = ?, updated_at = ?, expires_at = ? WHERE project = ? AND name = ?`,
			e.Domain, e.Version, e.DeploymentID, ms(at), ms(e.ExpiresAt), e.Project, e.Name)
	}
	if err != nil {
		return false, err
	}
	return n == 0, tx.Commit()
}

// GetEnvironment returns one instance by its name.
func (s *Store) GetEnvironment(ctx context.Context, project, name string) (Environment, error) {
	return s.oneEnvironment(ctx, `project = ? AND name = ?`, project, name)
}

// EnvironmentByKey returns the instance a template generated for a key (the preview of a pull request).
func (s *Store) EnvironmentByKey(ctx context.Context, project, template, key string) (Environment, error) {
	return s.oneEnvironment(ctx, `project = ? AND template = ? AND key = ?`, project, template, key)
}

func (s *Store) oneEnvironment(ctx context.Context, where string, args ...any) (Environment, error) {
	e, err := scanEnvironment(s.db.QueryRowContext(ctx, `SELECT `+environmentColumns+` FROM environments WHERE `+where, args...))
	if errors.Is(err, sql.ErrNoRows) {
		return Environment{}, ErrNotFound
	}
	return e, err
}

// Environments returns the instances of a project, or of every project when project is empty, the oldest first.
func (s *Store) Environments(ctx context.Context, project string) ([]Environment, error) {
	return s.queryEnvironments(ctx, `SELECT `+environmentColumns+` FROM environments WHERE ?1 = '' OR project = ?1 ORDER BY created_at, project, name`, project)
}

// ExpiredEnvironments returns the instances whose expiry is at or before now, the oldest expiry first.
func (s *Store) ExpiredEnvironments(ctx context.Context, now time.Time) ([]Environment, error) {
	return s.queryEnvironments(ctx, `SELECT `+environmentColumns+` FROM environments WHERE expires_at <= ? ORDER BY expires_at, project, name`, ms(now))
}

func (s *Store) queryEnvironments(ctx context.Context, q string, args ...any) ([]Environment, error) {
	rows, err := s.db.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Environment
	for rows.Next() {
		e, err := scanEnvironment(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

// CountEnvironments is how many instances of a template a project has: what a template's max is compared with.
func (s *Store) CountEnvironments(ctx context.Context, project, template string) (int, error) {
	var n int
	err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM environments WHERE project = ? AND template = ?`, project, template).Scan(&n)
	return n, err
}

// EvictionOrder lists the instances of a template in the order they are removed to make room for a new one: those whose
// latest deployment failed first (any final status but succeeded; an instance whose deployment is not recorded yet is
// still starting, not failed), then the least recently deployed, so that a pull request being redeployed outlives an idle
// newer one. The instance named except, the one the room is made for, is left out.
func (s *Store) EvictionOrder(ctx context.Context, project, template, except string) ([]Environment, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT e.project, e.name, e.template, e.key, e.domain, e.version, e.deployment_id, e.created_at, e.updated_at, e.expires_at
		FROM environments e LEFT JOIN deployments d ON d.id = e.deployment_id
		WHERE e.project = ? AND e.template = ? AND e.name <> ?
		ORDER BY CASE WHEN d.status IS NOT NULL AND d.status NOT IN (?, ?, ?) THEN 0 ELSE 1 END,
		         e.updated_at, e.created_at, e.name`,
		project, template, except, StatusSucceeded, StatusRunning, StatusPending)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Environment
	for rows.Next() {
		e, err := scanEnvironment(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

// AddEnvironmentDatabase records that an instance has a database of its own, for it to be dropped with the instance.
func (s *Store) AddEnvironmentDatabase(ctx context.Context, project, env, database string) error {
	_, err := s.db.ExecContext(ctx, `INSERT OR IGNORE INTO environment_databases (project, env, database) VALUES (?,?,?)`, project, env, database)
	return err
}

// EnvironmentDatabases lists the databases made for an instance and not dropped yet.
func (s *Store) EnvironmentDatabases(ctx context.Context, project, env string) ([]string, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT database FROM environment_databases WHERE project = ? AND env = ? ORDER BY database`, project, env)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return nil, err
		}
		out = append(out, name)
	}
	return out, rows.Err()
}

// RemoveEnvironmentDatabase forgets a database that was dropped.
func (s *Store) RemoveEnvironmentDatabase(ctx context.Context, project, env, database string) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM environment_databases WHERE project = ? AND env = ? AND database = ?`, project, env, database)
	return err
}

// DeleteEnvironment forgets an instance. Deleting what is not there is a no-op.
func (s *Store) DeleteEnvironment(ctx context.Context, project, name string) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM environments WHERE project = ? AND name = ?`, project, name)
	return err
}
