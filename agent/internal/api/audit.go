package api

import (
	"context"
	"net"
	"net/http"
	"strings"

	"github.com/0x2u/keelson/agent/internal/store"
)

// HeaderActor names who sent a signed request ("dashboard", "ci"). It is not signed: it labels the audit log,
// it does not authenticate anyone (only holders of the deploy secret can send a signed request at all).
const HeaderActor = "X-Keelson-Actor"

// auditActions names the routes worth recording. A route that is absent, or maps to "", is not recorded: validating a
// document happens at every pause in typing and would drown the log. The actions are the vocabulary of the audit log; what
// a request carried (a secret, an identity) is never part of it.
var auditActions = map[string]string{
	"PUT /v2/projects/{project}/config":                        "project.save",
	"PATCH /v2/projects/{project}/config":                      "project.edit",
	"DELETE /v2/projects/{project}":                            "project.delete",
	"POST /v2/projects/{project}/config/versions/{id}/restore": "project.restore",
	"PUT /v2/server/config":                                    "server.save",
	"PATCH /v2/server/config":                                  "server.edit",
	"POST /v2/server/config/versions/{id}/restore":             "server.restore",
	"POST /v2/services/{ref}/actions":                          "service.action",
	"POST /v2/services/{ref}/deployments":                      "deploy",
	"POST /v2/deployments/{id}/cancel":                         "deployment.cancel",
	"POST /v2/deployments/{id}/approve":                        "deployment.approve",
	"POST /v2/deployments/{id}/reject":                         "deployment.reject",
	"POST /v2/deployments/{id}/retry":                          "deployment.retry",
	"POST /v2/services/{ref}/rollback":                         "rollback",
	"POST /v2/services/{ref}/promote":                          "promote",
	"PUT /v2/projects/{project}/environments/{pr}":             "preview.deploy",
	"DELETE /v2/projects/{project}/environments/{pr}":          "preview.remove",
	"POST /v2/services/{ref}/runs":                             "job.run",
	"POST /v2/services/{ref}/backups":                          "database.backup",
	"POST /v2/services/{ref}/restore":                          "database.restore",
	"POST /v2/services/{ref}/restore-test":                     "database.restore_test",
	"POST /v2/services/{ref}/verify-key":                       "database.verify_key",
	"POST /v2/services/{ref}/explore/rows":                     "database.read",
	"POST /v2/services/{ref}/clone":                            "database.clone",
	"POST /v2/services/{ref}/rotate-password":                  "database.rotate_password",
	"PUT /v2/secrets":                                          "secrets.set", // secrets.unset when the request only removes names
	"DELETE /v2/secrets":                                       "secrets.delete",
	"PUT /v2/connections/{type}/{name}":                        "connection.set",
	"DELETE /v2/connections/{type}/{name}":                     "connection.delete",
	"POST /v2/connections/{type}/{name}/test":                  "connection.test",
	"POST /v2/server/observed/{container}/adopt":               "observed.adopt",
	"POST /v2/notifications/test":                              "notifications.test",
	"POST /v2/notifications/server":                            "notifications.server",
	"POST /v2/notifications/site":                              "notifications.site",
	"POST /v2/artifacts/export":                                "artifact.export",
	"PUT /v2/artifacts/import":                                 "artifact.import",
	"POST /v2/server/postgres/update":                          "postgres.update",
	"POST /v2/server/mysql/update":                             "mysql.update",
	"POST /v2/server/postgres/upgrade":                         "postgres.upgrade",
	"POST /v2/server/postgres/revert":                          "postgres.revert",
	"DELETE /v2/server/postgres/previous":                      "postgres.drop_previous",
	"PUT /v2/server/dashboard-backup":                          "server.dashboard-backup",
	"PUT /v2/server/update":                                    "agent.update",
	"PUT /v2/server/restart":                                   "server.restart",
	"DELETE /v2/server/restart":                                "server.restart_cancel",
	"POST /v2/server/proxy/enable":                             "proxy.enable",
	"POST /v2/system/cleanup":                                  "system.cleanup",
	"POST /v2/server/backups":                                  "server.backup",
	"POST /v2/server/backups/restore":                          "server.restore_backup",
	"POST /v2/server/recovery-drill":                           "server.recovery_drill",
	"POST /v2/server/credentials/rotation":                     "credentials.rotate",
	"POST /v2/server/credentials/rotation/{id}/confirm":        "credentials.confirm",
	"DELETE /v2/server/credentials/rotation/{id}":              "credentials.abort",
}

type auditNoteKey struct{}

// auditNote lets a handler add what it did to the entry of its own request.
type auditNote struct{ detail, action string }

// noteAudit sets the detail of the audit entry of the current request.
func noteAudit(r *http.Request, detail string) {
	if n, ok := r.Context().Value(auditNoteKey{}).(*auditNote); ok {
		n.detail = detail
	}
}

// noteAuditAction replaces the action the route is recorded as, for a route whose requests do different things.
func noteAuditAction(r *http.Request, action string) {
	if n, ok := r.Context().Value(auditNoteKey{}).(*auditNote); ok {
		n.action = action
	}
}

// The status a handler wrote is read from the request log's statusRecorder (server.go), which wraps every response;
// it stays 0 when a handler writes a body without choosing a status, which means 200.
// serveAudited runs an authenticated request and records it afterwards, with the status it got.
func (s *Server) serveAudited(w http.ResponseWriter, r *http.Request, next http.Handler) {
	note := &auditNote{}
	r = r.WithContext(context.WithValue(r.Context(), auditNoteKey{}, note))
	rec := &statusRecorder{ResponseWriter: w}
	next.ServeHTTP(rec, r)

	action := auditActions[r.Pattern]
	if action == "" {
		return
	}
	if note.action != "" {
		action = note.action
	}
	status := rec.status
	if status == 0 {
		status = http.StatusOK
	}
	detail := note.detail
	if detail == "" {
		detail = pathDetail(r)
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	e := store.AuditEntry{
		At: s.now().UTC(), Actor: cleanActor(r.Header.Get(HeaderActor)), IP: host,
		Method: r.Method, Path: r.URL.Path, Action: action, Status: status, Detail: detail,
	}
	// The request has been answered: a failure to record it must not turn into an error for the caller.
	if err := s.d.Store.AddAudit(context.WithoutCancel(r.Context()), e); err != nil {
		s.log.Error("record audit entry", "err", err)
	}
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if v != "" {
			return v
		}
	}
	return ""
}

// cleanActor keeps a short, printable label.
func cleanActor(s string) string {
	s = strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f {
			return -1
		}
		return r
	}, strings.TrimSpace(s))
	if len(s) > 40 {
		s = s[:40]
	}
	return s
}

// pathDetail is what the entry says it was about when the handler did not say: the reference, project, deployment or
// connection the path names.
func pathDetail(r *http.Request) string {
	if t, n := r.PathValue("type"), r.PathValue("name"); t != "" && n != "" {
		return t + "/" + n
	}
	return firstNonEmpty(r.PathValue("ref"), r.PathValue("project"), r.PathValue("id"), r.PathValue("container"))
}
