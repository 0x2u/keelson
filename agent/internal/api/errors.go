package api

import (
	"context"
	"errors"
	"net/http"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/build"
	"github.com/0x2u/keelson/agent/internal/confmgr"
	"github.com/0x2u/keelson/agent/internal/databases"
	"github.com/0x2u/keelson/agent/internal/deploy"
	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/explore"
	"github.com/0x2u/keelson/agent/internal/imagescan"
	"github.com/0x2u/keelson/agent/internal/jobs"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/pastlogs"
	"github.com/0x2u/keelson/agent/internal/platformdb"
	"github.com/0x2u/keelson/agent/internal/proxy"
	"github.com/0x2u/keelson/agent/internal/secrets"
	"github.com/0x2u/keelson/agent/internal/store"
)

// fail answers an error of one of the agent's packages with the code that names its kind. The text of the errors that
// reach a person is the package's own (they are written to be shown); an error that may quote a path, a host or what a
// remote system printed is reduced to its kind, and the cause goes to the log.
func (s *Server) fail(w http.ResponseWriter, r *http.Request, err error) {
	var (
		changed  *confmgr.ChangedError
		cfgBad   *confmgr.InvalidError
		cfgBusy  *confmgr.BusyError
		secBad   *secrets.InvalidError
		blocked  *deploy.BlockedError
		stopped  *deploy.StoppedError
		dbReq    *databases.RequestError
		exReq    *explore.RequestError
		dbQuery  *databases.QueryError
		pgReq    *platformdb.RequestError
		pgClash  *platformdb.ConflictError
		pgInst   *platformdb.InstanceError
		dockerEr *docker.Error
		tooBig   *http.MaxBytesError
		setup    *proxy.SetupError
	)
	switch {
	case errors.As(err, &setup):
		if setup.Err != nil {
			s.log.Error("could not set the proxy up", "path", r.URL.Path, "reason", setup.Reason, "err", setup.Err)
		}
		writeErrorBody(w, setup.Code.Status(), apitypes.ErrorBody{Error: setup.Msg, Code: setup.Code, Reason: setup.Reason})
	case errors.As(err, &changed):
		writeErrorBody(w, http.StatusConflict, apitypes.ErrorBody{Error: "the file was changed since it was read", Code: apitypes.CodeChanged, Hash: changed.Hash})
	case errors.As(err, &cfgBad):
		writeErrorBody(w, http.StatusBadRequest, apitypes.ErrorBody{Error: "the document is refused", Code: apitypes.CodeInvalid, Issues: cfgBad.Issues})
	case errors.As(err, &secBad):
		// The problems name secrets and say what is wrong; they never carry a value.
		issues := make([]model.Issue, 0, len(secBad.Issues))
		for _, is := range secBad.Issues {
			issues = append(issues, model.Issue{Severity: model.SeverityError, Path: is.Name, Message: is.Message})
		}
		writeErrorBody(w, http.StatusBadRequest, apitypes.ErrorBody{Error: secBad.Error(), Code: apitypes.CodeInvalid, Issues: issues})
	case errors.As(err, &cfgBusy):
		writeError(w, apitypes.CodeBusy, cfgBusy.Error())
	case errors.As(err, &blocked), errors.As(err, &stopped), errors.As(err, &pgClash):
		writeError(w, apitypes.CodeConflict, err.Error())
	case errors.As(err, &dbReq), errors.As(err, &pgReq), errors.As(err, &exReq), errors.As(err, &dbQuery):
		writeError(w, apitypes.CodeInvalid, err.Error())
	case errors.As(err, &pgInst):
		writeError(w, apitypes.CodeUnavailable, pgInst.Error())

	case errors.Is(err, store.ErrNotFound), errors.Is(err, confmgr.ErrNotFound), errors.Is(err, secrets.ErrNotFound),
		errors.Is(err, deploy.ErrUnknownService), errors.Is(err, deploy.ErrNoPreview), errors.Is(err, deploy.ErrNotObserved),
		errors.Is(err, deploy.ErrNoContainer), errors.Is(err, databases.ErrUnknownDatabase), errors.Is(err, platformdb.ErrUnknownDatabase), errors.Is(err, explore.ErrUnknownTable),
		errors.Is(err, jobs.ErrUnknownJob), errors.Is(err, pastlogs.ErrNotFound), errors.Is(err, imagescan.ErrNotFound), docker.IsNotFound(err):
		writeError(w, apitypes.CodeNotFound, "not found")

	case errors.Is(err, store.ErrBadCursor), errors.Is(err, errBadCursor), errors.Is(err, secrets.ErrBadName), errors.Is(err, docker.ErrInvalidID),
		errors.Is(err, deploy.ErrInvalidTarget), errors.Is(err, deploy.ErrInvalidPR), errors.Is(err, deploy.ErrBadArchive),
		errors.Is(err, deploy.ErrChecksum), errors.Is(err, deploy.ErrNotTransferable):
		writeError(w, apitypes.CodeInvalid, err.Error())
	case errors.Is(err, deploy.ErrArchiveTooLarge), errors.As(err, &tooBig):
		writeErrorStatus(w, http.StatusRequestEntityTooLarge, apitypes.CodeInvalid, err.Error())

	case errors.Is(err, deploy.ErrBusy), errors.Is(err, deploy.ErrQueueFull), errors.Is(err, jobs.ErrBusy), errors.Is(err, build.ErrBuildQueueFull),
		errors.Is(err, databases.ErrRestoreBusy), errors.Is(err, databases.ErrTestBusy), errors.Is(err, databases.ErrBackupBusy), errors.Is(err, databases.ErrServerBackupBusy), errors.Is(err, databases.ErrDrillBusy), errors.Is(err, platformdb.ErrBusy):
		writeError(w, apitypes.CodeBusy, err.Error())

	case errors.Is(err, store.ErrAlreadyDecided), errors.Is(err, store.ErrAlreadyApproved), errors.Is(err, store.ErrOwnDeployment), errors.Is(err, store.ErrInvalidTransition), errors.Is(err, store.ErrIdempotencyConflict),
		errors.Is(err, deploy.ErrNoRollbackTarget), errors.Is(err, deploy.ErrNoVersion), errors.Is(err, deploy.ErrNoBuild), errors.Is(err, deploy.ErrBuildOnly), errors.Is(err, deploy.ErrBuiltElsewhere),
		errors.Is(err, deploy.ErrNotPending), errors.Is(err, deploy.ErrNotFinished), errors.Is(err, deploy.ErrNoKind),
		errors.Is(err, deploy.ErrNotManaged), errors.Is(err, deploy.ErrManaged), errors.Is(err, deploy.ErrNotControllable),
		errors.Is(err, databases.ErrEngineNotImplemented), errors.Is(err, platformdb.ErrNotProvisioned), errors.Is(err, databases.ErrExists),
		errors.Is(err, databases.ErrInUse), errors.Is(err, jobs.ErrNotBuilt):
		writeError(w, apitypes.CodeConflict, err.Error())

	case errors.Is(err, deploy.ErrShuttingDown), errors.Is(err, databases.ErrShuttingDown), errors.Is(err, platformdb.ErrShuttingDown):
		writeError(w, apitypes.CodeUnavailable, "the agent is shutting down")
	case errors.Is(err, databases.ErrDestination), errors.Is(err, databases.ErrServer), errors.Is(err, databases.ErrSecret),
		errors.Is(err, platformdb.ErrForeign), errors.Is(err, platformdb.ErrPasswordLost):
		s.log.Error("dependency failed", "path", r.URL.Path, "err", err)
		writeError(w, apitypes.CodeUnavailable, "a dependency of the agent failed: "+kindOf(err))
	case errors.As(err, &dockerEr), errors.Is(err, context.DeadlineExceeded):
		s.log.Error("engine request failed", "path", r.URL.Path, "err", err)
		writeError(w, apitypes.CodeUnavailable, "the container engine does not answer")
	case errors.Is(err, context.Canceled):
		writeError(w, apitypes.CodeUnavailable, "the request was cancelled")
	default:
		if diskFull(err) {
			writeErrorStatus(w, http.StatusInsufficientStorage, apitypes.CodeUnavailable, fullDiskMessage)
			return
		}
		s.log.Error("request failed", "method", r.Method, "path", r.URL.Path, "err", err)
		writeError(w, apitypes.CodeInternal, "internal error")
	}
}

// kindOf names the dependency of an error that must not be quoted.
func kindOf(err error) string {
	switch {
	case errors.Is(err, databases.ErrDestination):
		return "the backup destination could not be read"
	case errors.Is(err, databases.ErrServer):
		return "the database server could not be queried"
	case errors.Is(err, databases.ErrSecret):
		return "a secret could not be read"
	case errors.Is(err, platformdb.ErrForeign):
		return "a container named like the managed database server is not the agent's"
	}
	return "the password file of the managed database server is missing"
}

// unavailable answers a request whose part of the agent is not wired on this server.
func unavailable(w http.ResponseWriter, what string) {
	writeError(w, apitypes.CodeUnavailable, what+" is not available on this agent")
}
