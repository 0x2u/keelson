package store

import (
	"cmp"
	"context"
	"fmt"
	"slices"
	"strings"
	"time"
)

// RetentionPolicy says how much history Prune keeps. It mirrors model.Retention (the artifacts are not the store's): the
// caller resolves the values of platform.retention and their defaults, so that nothing is kept forever. A zero field leaves
// that part alone.
type RetentionPolicy struct {
	// Deployments is how many deployments are kept per reference (a service of an environment): the newest.
	Deployments int
	// Logs is how long the log lines of finished deployments and the finished runs of jobs are kept.
	Logs time.Duration
	// Stats is how long the resource history of containers and of the host is kept.
	Stats time.Duration
	// ServerEvents is how long the events of the server's stream are kept.
	ServerEvents time.Duration
	// TrafficMinutes and TrafficHours are how long the traffic of the proxy is kept per minute and per hour (the latest 5xx
	// answers go with the hours): TrafficMinutesKept and TrafficHoursKept.
	TrafficMinutes, TrafficHours time.Duration
}

// PruneResult counts the rows Prune deleted. The steps, log lines and approvals that went with deleted deployments are not
// counted.
type PruneResult struct {
	Deployments  int64 `json:"deployments"`
	Events       int64 `json:"events"`
	JobRuns      int64 `json:"job_runs"`
	Stats        int64 `json:"stats"`
	HostStats    int64 `json:"host_stats"`
	ServerEvents int64 `json:"server_events"`
	Traffic      int64 `json:"traffic"`
}

// inFlight are the statuses of a deployment that is not over: Prune never touches it nor its log.
const inFlight = `('` + StatusPending + `','` + StatusRunning + `')`

// Prune deletes what is past the policy, as of now. Deleting a deployment deletes its steps, log and approval. A deployment
// that is pending or running is never deleted, nor its log lines, and neither is the newest successful deployment of each
// reference, whatever the policy says: it is what a rollback and the readers of "what is serving" stand on.
func (s *Store) Prune(ctx context.Context, p RetentionPolicy, now time.Time) (PruneResult, error) {
	var out PruneResult
	run := func(count *int64, q string, args ...any) error {
		res, err := s.db.ExecContext(ctx, q, args...)
		if err != nil {
			return err
		}
		*count, err = res.RowsAffected()
		return err
	}
	if p.Deployments > 0 {
		// Rank the deployments of each reference twice: by age, and among the successful ones.
		if err := run(&out.Deployments, `
			DELETE FROM deployments WHERE id IN (
				SELECT id FROM (
					SELECT id, status,
					  ROW_NUMBER() OVER (PARTITION BY project, service, env ORDER BY created_at DESC, id DESC) AS age,
					  ROW_NUMBER() OVER (PARTITION BY project, service, env, status = '`+StatusSucceeded+`' ORDER BY started_at DESC, id DESC) AS rank
					FROM deployments)
				WHERE age > ? AND status NOT IN `+inFlight+` AND NOT (status = '`+StatusSucceeded+`' AND rank = 1))`, p.Deployments); err != nil {
			return out, fmt.Errorf("prune deployments: %w", err)
		}
	}
	if p.Logs > 0 {
		cutoff := ms(now.Add(-p.Logs))
		if err := run(&out.Events, `DELETE FROM deployment_events WHERE time < ? AND deployment_id NOT IN (SELECT id FROM deployments WHERE status IN `+inFlight+`)`, cutoff); err != nil {
			return out, fmt.Errorf("prune deployment events: %w", err)
		}
		if err := run(&out.JobRuns, `DELETE FROM job_runs WHERE started_at < ? AND status <> ?`, cutoff, JobRunning); err != nil {
			return out, fmt.Errorf("prune job runs: %w", err)
		}
	}
	if p.Stats > 0 {
		cutoff := ms(now.Add(-p.Stats))
		if err := run(&out.Stats, `DELETE FROM stats WHERE ts < ?`, cutoff); err != nil {
			return out, fmt.Errorf("prune stats: %w", err)
		}
		if err := run(&out.HostStats, `DELETE FROM host_stats WHERE ts < ?`, cutoff); err != nil {
			return out, fmt.Errorf("prune host stats: %w", err)
		}
	}
	if _, err := s.db.ExecContext(ctx, `DELETE FROM host_disk WHERE ts < ?`, ms(now.Add(-diskKept))); err != nil {
		return out, fmt.Errorf("prune the disk's history: %w", err)
	}
	if p.ServerEvents > 0 {
		if err := run(&out.ServerEvents, `DELETE FROM server_events WHERE time < ?`, ms(now.Add(-p.ServerEvents))); err != nil {
			return out, fmt.Errorf("prune server events: %w", err)
		}
	}
	if p.TrafficMinutes > 0 {
		if err := run(&out.Traffic, `DELETE FROM traffic_minutes WHERE ts < ?`, ms(now.Add(-p.TrafficMinutes))); err != nil {
			return out, fmt.Errorf("prune traffic: %w", err)
		}
	}
	if p.TrafficHours > 0 {
		var hours, errs int64
		cutoff := ms(now.Add(-p.TrafficHours))
		if err := run(&hours, `DELETE FROM traffic_hours WHERE ts < ?`, cutoff); err != nil {
			return out, fmt.Errorf("prune traffic: %w", err)
		}
		if err := run(&errs, `DELETE FROM traffic_errors WHERE time < ?`, cutoff); err != nil {
			return out, fmt.Errorf("prune traffic errors: %w", err)
		}
		out.Traffic += hours + errs
	}
	return out, nil
}

// TableSize is the room one table takes in the database.
type TableSize struct {
	Name string `json:"name"`
	Rows int64  `json:"rows"`
	// Bytes counts the pages of the table and of its indexes.
	Bytes int64 `json:"bytes"`
}

// TableSizes reports the rows and the bytes of every table, largest first: what the dashboard's storage view shows.
func (s *Store) TableSizes(ctx context.Context) ([]TableSize, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`)
	if err != nil {
		return nil, err
	}
	var names []string
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			rows.Close()
			return nil, err
		}
		names = append(names, name)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close() // one connection: the counts below need it
	out := make([]TableSize, 0, len(names))
	for _, name := range names {
		t := TableSize{Name: name}
		// name comes from sqlite_master, not from a caller; it is still quoted as an identifier.
		if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM "`+name+`"`).Scan(&t.Rows); err != nil {
			return nil, err
		}
		if err := s.db.QueryRowContext(ctx,
			`SELECT COALESCE(SUM(pgsize), 0) FROM dbstat WHERE name IN (SELECT name FROM sqlite_master WHERE tbl_name = ?)`, name).Scan(&t.Bytes); err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	slices.SortStableFunc(out, func(a, b TableSize) int {
		return cmp.Or(cmp.Compare(b.Bytes, a.Bytes), strings.Compare(a.Name, b.Name))
	})
	return out, nil
}
