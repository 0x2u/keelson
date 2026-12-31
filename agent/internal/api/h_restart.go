package api

import (
	"errors"
	"net/http"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/restart"
)

func (s *Server) restartRoutes(h map[string]http.HandlerFunc) {
	h["GET /v2/server/restart"] = s.getRestart
	h["PUT /v2/server/restart"] = s.putRestart
	h["DELETE /v2/server/restart"] = s.deleteRestart
}

func (s *Server) getRestart(w http.ResponseWriter, r *http.Request) {
	if s.d.Restarts == nil {
		writeJSON(w, r, http.StatusOK, apitypes.ServerRestart{State: apitypes.ServerRestartIdle})
		return
	}
	writeJSON(w, r, http.StatusOK, s.d.Restarts.View())
}

func (s *Server) putRestart(w http.ResponseWriter, r *http.Request) {
	var req apitypes.ServerRestartRequest
	if !decode(w, r, &req, false) {
		return
	}
	if s.d.Restarts == nil {
		unavailable(w, "restarting the server")
		return
	}
	s.answerRestart(w, r, func() (apitypes.ServerRestart, error) { return s.d.Restarts.Plan(req, actorOf(r)) })
}

func (s *Server) deleteRestart(w http.ResponseWriter, r *http.Request) {
	if s.d.Restarts == nil {
		unavailable(w, "restarting the server")
		return
	}
	s.answerRestart(w, r, s.d.Restarts.Cancel)
}

func (s *Server) answerRestart(w http.ResponseWriter, r *http.Request, do func() (apitypes.ServerRestart, error)) {
	v, err := do()
	var refused *restart.Refused
	var invalid *restart.Invalid
	switch {
	case errors.As(err, &refused):
		writeError(w, apitypes.CodeConflict, err.Error())
	case errors.As(err, &invalid):
		writeError(w, apitypes.CodeInvalid, err.Error())
	case err != nil:
		s.fail(w, r, err)
	default:
		if v.At != nil {
			noteAudit(r, v.At.Format("2006-01-02 15:04 UTC"))
		}
		writeJSON(w, r, http.StatusOK, v)
	}
}
