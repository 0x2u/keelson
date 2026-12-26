package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

// ServiceState is what serves a service of an environment now.
type ServiceState struct {
	model.Ref
	Kind string `json:"kind"`
	// Version is what serves: an image reference, a version identifier.
	Version string `json:"version"`
	// Container and HostPort say where a container service listens; empty and zero for the other kinds.
	Container string `json:"container,omitempty"`
	HostPort  int    `json:"host_port,omitempty"`
	// Others are the other copies of a container service that has several; Container and HostPort are the first.
	Others []Replica `json:"others,omitempty"`
	// Detail is JSON typed by Kind.
	Detail    json.RawMessage `json:"detail,omitempty"`
	UpdatedAt time.Time       `json:"updated_at"`
}

// Replica is one of the containers that serve a service, and where it listens on the host.
type Replica struct {
	Container string `json:"container"`
	HostPort  int    `json:"host_port,omitempty"`
}

// Replicas are the containers that serve a container service, the first one first; none for the other kinds.
func (st ServiceState) Replicas() []Replica {
	if st.Container == "" {
		return nil
	}
	return append([]Replica{{Container: st.Container, HostPort: st.HostPort}}, st.Others...)
}

// Runs says whether the container of that name is one of those that serve the service.
func (st ServiceState) Runs(container string) bool {
	return slices.ContainsFunc(st.Replicas(), func(r Replica) bool { return r.Container == container })
}

const stateColumns = `project, service, env, kind, version, container, host_port, others, detail, updated_at`

func scanServiceState(r scanner) (ServiceState, error) {
	var st ServiceState
	var others, detail string
	var updated int64
	if err := r.Scan(&st.Project, &st.Service, &st.Env, &st.Kind, &st.Version, &st.Container, &st.HostPort, &others, &detail, &updated); err != nil {
		return ServiceState{}, err
	}
	if others != "" {
		if err := json.Unmarshal([]byte(others), &st.Others); err != nil {
			return ServiceState{}, fmt.Errorf("service state %s: its replicas: %w", st.Ref, err)
		}
	}
	if detail != "" {
		st.Detail = json.RawMessage(detail)
	}
	st.UpdatedAt = time.UnixMilli(updated).UTC()
	return st, nil
}

// SetServiceState records what serves a service: it replaces the previous state of that reference.
func (s *Store) SetServiceState(ctx context.Context, st ServiceState, at time.Time) error {
	if !st.Ref.Valid() {
		return fmt.Errorf("service state: %q is not a valid reference", st.Ref)
	}
	if len(st.Detail) > 0 && !json.Valid(st.Detail) {
		return fmt.Errorf("service state %s: detail is not JSON", st.Ref)
	}
	others := ""
	if len(st.Others) > 0 {
		raw, err := json.Marshal(st.Others)
		if err != nil {
			return err
		}
		others = string(raw)
	}
	_, err := s.db.ExecContext(ctx,
		`INSERT INTO service_state (`+stateColumns+`) VALUES (?,?,?,?,?,?,?,?,?,?)
		 ON CONFLICT(project, service, env) DO UPDATE SET kind = excluded.kind, version = excluded.version,
		   container = excluded.container, host_port = excluded.host_port, others = excluded.others, detail = excluded.detail, updated_at = excluded.updated_at`,
		st.Project, st.Service, st.Env, st.Kind, st.Version, st.Container, st.HostPort, others, string(st.Detail), ms(at))
	return err
}

// GetServiceState returns what serves a service, ErrNotFound when nothing does.
func (s *Store) GetServiceState(ctx context.Context, ref model.Ref) (ServiceState, error) {
	st, err := scanServiceState(s.db.QueryRowContext(ctx,
		`SELECT `+stateColumns+` FROM service_state WHERE project = ? AND service = ? AND env = ?`, ref.Project, ref.Service, ref.Env))
	if errors.Is(err, sql.ErrNoRows) {
		return ServiceState{}, ErrNotFound
	}
	return st, err
}

// DeleteServiceState forgets what serves a service. Deleting what is not there is a no-op.
func (s *Store) DeleteServiceState(ctx context.Context, ref model.Ref) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM service_state WHERE project = ? AND service = ? AND env = ?`, ref.Project, ref.Service, ref.Env)
	return err
}

// ServiceStates returns the state of every service of a project that has one, or of every project when project is empty,
// ordered by reference.
func (s *Store) ServiceStates(ctx context.Context, project string) ([]ServiceState, error) {
	rows, err := s.db.QueryContext(ctx,
		`SELECT `+stateColumns+` FROM service_state WHERE ?1 = '' OR project = ?1 ORDER BY project, service, env`, project)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []ServiceState
	for rows.Next() {
		st, err := scanServiceState(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, st)
	}
	return out, rows.Err()
}

// Where a version came from (RecordVersion).
const (
	OriginBuilt     = "built"     // built on this server
	OriginImported  = "imported"  // received from another server
	OriginPublished = "published" // published here (a static site, a set of files)
)

// RecordVersion notes that a version of a service exists on this server and nowhere else: a build finished here, a version
// received from another server, a version published here. Recording it again refreshes its time and origin. A promotion
// into another environment records the version for that environment's reference as well: the answer is exact to the
// reference.
func (s *Store) RecordVersion(ctx context.Context, ref model.Ref, version, origin string, at time.Time) error {
	if origin != OriginBuilt && origin != OriginImported && origin != OriginPublished {
		return fmt.Errorf("unknown version origin %q", origin)
	}
	_, err := s.db.ExecContext(ctx,
		`INSERT INTO versions (project, service, env, version, at, origin) VALUES (?,?,?,?,?,?)
		 ON CONFLICT(project, service, env, version) DO UPDATE SET at = excluded.at, origin = excluded.origin`,
		ref.Project, ref.Service, ref.Env, version, ms(at), origin)
	return err
}

// BuiltHere reports whether the version of the reference exists nowhere but on this server (see RecordVersion): it was
// never pushed to a registry, and a redeployment of it must not pull.
func (s *Store) BuiltHere(ctx context.Context, ref model.Ref, version string) (bool, error) {
	var one int
	err := s.db.QueryRowContext(ctx, `SELECT 1 FROM versions WHERE project = ? AND service = ? AND env = ? AND version = ?`,
		ref.Project, ref.Service, ref.Env, version).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	return err == nil, err
}
