package api

import (
	"context"
	"fmt"
	"net/http"
	"strconv"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/model"
)

func (s *Server) serverBackups(w http.ResponseWriter, r *http.Request) {
	if s.d.Databases == nil {
		unavailable(w, "the backup service")
		return
	}
	c, cancel := contextWithTimeout(r, probeTimeout)
	defer cancel()
	out, err := s.d.Databases.ServerBackups(c)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, r, http.StatusOK, out)
}

// backupServer answers when the backup ended: the files are small. A backup that failed is an answer, with ok false.
func (s *Server) backupServer(w http.ResponseWriter, r *http.Request) {
	if s.d.Databases == nil {
		unavailable(w, "the backup service")
		return
	}
	// Not the request's context: a client that gives up does not leave the backup half made.
	run, err := s.d.Databases.BackupServer(context.WithoutCancel(r.Context()))
	if err != nil {
		s.fail(w, r, err)
		return
	}
	if run.OK {
		noteAudit(r, run.Key)
	} else {
		noteAudit(r, "failed")
	}
	writeJSON(w, r, http.StatusOK, run)
}

func (s *Server) restoreServer(w http.ResponseWriter, r *http.Request) {
	if s.d.Databases == nil {
		unavailable(w, "the backup service")
		return
	}
	var q apitypes.ServerRestoreRequest
	if !decode(w, r, &q, true) {
		return
	}
	// The identity lives in this call: it is neither logged, audited nor echoed.
	out, changed, err := s.d.Databases.RestoreServer(context.WithoutCancel(r.Context()), q, actorOf(r))
	if err != nil {
		s.fail(w, r, err)
		return
	}
	if !out.Applied {
		noteAudit(r, "looked into "+q.Backup)
		writeJSON(w, r, http.StatusOK, out)
		return
	}
	noteAudit(r, fmt.Sprintf("%s: %d projects, %d secrets", q.Backup, len(out.Projects), out.Secrets))
	if s.d.OnConnectionsChanged != nil {
		s.d.OnConnectionsChanged()
	}
	for _, scope := range changed {
		hash := ""
		if scope == "" {
			if f, err := s.d.Config.Server(); err == nil {
				hash = f.Hash
			}
		} else if f, err := s.d.Config.Project(scope); err == nil {
			hash = f.Hash
		}
		s.record(r.Context(), apitypes.EventConfigChanged, model.Ref{Project: scope}, apitypes.ConfigChange{Project: scope, Hash: hash, Source: apitypes.ConfigRestore})
	}
	writeJSON(w, r, http.StatusOK, out)
}

// maxDashboardCopy bounds the body of storeDashboardBackup.
const maxDashboardCopy = 256 << 20

// storeDashboardBackup takes the copy of a dashboard's data. The body is streamed: the signature covers the query, which
// announces its SHA-256.
func (s *Server) storeDashboardBackup(w http.ResponseWriter, r *http.Request) {
	if s.d.Databases == nil {
		unavailable(w, "the backup service")
		return
	}
	q := r.URL.Query()
	keep, _ := strconv.Atoi(q.Get("keep")) // what is not a number is out of range
	p := apitypes.DashboardBackupParams{Name: q.Get("name"), SHA256: q.Get("sha256"), Keep: keep}
	out, err := s.d.Databases.StoreDashboardBackup(r.Context(), p, http.MaxBytesReader(w, r.Body, maxDashboardCopy))
	if err != nil {
		s.fail(w, r, err)
		return
	}
	noteAudit(r, out.Key)
	writeJSON(w, r, http.StatusOK, out)
}

// serverBackupCheck is the line of the machine's health about what would be lost with it.
func serverBackupCheck(b apitypes.ServerBackups, projects int) apitypes.HostCheck {
	out := apitypes.HostCheck{ID: "server-backup", Category: apitypes.HostCategorySystem, Title: "Backup of the server"}
	const fix = "Turn it on in the Backups section of the server's Settings, with a key and an S3 connection."
	switch {
	case !b.Scheduled && projects == 0:
		out.Status, out.Detail = apitypes.HostCheckOK, "This server has no project yet: there is nothing to save."
	case !b.Scheduled:
		out.Status, out.Detail, out.Fix = apitypes.HostCheckInfo, "Nothing saves the configuration and the secrets of this server elsewhere: they are lost with the machine.", fix
	case b.LastRun == nil:
		out.Status, out.Detail = apitypes.HostCheckUnknown, "The first backup of the server has not been made yet."
	case !b.LastRun.OK:
		out.Status = apitypes.HostCheckWarn
		out.Detail = "The last backup of the server failed. " + lastGood(b)
		out.Fix = "The Backups section of the server's Settings says why. It is tried again every hour."
	case !b.OffServer:
		out.Status = apitypes.HostCheckWarn
		out.Detail = "The backups of the server stay on this machine: they are lost with it."
		out.Fix = "Add an S3 connection to the destinations, in the Backups section of the server's Settings."
	default:
		out.Status, out.Detail = apitypes.HostCheckOK, lastGood(b)
	}
	return out
}

func lastGood(b apitypes.ServerBackups) string {
	if b.LastSuccess == nil {
		return "None was ever made."
	}
	return "The last good one is of " + b.LastSuccess.StartedAt.UTC().Format("2006-01-02 15:04") + " UTC."
}
