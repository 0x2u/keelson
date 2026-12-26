// Package store keeps the agent's local history in SQLite: deployments with their steps and logs, what serves now, the
// generated environments, the runs of jobs, the resource history, the server's event stream, and the ledgers (replayed
// signatures, enrolments, idempotency keys). Everything about a running thing is keyed by its model.Ref: three columns
// (project, service, env), never a concatenated name.
package store

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	_ "modernc.org/sqlite" // pure-Go driver: keeps the agent a static binary
)

// ErrNotFound is returned when a record does not exist.
var ErrNotFound = errors.New("not found")

// ErrBadCursor is returned for a pagination token that this store did not issue.
var ErrBadCursor = errors.New("invalid cursor")

// Page is one page of a list read with a cursor. Next is the token that asks for the page after this one; it is empty on
// the last page.
type Page[T any] struct {
	Items []T    `json:"items"`
	Next  string `json:"next,omitempty"`
}

const (
	defaultPageSize = 50
	maxPageSize     = 500
)

// pageLimit is the number of rows a page holds for a requested limit: the default when none is asked, never more than
// maxPageSize.
func pageLimit(n int) int {
	switch {
	case n <= 0:
		return defaultPageSize
	case n > maxPageSize:
		return maxPageSize
	}
	return n
}

// encodeCursor is the opaque token of a position in a list ordered by (instant, id), newest first.
func encodeCursor(at int64, id string) string {
	return base64.RawURLEncoding.EncodeToString([]byte(strconv.FormatInt(at, 10) + ":" + id))
}

func decodeCursor(token string) (at int64, id string, err error) {
	raw, err := base64.RawURLEncoding.DecodeString(token)
	if err != nil {
		return 0, "", ErrBadCursor
	}
	num, id, ok := strings.Cut(string(raw), ":")
	if !ok || id == "" {
		return 0, "", ErrBadCursor
	}
	at, err = strconv.ParseInt(num, 10, 64)
	if err != nil {
		return 0, "", ErrBadCursor
	}
	return at, id, nil
}

// Store is the agent's SQLite database.
type Store struct {
	db   *sql.DB
	path string
}

// migrations[i] upgrades the schema from version i to i+1. Entries are never edited once released: a change is a new entry.
var migrations = []string{`
-- A deployment is one attempt to put a version of a service of an environment into service, whatever its kind: the same
-- record for a container, a static site, a set of files, a job run and a database operation. version is a string of the
-- kind (an image reference, a version identifier, a run number); detail is JSON typed by kind. change_id groups the
-- deployments one commit caused. waiting_for says what a pending deployment waits for: "approval", "slot" or nothing.
CREATE TABLE deployments (
  id               TEXT PRIMARY KEY,
  project          TEXT NOT NULL,
  service          TEXT NOT NULL,
  env              TEXT NOT NULL,
  kind             TEXT NOT NULL,
  version          TEXT NOT NULL DEFAULT '',
  previous_version TEXT NOT NULL DEFAULT '',
  serving_version  TEXT NOT NULL DEFAULT '',
  status           TEXT NOT NULL,
  trigger          TEXT NOT NULL,
  actor            TEXT NOT NULL DEFAULT '',
  change_id        TEXT NOT NULL DEFAULT '',
  commit_sha       TEXT NOT NULL DEFAULT '',
  branch           TEXT NOT NULL DEFAULT '',
  detail           TEXT NOT NULL DEFAULT '',
  error            TEXT NOT NULL DEFAULT '',
  waiting_for      TEXT NOT NULL DEFAULT '',
  created_at       INTEGER NOT NULL,
  started_at       INTEGER,
  finished_at      INTEGER,
  committed_at     INTEGER
);
CREATE INDEX deployments_created ON deployments (created_at DESC, id DESC);
CREATE INDEX deployments_ref_created ON deployments (project, service, env, created_at DESC, id DESC);
CREATE INDEX deployments_change ON deployments (change_id) WHERE change_id <> '';
CREATE INDEX deployments_status ON deployments (status);
CREATE INDEX deployments_finished ON deployments (finished_at) WHERE finished_at IS NOT NULL;

-- The steps of a deployment, in the order they were drawn or reached. A step planned up front is pending until the
-- deployment reaches it.
CREATE TABLE deployment_steps (
  seq           INTEGER PRIMARY KEY AUTOINCREMENT,
  deployment_id TEXT NOT NULL REFERENCES deployments (id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  status        TEXT NOT NULL,
  started_at    INTEGER,
  finished_at   INTEGER,
  detail        TEXT NOT NULL DEFAULT ''
);
CREATE INDEX deployment_steps_dep ON deployment_steps (deployment_id, seq);

-- The log of a deployment; step is the step that was running when a line was written.
CREATE TABLE deployment_events (
  seq           INTEGER PRIMARY KEY AUTOINCREMENT,
  deployment_id TEXT NOT NULL REFERENCES deployments (id) ON DELETE CASCADE,
  time          INTEGER NOT NULL,
  level         TEXT NOT NULL,
  message       TEXT NOT NULL,
  step          TEXT NOT NULL DEFAULT ''
);
CREATE INDEX deployment_events_dep ON deployment_events (deployment_id, seq);
CREATE INDEX deployment_events_time ON deployment_events (time);

-- The manual gate of a deployment. decision is empty until somebody decides.
CREATE TABLE approvals (
  deployment_id TEXT PRIMARY KEY REFERENCES deployments (id) ON DELETE CASCADE,
  requested_at  INTEGER NOT NULL,
  decided_at    INTEGER,
  decided_by    TEXT NOT NULL DEFAULT '',
  decision      TEXT NOT NULL DEFAULT ''
);

-- What serves a (service, environment) now: the version, and for a container where it listens.
CREATE TABLE service_state (
  project    TEXT NOT NULL,
  service    TEXT NOT NULL,
  env        TEXT NOT NULL,
  kind       TEXT NOT NULL,
  version    TEXT NOT NULL DEFAULT '',
  container  TEXT NOT NULL DEFAULT '',
  host_port  INTEGER NOT NULL DEFAULT 0,
  detail     TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (project, service, env)
);

-- Versions that exist on this server and nowhere else: built here, received from another server, or published here. A
-- redeployment of one must not pull it.
CREATE TABLE versions (
  project TEXT NOT NULL,
  service TEXT NOT NULL,
  env     TEXT NOT NULL,
  version TEXT NOT NULL,
  at      INTEGER NOT NULL,
  origin  TEXT NOT NULL,
  PRIMARY KEY (project, service, env, version)
);

-- Generated environments (a preview per pull request): one row per instance, defined by the template of the project's
-- file and not by the files themselves. name is the environment name ("pr-12"), key what generated it (the pull request
-- number).
CREATE TABLE environments (
  project       TEXT NOT NULL,
  name          TEXT NOT NULL,
  template      TEXT NOT NULL,
  key           TEXT NOT NULL,
  domain        TEXT NOT NULL DEFAULT '',
  version       TEXT NOT NULL DEFAULT '',
  deployment_id TEXT NOT NULL DEFAULT '',
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  expires_at    INTEGER NOT NULL,
  PRIMARY KEY (project, name),
  UNIQUE (project, template, key)
);
CREATE INDEX environments_expires ON environments (expires_at);

-- One execution of a job.
CREATE TABLE job_runs (
  id          TEXT PRIMARY KEY,
  project     TEXT NOT NULL,
  service     TEXT NOT NULL,
  env         TEXT NOT NULL,
  trigger     TEXT NOT NULL,
  status      TEXT NOT NULL,
  detail      TEXT NOT NULL DEFAULT '',
  output      TEXT NOT NULL DEFAULT '',
  started_at  INTEGER NOT NULL,
  finished_at INTEGER
);
CREATE INDEX job_runs_ref_started ON job_runs (project, service, env, started_at DESC, id DESC);

-- When a service went down and came back, as its watcher decided it (the same consecutive-observation threshold as the
-- down alert). state is "up" or "down". The first row of a service is when the watcher first judged it, which is where
-- its availability starts to be known.
CREATE TABLE transitions (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  project TEXT NOT NULL,
  service TEXT NOT NULL,
  env     TEXT NOT NULL,
  ts      INTEGER NOT NULL,
  state   TEXT NOT NULL
);
CREATE INDEX transitions_ref_ts ON transitions (project, service, env, ts);

-- Resource history, one row per running container per sampling cycle. The identity is that of the service the container
-- belongs to (so the history follows the service across deployments, each of which is a new container); a container the
-- agent does not manage has none.
CREATE TABLE stats (
  ts        INTEGER NOT NULL,
  container TEXT NOT NULL,
  project   TEXT NOT NULL DEFAULT '',
  service   TEXT NOT NULL DEFAULT '',
  env       TEXT NOT NULL DEFAULT '',
  cpu       REAL NOT NULL,
  mem       INTEGER NOT NULL,
  mem_limit INTEGER NOT NULL
);
CREATE INDEX stats_ref_ts ON stats (project, service, env, ts);
CREATE INDEX stats_container_ts ON stats (container, ts DESC);
CREATE INDEX stats_ts ON stats (ts);

-- The server's event stream, read with a cursor (SSE Last-Event-ID). seq is never reused, so an id a client holds stays
-- meaningful after the old rows are pruned.
CREATE TABLE server_events (
  seq           INTEGER PRIMARY KEY AUTOINCREMENT,
  time          INTEGER NOT NULL,
  type          TEXT NOT NULL,
  project       TEXT NOT NULL DEFAULT '',
  service       TEXT NOT NULL DEFAULT '',
  env           TEXT NOT NULL DEFAULT '',
  deployment_id TEXT NOT NULL DEFAULT '',
  data          TEXT NOT NULL DEFAULT ''
);
CREATE INDEX server_events_time ON server_events (time);

-- The answer given to a write that carried an idempotency key, so that a retry gets the same answer.
CREATE TABLE idempotency (
  key        TEXT PRIMARY KEY,
  method     TEXT NOT NULL,
  path       TEXT NOT NULL,
  status     INTEGER NOT NULL,
  body       BLOB NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idempotency_created ON idempotency (created_at);

-- Signatures of signed requests already served, until they expire: replay protection.
CREATE TABLE seen_requests (
  signature  TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);

-- The history of the configuration files. scope is "" for the server's file, the project name for a project's.
CREATE TABLE config_versions (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  scope   TEXT NOT NULL DEFAULT '',
  at      INTEGER NOT NULL,
  hash    TEXT NOT NULL,
  source  TEXT NOT NULL,
  actor   TEXT NOT NULL DEFAULT '',
  comment TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL
);
CREATE INDEX config_versions_scope ON config_versions (scope, id DESC);

-- Every request the agent acted on. The path carries the reference of what it touched.
CREATE TABLE audit_log (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  at     INTEGER NOT NULL,
  actor  TEXT NOT NULL DEFAULT '',
  ip     TEXT NOT NULL DEFAULT '',
  method TEXT NOT NULL,
  path   TEXT NOT NULL,
  action TEXT NOT NULL,
  status INTEGER NOT NULL,
  detail TEXT NOT NULL DEFAULT ''
);

-- One-time enrolment codes that have been redeemed. A code is only ever kept as its SHA-256 hash. A pending code is a
-- root-owned file under the enrolment directory, not a row: the CLI that creates codes runs as root and must not open
-- this database (the agent owns it). The row is inserted by the redemption itself, so the primary key makes "used
-- exactly once" an atomic decision. Rows are pruned once expires_at has passed: an expired code is refused anyway.
CREATE TABLE enrolments (
  hash       TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL,
  used_at    INTEGER NOT NULL
);

-- What the readiness checklist is computed from: the latest successful proof per (kind, database), where kind is "key" (an
-- identity decrypted a backup), "restore" (a backup restored into a scratch database) or "alert" (every notification
-- channel delivered a test). An alert has no database: its identity is empty.
CREATE TABLE proofs (
  kind    TEXT NOT NULL,
  project TEXT NOT NULL DEFAULT '',
  service TEXT NOT NULL DEFAULT '',
  env     TEXT NOT NULL DEFAULT '',
  at      INTEGER NOT NULL,
  PRIMARY KEY (kind, project, service, env)
);

-- One restore test of a backup into a scratch database. scratch is the database created for it until it is dropped (empty
-- after): a test cut short by a crash leaves it here for the next start to drop. tables is the JSON list of row counts.
CREATE TABLE restore_tests (
  id          TEXT PRIMARY KEY,
  project     TEXT NOT NULL,
  service     TEXT NOT NULL,
  env         TEXT NOT NULL,
  backup      TEXT NOT NULL,
  backup_time INTEGER NOT NULL,
  scratch     TEXT NOT NULL,
  status      TEXT NOT NULL,
  error       TEXT NOT NULL DEFAULT '',
  tables      TEXT NOT NULL DEFAULT '[]',
  started_at  INTEGER NOT NULL,
  finished_at INTEGER
);
CREATE INDEX restore_tests_ref_started ON restore_tests (project, service, env, started_at DESC);

-- The host's own load, memory and disk, one row per sampling cycle (the same 30 s cycle as stats). A part the machine does
-- not expose is NULL.
CREATE TABLE host_stats (
  ts         INTEGER PRIMARY KEY,
  load1      REAL,
  mem_total  INTEGER,
  mem_avail  INTEGER,
  disk_total INTEGER,
  disk_free  INTEGER
);
`, `
-- What the proxy served, from its access log, per host: one row per minute (kept 48 hours) and one per hour (kept 30 days),
-- both added to as the lines are read. project, service and env are the service the host's route sent visitors to when the
-- row was last written (empty for a redirect, an address, or a host no route names, which is counted under host ''). The
-- latency of the requests is a histogram: lat<i> counts those that took at most LatencyBoundsMs[i], the last one the rest.
CREATE TABLE traffic_minutes (
  ts       INTEGER NOT NULL,
  host     TEXT NOT NULL,
  project  TEXT NOT NULL DEFAULT '',
  service  TEXT NOT NULL DEFAULT '',
  env      TEXT NOT NULL DEFAULT '',
  requests INTEGER NOT NULL,
  s2xx     INTEGER NOT NULL,
  s3xx     INTEGER NOT NULL,
  s4xx     INTEGER NOT NULL,
  s5xx     INTEGER NOT NULL,
  bytes    INTEGER NOT NULL,
  max_ms   REAL NOT NULL,
  lat0 INTEGER NOT NULL, lat1 INTEGER NOT NULL, lat2 INTEGER NOT NULL, lat3 INTEGER NOT NULL,
  lat4 INTEGER NOT NULL, lat5 INTEGER NOT NULL, lat6 INTEGER NOT NULL, lat7 INTEGER NOT NULL,
  lat8 INTEGER NOT NULL, lat9 INTEGER NOT NULL, lat10 INTEGER NOT NULL, lat11 INTEGER NOT NULL,
  lat12 INTEGER NOT NULL, lat13 INTEGER NOT NULL, lat14 INTEGER NOT NULL, lat15 INTEGER NOT NULL,
  PRIMARY KEY (ts, host)
);
CREATE TABLE traffic_hours (
  ts       INTEGER NOT NULL,
  host     TEXT NOT NULL,
  project  TEXT NOT NULL DEFAULT '',
  service  TEXT NOT NULL DEFAULT '',
  env      TEXT NOT NULL DEFAULT '',
  requests INTEGER NOT NULL,
  s2xx     INTEGER NOT NULL,
  s3xx     INTEGER NOT NULL,
  s4xx     INTEGER NOT NULL,
  s5xx     INTEGER NOT NULL,
  bytes    INTEGER NOT NULL,
  max_ms   REAL NOT NULL,
  lat0 INTEGER NOT NULL, lat1 INTEGER NOT NULL, lat2 INTEGER NOT NULL, lat3 INTEGER NOT NULL,
  lat4 INTEGER NOT NULL, lat5 INTEGER NOT NULL, lat6 INTEGER NOT NULL, lat7 INTEGER NOT NULL,
  lat8 INTEGER NOT NULL, lat9 INTEGER NOT NULL, lat10 INTEGER NOT NULL, lat11 INTEGER NOT NULL,
  lat12 INTEGER NOT NULL, lat13 INTEGER NOT NULL, lat14 INTEGER NOT NULL, lat15 INTEGER NOT NULL,
  PRIMARY KEY (ts, host)
);

-- The latest requests each host answered with a 5xx (a few per host): the path without its query, never the client.
CREATE TABLE traffic_errors (
  host        TEXT NOT NULL,
  project     TEXT NOT NULL DEFAULT '',
  service     TEXT NOT NULL DEFAULT '',
  env         TEXT NOT NULL DEFAULT '',
  time        INTEGER NOT NULL,
  method      TEXT NOT NULL,
  path        TEXT NOT NULL,
  status      INTEGER NOT NULL,
  duration_ms REAL NOT NULL
);
CREATE INDEX traffic_errors_host_time ON traffic_errors (host, time DESC);

-- Where the reading of the access log stands: the file (its path and inode) and the offset after the last line counted.
-- It is written in the same transaction as the counts, so a restart neither counts a line twice nor skips one.
CREATE TABLE traffic_cursor (
  id     INTEGER PRIMARY KEY CHECK (id = 1),
  path   TEXT NOT NULL,
  inode  INTEGER NOT NULL,
  pos    INTEGER NOT NULL
);
`, `
-- The disk of the host once an hour, kept 30 days whatever platform.retention says of the stats: when it will be full is
-- worked out from days, and the stats are kept for one by default.
CREATE TABLE host_disk (
  ts    INTEGER PRIMARY KEY,
  total INTEGER NOT NULL,
  free  INTEGER NOT NULL
);
INSERT INTO host_disk SELECT (ts / 3600000) * 3600000 AS hour, disk_total, disk_free FROM host_stats WHERE disk_total > 0 GROUP BY hour HAVING ts = MIN(ts);
`, `
-- A gate may ask for several people, and not for the one who asked for the deployment. approval_votes has who approved so
-- far: the last one needed is the decision.
ALTER TABLE approvals ADD COLUMN needed INTEGER NOT NULL DEFAULT 1;
ALTER TABLE approvals ADD COLUMN self_approval INTEGER NOT NULL DEFAULT 1;
CREATE TABLE approval_votes (
  deployment_id TEXT NOT NULL REFERENCES approvals (deployment_id) ON DELETE CASCADE,
  who           TEXT NOT NULL,
  at            INTEGER NOT NULL,
  PRIMARY KEY (deployment_id, who)
);
INSERT INTO approval_votes SELECT deployment_id, decided_by, decided_at FROM approvals WHERE decision = 'approved' AND decided_at IS NOT NULL;
`, `
-- The other containers of a service that runs several replicas, as JSON: [{"container", "host_port"}].
ALTER TABLE service_state ADD COLUMN others TEXT NOT NULL DEFAULT '';
`, `
-- The managed databases a generated environment has of its own. They outlive what the project's file says: each is dropped
-- with its environment.
CREATE TABLE environment_databases (
  project  TEXT NOT NULL,
  env      TEXT NOT NULL,
  database TEXT NOT NULL,
  PRIMARY KEY (project, env, database)
);
`}

// Open opens (creating if needed) the database at path.
func Open(path string) (*Store, error) {
	// WAL lets readers (SSE pollers) proceed while a deployment writes.
	dsn := "file:" + path + "?_pragma=journal_mode(WAL)&_pragma=busy_timeout(5000)&_pragma=foreign_keys(1)"
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1) // one writer; the workload is tiny
	s := &Store{db: db, path: path}
	if err := s.migrate(); err != nil {
		db.Close()
		return nil, err
	}
	return s, nil
}

// SchemaVersion is the schema version this agent writes and the newest it can open.
func SchemaVersion() int { return len(migrations) }

// ReadSchemaVersion reads the schema version of the database at path without changing it (Open would migrate it, and copy
// it first): what a check wants to know before an agent starts on it.
func ReadSchemaVersion(path string) (int, error) {
	db, err := sql.Open("sqlite", "file:"+path+"?mode=ro&_pragma=busy_timeout(2000)")
	if err != nil {
		return 0, err
	}
	defer db.Close()
	var v int
	if err := db.QueryRow("PRAGMA user_version").Scan(&v); err != nil {
		return 0, err
	}
	return v, nil
}

func (s *Store) migrate() error {
	var v int
	if err := s.db.QueryRow("PRAGMA user_version").Scan(&v); err != nil {
		return err
	}
	if v > len(migrations) {
		return fmt.Errorf("database schema version %d is newer than this agent supports", v)
	}
	// An existing database about to change shape is copied first: a schema upgrade is forward-only, and an older agent
	// refuses a newer schema, so this copy is what going back to the previous version restores. Best effort: a full disk
	// must not stop an agent that would otherwise start.
	if v > 0 && v < len(migrations) {
		_ = s.Snapshot(context.Background(), fmt.Sprintf("%s.before-upgrade-from-v%d", s.path, v))
	}
	for ; v < len(migrations); v++ {
		tx, err := s.db.Begin()
		if err != nil {
			return err
		}
		if _, err := tx.Exec(migrations[v]); err != nil {
			tx.Rollback()
			return fmt.Errorf("migrate schema to version %d: %w", v+1, err)
		}
		// PRAGMA does not accept bound parameters.
		if _, err := tx.Exec(fmt.Sprintf("PRAGMA user_version = %d", v+1)); err != nil {
			tx.Rollback()
			return err
		}
		if err := tx.Commit(); err != nil {
			return err
		}
	}
	return nil
}

// Close closes the database.
func (s *Store) Close() error { return s.db.Close() }

// NewID returns a random identifier for a deployment, a run or a test.
func NewID() string {
	var b [8]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(err) // crypto/rand does not fail on supported platforms
	}
	return hex.EncodeToString(b[:])
}

func ms(t time.Time) int64 { return t.UnixMilli() }

// msOrNil is the instant for SQL, NULL for nil.
func msOrNil(t *time.Time) any {
	if t == nil {
		return nil
	}
	return t.UnixMilli()
}

// instant reads an instant back; a NULL is nil.
func instant(n sql.NullInt64) *time.Time {
	if !n.Valid {
		return nil
	}
	t := time.UnixMilli(n.Int64).UTC()
	return &t
}

type scanner interface{ Scan(dest ...any) error }

// RecordRequest remembers a signature until expires. It reports false when the signature was already recorded: the
// request is a replay.
func (s *Store) RecordRequest(ctx context.Context, signature string, now, expires time.Time) (fresh bool, err error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `DELETE FROM seen_requests WHERE expires_at < ?`, ms(now)); err != nil {
		return false, err
	}
	res, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO seen_requests (signature, expires_at) VALUES (?, ?)`, signature, ms(expires))
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return false, err
	}
	return n == 1, tx.Commit()
}
