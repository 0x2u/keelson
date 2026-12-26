package api

import (
	"net/http"

	"github.com/0x2u/keelson/agent/internal/apitypes"
)

func (s *Server) recoveryDrill(w http.ResponseWriter, r *http.Request) {
	if s.d.Databases == nil {
		unavailable(w, "the backup service")
		return
	}
	writeJSON(w, r, http.StatusOK, s.d.Databases.RecoveryDrill())
}

// startRecoveryDrill answers when the drill began. The identity lives in the agent's memory until it ends: it is neither
// logged, audited nor echoed.
func (s *Server) startRecoveryDrill(w http.ResponseWriter, r *http.Request) {
	if s.d.Databases == nil {
		unavailable(w, "the backup service")
		return
	}
	var q apitypes.RecoveryDrillRequest
	if !decode(w, r, &q, true) {
		return
	}
	out, err := s.d.Databases.StartRecoveryDrill(q.Identity)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, r, http.StatusAccepted, out)
}
