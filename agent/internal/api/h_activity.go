package api

import (
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/notify"
	"github.com/0x2u/keelson/agent/internal/store"
)

const (
	auditBatch   = 200
	auditBatches = 50
)

func (s *Server) activityRoutes(h map[string]http.HandlerFunc) {
	h["GET /v2/notifications/history"] = s.notificationHistory
	h["POST /v2/notifications/test"] = s.testNotifications
	h["POST /v2/notifications/server"] = s.reportServer
	h["GET /v2/audit"] = s.listAudit
	h["GET /v2/delivery"] = s.delivery
}

// notificationHistory pages the ledger, newest first. The cursor is the sequence number of the last record sent.
func (s *Server) notificationHistory(w http.ResponseWriter, r *http.Request) {
	if s.d.Notifier == nil {
		unavailable(w, "the notifier")
		return
	}
	cursor, limit, ok := pageArgs(w, r)
	if !ok {
		return
	}
	var before int64
	if cursor != "" {
		n, err := strconv.ParseInt(cursor, 10, 64)
		if err != nil || n < 1 {
			s.fail(w, r, errBadCursor)
			return
		}
		before = n
	}
	out := apitypes.Page[apitypes.NotificationRecord]{Items: []apitypes.NotificationRecord{}}
	var last int64
	for _, rec := range s.d.Notifier.Events(notify.KeepHistory) { // newest first
		if before > 0 && rec.Seq >= before {
			continue
		}
		if len(out.Items) == limit {
			out.Next = strconv.FormatInt(last, 10)
			break
		}
		out.Items = append(out.Items, notificationOf(rec))
		last = rec.Seq
	}
	writeJSON(w, r, http.StatusOK, out)
}

func (s *Server) testNotifications(w http.ResponseWriter, r *http.Request) {
	if s.d.Notifier == nil {
		unavailable(w, "the notifier")
		return
	}
	c, cancel := contextWithTimeout(r, probeTimeout)
	defer cancel()
	res, err := s.d.Notifier.Test(c)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	out := apitypes.TestResult{Channels: make([]apitypes.ChannelResult, 0, len(res))}
	for _, ch := range res {
		out.Channels = append(out.Channels, apitypes.ChannelResult{Channel: ch.Connection, OK: ch.OK, Reason: apitypes.ProbeFailure(ch.Reason)})
	}
	writeJSON(w, r, http.StatusOK, out)
}

// maxServerName bounds the name of a server in a message.
const maxServerName = 100

// reportServer is POST /v2/notifications/server: the dashboard cannot send an alert, and a server that is gone cannot send
// its own, so one that answers does it. What is sent is written here, not by the caller.
func (s *Server) reportServer(w http.ResponseWriter, r *http.Request) {
	if s.d.Notifier == nil {
		unavailable(w, "the notifier")
		return
	}
	var q apitypes.ServerReport
	if !decode(w, r, &q, true) {
		return
	}
	name := strings.TrimSpace(q.Server)
	if name == "" || utf8.RuneCountInString(name) > maxServerName || strings.ContainsFunc(name, unicode.IsControl) {
		writeError(w, apitypes.CodeInvalid, "server is the name of a server, at most "+strconv.Itoa(maxServerName)+" characters")
		return
	}
	now := s.now()
	if q.Since.IsZero() || q.Since.After(now.Add(time.Minute)) {
		writeError(w, apitypes.CodeInvalid, "since is when the server stopped answering")
		return
	}
	lasted := max(now.Sub(q.Since).Round(time.Minute), time.Minute)
	e := notify.Event{Server: name, Time: now}
	switch q.State {
	case apitypes.ServerUnreachable:
		e.Type, e.Severity, e.Title = notify.EventServerUnreachable, notify.SeverityCritical, "The server does not answer"
		e.Message = fmt.Sprintf("The dashboard has had no answer from it since %s UTC (%s). The machine, its network or its agent is down: what it serves may be down too. This message comes from another server.", q.Since.UTC().Format("2006-01-02 15:04"), model.FormatDuration(lasted))
	case apitypes.ServerRecovered:
		e.Type, e.Severity, e.Title = notify.EventServerRecovered, notify.SeverityInfo, "The server answers again"
		e.Message = fmt.Sprintf("It had not answered the dashboard for %s.", model.FormatDuration(lasted))
	default:
		writeError(w, apitypes.CodeInvalid, "state is unreachable or recovered")
		return
	}
	noteAudit(r, name+": "+string(q.State))
	writeJSON(w, r, http.StatusOK, apitypes.ServerReportResult{Channels: s.d.Notifier.Tell(e)})
}

// auditAbout says an entry is about a project: its path names it (a project, one of its services) or its detail does.
func auditAbout(e store.AuditEntry, project string) bool {
	p := strings.TrimPrefix(e.Path, apitypes.Prefix)
	return p == "/projects/"+project || strings.HasPrefix(p, "/projects/"+project+"/") ||
		strings.HasPrefix(p, "/services/"+project+"/") || e.Detail == project || strings.HasPrefix(e.Detail, project+"/")
}

// listAudit pages the audit log, newest first; the cursor is the id of the last entry sent. The store pages by id only, so
// the filters are applied here, over as many of its pages as it takes to fill one of ours.
func (s *Server) listAudit(w http.ResponseWriter, r *http.Request) {
	cursor, limit, ok := pageArgs(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	var since time.Time
	if v := q.Get("since"); v != "" {
		t, err := time.Parse(time.RFC3339, v)
		if err != nil {
			writeError(w, apitypes.CodeInvalid, "since must be an RFC 3339 time")
			return
		}
		since = t
	}
	var before int64
	if cursor != "" {
		n, err := strconv.ParseInt(cursor, 10, 64)
		if err != nil || n < 1 {
			s.fail(w, r, errBadCursor)
			return
		}
		before = n
	}
	project, actor := q.Get("project"), q.Get("actor")
	c, cancel := reqCtx(r)
	defer cancel()
	out := apitypes.Page[store.AuditEntry]{Items: []store.AuditEntry{}}
	for i := 0; i < auditBatches; i++ {
		batch, err := s.d.Store.Audit(c, auditBatch, before)
		if err != nil {
			s.fail(w, r, err)
			return
		}
		for _, e := range batch {
			before = e.ID
			if !since.IsZero() && e.At.Before(since) {
				writeJSON(w, r, http.StatusOK, out)
				return
			}
			if (actor != "" && e.Actor != actor) || (project != "" && !auditAbout(e, project)) {
				continue
			}
			if len(out.Items) == limit {
				out.Next = strconv.FormatInt(out.Items[len(out.Items)-1].ID, 10)
				writeJSON(w, r, http.StatusOK, out)
				return
			}
			out.Items = append(out.Items, e)
		}
		if len(batch) < auditBatch {
			break
		}
	}
	writeJSON(w, r, http.StatusOK, out)
}

func (s *Server) delivery(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	days := 30
	if v := q.Get("days"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 || n > 30 {
			writeError(w, apitypes.CodeInvalid, "days is a number from 1 to 30")
			return
		}
		days = n
	}
	scope := store.Scope{Project: q.Get("project"), Service: q.Get("service"), Env: q.Get("env")}
	if scope.Service != "" && scope.Project == "" {
		writeError(w, apitypes.CodeInvalid, "service needs project")
		return
	}
	c, cancel := reqCtx(r)
	defer cancel()
	now := s.now()
	d, err := s.d.Store.Delivery(c, scope, now.Add(-time.Duration(days)*24*time.Hour), now)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, r, http.StatusOK, d)
}
