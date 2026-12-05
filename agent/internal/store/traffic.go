package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

// How long the traffic of the proxy is kept: per minute for two days (the last hour and the last day are read from it), per
// hour for a month.
const (
	TrafficMinutesKept = 48 * time.Hour
	TrafficHoursKept   = 30 * 24 * time.Hour
)

// LatencyBoundsMs are the upper bounds, in milliseconds, of the latency histogram of the traffic tables: bucket i counts
// the requests that took at most LatencyBoundsMs[i] (and more than the bound before), the last bucket the slower ones. The
// columns lat0..lat15 follow it: changing it is a new migration.
var LatencyBoundsMs = [LatencyBuckets - 1]float64{5, 10, 25, 50, 75, 100, 150, 250, 400, 600, 1000, 1500, 2500, 5000, 10000}

// LatencyBuckets is the number of buckets of the histogram.
const LatencyBuckets = 16

// trafficErrorsKept is how many of the latest 5xx answers are kept per host.
const trafficErrorsKept = 20

// TrafficCounts is what a host served over a span of time: requests by class of status, bytes sent and how long they took.
// Counts add up, so a minute, an hour and a range are the same type.
type TrafficCounts struct {
	Requests int64
	// S2xx to S5xx count by class of status; a request answered with another status (none, or 1xx) is only in Requests.
	S2xx, S3xx, S4xx, S5xx int64
	Bytes                  int64
	// MaxMs is the slowest request; Latency counts the requests per bucket of LatencyBoundsMs.
	MaxMs   float64
	Latency [LatencyBuckets]int64
}

// Add counts one request.
func (c *TrafficCounts) Add(status int, durationMs float64, size int64) {
	c.Requests++
	switch status / 100 {
	case 2:
		c.S2xx++
	case 3:
		c.S3xx++
	case 4:
		c.S4xx++
	case 5:
		c.S5xx++
	}
	c.Bytes += max(size, 0)
	durationMs = max(durationMs, 0)
	c.MaxMs = max(c.MaxMs, durationMs)
	i := 0
	for i < len(LatencyBoundsMs) && durationMs > LatencyBoundsMs[i] {
		i++
	}
	c.Latency[i]++
}

// Merge adds o to c.
func (c *TrafficCounts) Merge(o TrafficCounts) {
	c.Requests += o.Requests
	c.S2xx += o.S2xx
	c.S3xx += o.S3xx
	c.S4xx += o.S4xx
	c.S5xx += o.S5xx
	c.Bytes += o.Bytes
	c.MaxMs = max(c.MaxMs, o.MaxMs)
	for i, n := range o.Latency {
		c.Latency[i] += n
	}
}

// Percentile estimates the latency, in milliseconds, under which a share q (0 to 1) of the requests were answered: linear
// inside the bucket the rank falls in, the slowest request bounding the last one. 0 without a request.
func (c TrafficCounts) Percentile(q float64) float64 {
	var total int64
	for _, n := range c.Latency {
		total += n
	}
	if total == 0 {
		return 0
	}
	rank := q * float64(total)
	var seen int64
	for i, n := range c.Latency {
		if n == 0 || float64(seen+n) < rank {
			seen += n
			continue
		}
		lo := 0.0
		if i > 0 {
			lo = LatencyBoundsMs[i-1]
		}
		hi := c.MaxMs
		if i < len(LatencyBoundsMs) {
			hi = min(LatencyBoundsMs[i], c.MaxMs)
		}
		hi = max(hi, lo)
		v := lo + (hi-lo)*(rank-float64(seen))/float64(n)
		return math.Round(v*10) / 10
	}
	return math.Round(c.MaxMs*10) / 10
}

// TrafficRow is what one host served in one minute, and the service it belongs to (zero for none).
type TrafficRow struct {
	Minute time.Time
	Host   string
	model.Ref
	TrafficCounts
}

// TrafficError is one request a host answered with a 5xx.
type TrafficError struct {
	Host string `json:"host"`
	// Ref is the service the host's route sends visitors to; absent for none.
	Ref        *model.Ref `json:"service,omitempty"`
	Time       time.Time  `json:"time"`
	Method     string     `json:"method"`
	Path       string     `json:"path"`
	Status     int        `json:"status"`
	DurationMs float64    `json:"duration_ms"`
}

// TrafficCursor is where the reading of the access log stands: the file and the offset after the last line counted.
type TrafficCursor struct {
	Path   string
	Inode  uint64
	Offset int64
}

// latColumns is "lat0, lat1, ..., lat15".
var latColumns = func() string {
	cols := make([]string, LatencyBuckets)
	for i := range cols {
		cols[i] = fmt.Sprintf("lat%d", i)
	}
	return strings.Join(cols, ", ")
}()

// trafficUpsert adds a row to one of the traffic tables: the counts add up, the service is the latest one.
func trafficUpsert(table string) string {
	sets := []string{"project = excluded.project", "service = excluded.service", "env = excluded.env", "max_ms = MAX(max_ms, excluded.max_ms)"}
	for _, c := range append([]string{"requests", "s2xx", "s3xx", "s4xx", "s5xx", "bytes"}, strings.Split(latColumns, ", ")...) {
		sets = append(sets, c+" = "+c+" + excluded."+c)
	}
	return `INSERT INTO ` + table + ` (ts, host, project, service, env, requests, s2xx, s3xx, s4xx, s5xx, bytes, max_ms, ` + latColumns + `)
		VALUES (?` + strings.Repeat(",?", 11+LatencyBuckets) + `)
		ON CONFLICT (ts, host) DO UPDATE SET ` + strings.Join(sets, ", ")
}

var (
	upsertMinutes = trafficUpsert("traffic_minutes")
	upsertHours   = trafficUpsert("traffic_hours")
)

// AddTraffic records what was read from the access log, and where the reading now stands, together: a crash between two
// calls loses nothing and counts nothing twice. Each row is added to its minute and to its hour; of the errors, only the
// latest trafficErrorsKept per host stay.
func (s *Store) AddTraffic(ctx context.Context, rows []TrafficRow, errs []TrafficError, cur TrafficCursor) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, q := range []struct {
		sql   string
		bound time.Duration
	}{{upsertMinutes, time.Minute}, {upsertHours, time.Hour}} {
		stmt, err := tx.PrepareContext(ctx, q.sql)
		if err != nil {
			return err
		}
		for _, r := range rows {
			args := []any{ms(r.Minute.Truncate(q.bound)), r.Host, r.Project, r.Service, r.Env, r.Requests, r.S2xx, r.S3xx, r.S4xx, r.S5xx, r.Bytes, r.MaxMs}
			for _, n := range r.Latency {
				args = append(args, n)
			}
			if _, err := stmt.ExecContext(ctx, args...); err != nil {
				stmt.Close()
				return err
			}
		}
		stmt.Close()
	}
	hosts := map[string]bool{}
	for _, e := range errs {
		var ref model.Ref
		if e.Ref != nil {
			ref = *e.Ref
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO traffic_errors (host, project, service, env, time, method, path, status, duration_ms) VALUES (?,?,?,?,?,?,?,?,?)`,
			e.Host, ref.Project, ref.Service, ref.Env, ms(e.Time), e.Method, e.Path, e.Status, e.DurationMs); err != nil {
			return err
		}
		hosts[e.Host] = true
	}
	for h := range hosts {
		if _, err := tx.ExecContext(ctx, `DELETE FROM traffic_errors WHERE host = ?1 AND rowid NOT IN (
			SELECT rowid FROM traffic_errors WHERE host = ?1 ORDER BY time DESC, rowid DESC LIMIT ?2)`, h, trafficErrorsKept); err != nil {
			return err
		}
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO traffic_cursor (id, path, inode, pos) VALUES (1, ?, ?, ?)
		ON CONFLICT (id) DO UPDATE SET path = excluded.path, inode = excluded.inode, pos = excluded.pos`, cur.Path, int64(cur.Inode), cur.Offset); err != nil {
		return err
	}
	return tx.Commit()
}

// ReadTrafficCursor returns where the reading of the access log stopped; the zero cursor when it never started.
func (s *Store) ReadTrafficCursor(ctx context.Context) (TrafficCursor, error) {
	var c TrafficCursor
	var inode int64
	err := s.db.QueryRowContext(ctx, `SELECT path, inode, pos FROM traffic_cursor WHERE id = 1`).Scan(&c.Path, &inode, &c.Offset)
	if errors.Is(err, sql.ErrNoRows) {
		return TrafficCursor{}, nil
	}
	c.Inode = uint64(inode)
	return c, err
}

// TrafficFilter narrows the traffic read: every field that is set must match.
type TrafficFilter struct {
	Host    string
	Project string
	// Ref, when set, keeps the hosts whose route sends visitors to that service.
	Ref *model.Ref
}

func (f TrafficFilter) where() (string, []any) {
	var conds []string
	var args []any
	if f.Host != "" {
		conds, args = append(conds, "host = ?"), append(args, f.Host)
	}
	if f.Project != "" {
		conds, args = append(conds, "project = ?"), append(args, f.Project)
	}
	if f.Ref != nil {
		conds, args = append(conds, "project = ? AND service = ? AND env = ?"), append(args, f.Ref.Project, f.Ref.Service, f.Ref.Env)
	}
	if len(conds) == 0 {
		return "", nil
	}
	return " AND " + strings.Join(conds, " AND "), args
}

// TrafficBucket is what one host served over one step of a series.
type TrafficBucket struct {
	Time time.Time
	Host string
	// Ref is the service of the host in the latest row of the bucket; zero for none.
	model.Ref
	TrafficCounts
}

// TrafficSeries returns what the hosts f selects served from since on, by host then time, in buckets of step. The hour
// table answers when hourly is set (the minutes are gone after TrafficMinutesKept), the minute table otherwise. A bucket
// without a request is absent.
func (s *Store) TrafficSeries(ctx context.Context, f TrafficFilter, since time.Time, step time.Duration, hourly bool) ([]TrafficBucket, error) {
	table := "traffic_minutes"
	if hourly {
		table = "traffic_hours"
	}
	stepMs := max(step.Milliseconds(), 1)
	where, args := f.where()
	sums := make([]string, LatencyBuckets)
	for i := range sums {
		sums[i] = fmt.Sprintf("SUM(lat%d)", i)
	}
	// The service of a bucket is the one of its latest row: ts DESC inside the group, which SQLite's bare columns follow
	// with MAX(ts).
	rows, err := s.db.QueryContext(ctx, `
		SELECT (ts / ?1) * ?1 AS bucket, host, project, service, env, MAX(ts), SUM(requests), SUM(s2xx), SUM(s3xx), SUM(s4xx), SUM(s5xx),
		  SUM(bytes), MAX(max_ms), `+strings.Join(sums, ", ")+`
		FROM `+table+` WHERE ts >= ?2`+where+` GROUP BY host, bucket ORDER BY host, bucket`,
		append([]any{stepMs, ms(since)}, args...)...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []TrafficBucket
	for rows.Next() {
		var b TrafficBucket
		var bucket, latest int64
		dest := []any{&bucket, &b.Host, &b.Project, &b.Service, &b.Env, &latest, &b.Requests, &b.S2xx, &b.S3xx, &b.S4xx, &b.S5xx, &b.Bytes, &b.MaxMs}
		for i := range b.Latency {
			dest = append(dest, &b.Latency[i])
		}
		if err := rows.Scan(dest...); err != nil {
			return nil, err
		}
		b.Time = time.UnixMilli(bucket).UTC()
		out = append(out, b)
	}
	return out, rows.Err()
}

// TrafficWindow is what one host served over a window: the alerts judge by it.
type TrafficWindow struct {
	Host string
	model.Ref
	Requests, Errors int64
}

// TrafficWindows returns, per host, the requests and the 5xx answers from since on.
func (s *Store) TrafficWindows(ctx context.Context, since time.Time) ([]TrafficWindow, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT host, project, service, env, MAX(ts), SUM(requests), SUM(s5xx) FROM traffic_minutes WHERE ts >= ? GROUP BY host ORDER BY host`, ms(since))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []TrafficWindow
	for rows.Next() {
		var w TrafficWindow
		var latest int64
		if err := rows.Scan(&w.Host, &w.Project, &w.Service, &w.Env, &latest, &w.Requests, &w.Errors); err != nil {
			return nil, err
		}
		out = append(out, w)
	}
	return out, rows.Err()
}

// TrafficErrors returns the latest 5xx answers of the hosts f selects from since on, newest first, at most limit.
func (s *Store) TrafficErrors(ctx context.Context, f TrafficFilter, since time.Time, limit int) ([]TrafficError, error) {
	where, args := f.where()
	rows, err := s.db.QueryContext(ctx, `SELECT host, project, service, env, time, method, path, status, duration_ms FROM traffic_errors
		WHERE time >= ?`+where+` ORDER BY time DESC, rowid DESC LIMIT ?`, append(append([]any{ms(since)}, args...), limit)...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []TrafficError{}
	for rows.Next() {
		var e TrafficError
		var ref model.Ref
		var at int64
		if err := rows.Scan(&e.Host, &ref.Project, &ref.Service, &ref.Env, &at, &e.Method, &e.Path, &e.Status, &e.DurationMs); err != nil {
			return nil, err
		}
		if ref != (model.Ref{}) {
			e.Ref = &ref
		}
		e.Time = time.UnixMilli(at).UTC()
		out = append(out, e)
	}
	return out, rows.Err()
}
