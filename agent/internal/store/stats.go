package store

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

// StatSample is the resource usage of one container at one sampling cycle.
type StatSample struct {
	// Time is the cycle's instant: containers sampled in one cycle share it, which is how they are summed.
	Time time.Time
	// Ref is the service the container belongs to, zero for a container the agent does not manage: the history of a
	// service follows it across deployments, each of which is a new container.
	model.Ref
	Container string
	// CPUPercent is relative to one core.
	CPUPercent float64
	MemUsage   uint64
	MemLimit   uint64
}

// StatPoint is one point of a history: the average over a bucket of time, and the highest value inside it.
type StatPoint struct {
	Time       time.Time `json:"time"`
	CPUPercent float64   `json:"cpu_percent"`
	CPUMax     float64   `json:"cpu_max"`
	MemUsage   uint64    `json:"mem_usage"`
	MemMax     uint64    `json:"mem_max"`
	MemLimit   uint64    `json:"mem_limit"`
}

// AddStats records the samples of one cycle together.
func (s *Store) AddStats(ctx context.Context, samples []StatSample) error {
	if len(samples) == 0 {
		return nil
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	stmt, err := tx.PrepareContext(ctx, `INSERT INTO stats (ts, container, project, service, env, cpu, mem, mem_limit) VALUES (?,?,?,?,?,?,?,?)`)
	if err != nil {
		return err
	}
	defer stmt.Close()
	for _, x := range samples {
		if _, err := stmt.ExecContext(ctx, ms(x.Time), x.Container, x.Project, x.Service, x.Env, x.CPUPercent, int64(x.MemUsage), int64(x.MemLimit)); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// StatsHistory returns the history of the service a container belongs to (of the container itself when the agent does not
// manage it), from since on, as points of at least step. A container that has no samples has no history (nil). Containers
// of one service sampled in the same cycle are summed (the two versions of a service during a switch), then each bucket
// of step is averaged, keeping its peak.
func (s *Store) StatsHistory(ctx context.Context, container string, since time.Time, step time.Duration) ([]StatPoint, error) {
	var ref model.Ref
	err := s.db.QueryRowContext(ctx, `SELECT project, service, env FROM stats WHERE container = ? ORDER BY ts DESC LIMIT 1`, container).
		Scan(&ref.Project, &ref.Service, &ref.Env)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if ref == (model.Ref{}) {
		return s.statsHistory(ctx, `container = ? AND project = ''`, []any{container}, since, step)
	}
	return s.ServiceStatsHistory(ctx, ref, since, step)
}

// ServiceStatsHistory returns the history of a service (see StatsHistory); nil when it has no samples.
func (s *Store) ServiceStatsHistory(ctx context.Context, ref model.Ref, since time.Time, step time.Duration) ([]StatPoint, error) {
	return s.statsHistory(ctx, `project = ? AND service = ? AND env = ?`, []any{ref.Project, ref.Service, ref.Env}, since, step)
}

// statsHistory buckets the samples that match where.
func (s *Store) statsHistory(ctx context.Context, where string, whereArgs []any, since time.Time, step time.Duration) ([]StatPoint, error) {
	stepMs := max(step.Milliseconds(), 1)
	rows, err := s.db.QueryContext(ctx, `
		SELECT (ts / ?) * ? AS bucket, AVG(cpu), MAX(cpu), AVG(mem), MAX(mem), MAX(lim) FROM (
			SELECT ts, SUM(cpu) AS cpu, SUM(mem) AS mem, MAX(mem_limit) AS lim
			FROM stats WHERE `+where+` AND ts >= ? GROUP BY ts
		) GROUP BY bucket ORDER BY bucket`, append(append([]any{stepMs, stepMs}, whereArgs...), ms(since))...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []StatPoint
	for rows.Next() {
		var p StatPoint
		var bucket int64
		var mem, memMax, lim float64
		if err := rows.Scan(&bucket, &p.CPUPercent, &p.CPUMax, &mem, &memMax, &lim); err != nil {
			return nil, err
		}
		p.Time = time.UnixMilli(bucket).UTC()
		p.MemUsage, p.MemMax, p.MemLimit = uint64(mem), uint64(memMax), uint64(lim)
		out = append(out, p)
	}
	return out, rows.Err()
}

// ServiceUsage is what the containers of one service used at the latest sampling cycle, added up.
type ServiceUsage struct {
	model.Ref
	CPUPercent float64
	MemUsage   uint64
	// MemLimit is the highest limit of its containers; the engine gives the memory of the host for one without a limit.
	MemLimit uint64
}

// LatestUsage returns what each service used at the latest sampling cycle, when that cycle is not older than since;
// nothing otherwise, so that a sampling that stopped does not read as a constant usage.
func (s *Store) LatestUsage(ctx context.Context, since time.Time) ([]ServiceUsage, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT project, service, env, SUM(cpu), SUM(mem), MAX(mem_limit) FROM stats
		WHERE ts = (SELECT MAX(ts) FROM stats) AND ts >= ? AND project <> '' GROUP BY project, service, env ORDER BY project, service, env`, ms(since))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []ServiceUsage
	for rows.Next() {
		var u ServiceUsage
		var mem, lim int64
		if err := rows.Scan(&u.Project, &u.Service, &u.Env, &u.CPUPercent, &mem, &lim); err != nil {
			return nil, err
		}
		u.MemUsage, u.MemLimit = uint64(mem), uint64(lim)
		out = append(out, u)
	}
	return out, rows.Err()
}
