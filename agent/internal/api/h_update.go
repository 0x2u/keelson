package api

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"syscall"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/selfupdate"
)

func (s *Server) updateRoutes(h map[string]http.HandlerFunc) {
	h["GET /v2/server/update"] = s.getUpdate
	h["PUT /v2/server/update"] = s.putUpdate
}

// updateDir is where the agent and the host's updater leave each other the binary, the request and the status.
func (s *Server) updateDir() string { return filepath.Join(s.d.DataDir, selfupdate.Dir) }

// updaterReady says the host's updater is installed (its path unit is there) and the agent can leave it a request.
func (s *Server) updaterReady() bool {
	if s.d.UpdateUnit == "" || s.d.DataDir == "" {
		return false
	}
	if _, err := os.Stat(s.d.UpdateUnit); err != nil {
		return false
	}
	return syscall.Access(s.updateDir(), 0x2) == nil // W_OK
}

func (s *Server) updateView() apitypes.AgentUpdate {
	st := selfupdate.ReadStatus(s.updateDir(), s.now())
	return apitypes.AgentUpdate{Available: s.updaterReady(), State: st.State, Phase: st.Phase, From: st.From, To: st.To,
		Message: st.Message, StartedAt: st.StartedAt, FinishedAt: st.FinishedAt}
}

func (s *Server) getUpdate(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, r, http.StatusOK, s.updateView())
}

// putUpdate receives the agent binary of a newer release as the raw body, checks it and leaves it, with a request, to the
// host's updater. The body is streamed, like an artifact: the signature covers the query, which announces its SHA-256.
func (s *Server) putUpdate(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	p := apitypes.AgentUpdateParams{Version: q.Get("version"), SHA256: q.Get("sha256")}
	if err := selfupdate.CheckForward(p.Version, s.d.Version); err != nil {
		refuseUpdate(w, r, apitypes.CodeInvalid, err.Error())
		return
	}
	if !selfupdate.ValidSHA256(p.SHA256) {
		refuseUpdate(w, r, apitypes.CodeInvalid, "sha256 is the lower-case hex digest of the binary")
		return
	}
	if !s.updaterReady() {
		refuseUpdate(w, r, apitypes.CodeConflict, "this server's agent cannot update itself: the host's updater is not installed. Run `sudo keelson-agent install --upgrade` once on the server (or update it from the dashboard over SSH); later updates then need no command")
		return
	}
	if !s.updating.TryLock() {
		refuseUpdate(w, r, apitypes.CodeConflict, "an update is already running")
		return
	}
	defer s.updating.Unlock()
	dir := s.updateDir()
	if cur := s.updateView(); cur.State == apitypes.AgentUpdateRunning {
		refuseUpdate(w, r, apitypes.CodeConflict, "an update is already running")
		return
	}

	part := filepath.Join(dir, selfupdate.StagedName+".part")
	staged := filepath.Join(dir, selfupdate.StagedName)
	if err := s.stage(w, r, part, p.SHA256); err != nil {
		_ = os.Remove(part)
		var bad badBinary
		switch {
		case errors.As(err, &bad):
			writeError(w, apitypes.CodeInvalid, err.Error())
		default:
			s.fail(w, r, err)
		}
		return
	}
	if err := os.Rename(part, staged); err != nil {
		_ = os.Remove(part)
		s.fail(w, r, err)
		return
	}
	now := s.now().UTC()
	// The request is the last thing written: it is what starts the updater.
	if err := selfupdate.WriteJSON(dir, selfupdate.RequestName, 0o644, selfupdate.Request{Version: p.Version, SHA256: p.SHA256, RequestedAt: now}); err != nil {
		_ = os.Remove(staged)
		s.fail(w, r, err)
		return
	}
	noteAudit(r, p.Version)
	writeJSON(w, r, http.StatusOK, apitypes.AgentUpdate{Available: true, State: apitypes.AgentUpdateRunning, Phase: selfupdate.PhaseVerifying,
		From: s.d.Version, To: p.Version, StartedAt: &now})
}

// refuseUpdate answers a request that is refused before its body was read. The body is read and dropped first (it is capped
// like the one that is kept): a client that is still sending it would otherwise get its connection reset and never see why
// it was refused.
func refuseUpdate(w http.ResponseWriter, r *http.Request, code apitypes.ErrorCode, message string) {
	_, _ = io.Copy(io.Discard, http.MaxBytesReader(w, r.Body, selfupdate.MaxBinaryBytes))
	writeError(w, code, message)
}

// badBinary is a body that is not the binary it was announced to be.
type badBinary string

func (e badBinary) Error() string { return string(e) }

// stage writes the body to path and checks it: its digest against the announced one, and that it is a Linux executable
// for this machine's architecture.
func (s *Server) stage(w http.ResponseWriter, r *http.Request, path, want string) error {
	f, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE|os.O_EXCL|syscall.O_NOFOLLOW, 0o600)
	if errors.Is(err, os.ErrExist) {
		// A part left by a request that was cut short.
		_ = os.Remove(path)
		f, err = os.OpenFile(path, os.O_RDWR|os.O_CREATE|os.O_EXCL|syscall.O_NOFOLLOW, 0o600)
	}
	if err != nil {
		return err
	}
	defer f.Close()
	sum := sha256.New()
	if _, err := io.Copy(io.MultiWriter(f, sum), http.MaxBytesReader(w, r.Body, selfupdate.MaxBinaryBytes)); err != nil {
		return err
	}
	if hex.EncodeToString(sum.Sum(nil)) != want {
		return badBinary("the body does not match the sha256 announced")
	}
	if err := selfupdate.CheckELF(f, runtime.GOARCH); err != nil {
		return badBinary(err.Error())
	}
	return f.Sync()
}
