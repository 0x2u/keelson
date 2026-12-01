package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

// ServerEvent is one entry of the server's event stream: something that happened to a service, a deployment or the server.
// Seq orders the stream and is what a client resumes from (SSE Last-Event-ID).
type ServerEvent struct {
	Seq  int64     `json:"seq"`
	Time time.Time `json:"time"`
	Type string    `json:"type"`
	// Ref is zero for an event about the server or a project rather than one service.
	model.Ref
	DeploymentID string `json:"deployment_id,omitempty"`
	// Data is JSON typed by Type.
	Data json.RawMessage `json:"data,omitempty"`
}

// maxEventsAfter bounds one read of the stream.
const maxEventsAfter = 1000

// AddServerEvent appends an event to the stream and returns its seq. The event's Seq is ignored.
func (s *Store) AddServerEvent(ctx context.Context, e ServerEvent) (int64, error) {
	if e.Type == "" {
		return 0, errors.New("server event: no type")
	}
	if len(e.Data) > 0 && !json.Valid(e.Data) {
		return 0, fmt.Errorf("server event %s: data is not JSON", e.Type)
	}
	res, err := s.db.ExecContext(ctx,
		`INSERT INTO server_events (time, type, project, service, env, deployment_id, data) VALUES (?,?,?,?,?,?,?)`,
		ms(e.Time), e.Type, e.Project, e.Service, e.Env, e.DeploymentID, string(e.Data))
	if err != nil {
		return 0, err
	}
	return res.LastInsertId()
}

// EventsAfter returns the events with seq greater than after, oldest first, at most limit (1000 when zero or more): a client
// that holds the seq of the last event it saw gets exactly what it missed.
func (s *Store) EventsAfter(ctx context.Context, after int64, limit int) ([]ServerEvent, error) {
	if limit <= 0 || limit > maxEventsAfter {
		limit = maxEventsAfter
	}
	rows, err := s.db.QueryContext(ctx,
		`SELECT seq, time, type, project, service, env, deployment_id, data FROM server_events WHERE seq > ? ORDER BY seq LIMIT ?`, after, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []ServerEvent
	for rows.Next() {
		var e ServerEvent
		var t int64
		var data string
		if err := rows.Scan(&e.Seq, &t, &e.Type, &e.Project, &e.Service, &e.Env, &e.DeploymentID, &data); err != nil {
			return nil, err
		}
		e.Time = time.UnixMilli(t).UTC()
		if data != "" {
			e.Data = json.RawMessage(data)
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

// LastEventSeq is the seq of the newest event the stream ever had, zero when it never had one (a pruned event still
// counts: AUTOINCREMENT never reuses a seq): where a client that wants only what happens from now on starts.
func (s *Store) LastEventSeq(ctx context.Context) (int64, error) {
	var seq int64
	err := s.db.QueryRowContext(ctx, `SELECT COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'server_events'), 0)`).Scan(&seq)
	return seq, err
}
