package api

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/store"
)

// deploymentPoll is how often the log of a running deployment is looked at for new lines.
const deploymentPoll = 500 * time.Millisecond

func (s *Server) deploymentRoutes(h map[string]http.HandlerFunc) {
	h["GET /v2/deployments"] = s.listDeployments
	h["GET /v2/deployments/{id}"] = s.getDeployment
	h["GET /v2/deployments/{id}/events"] = s.deploymentEvents
	h["POST /v2/services/{ref}/deployments"] = s.createDeployment
	h["POST /v2/deployments/{id}/cancel"] = s.cancelDeployment
	h["POST /v2/deployments/{id}/approve"] = s.approveDeployment
	h["POST /v2/deployments/{id}/reject"] = s.rejectDeployment
	h["POST /v2/deployments/{id}/retry"] = s.retryDeployment
	h["POST /v2/services/{ref}/rollback"] = s.rollbackService
	h["POST /v2/services/{ref}/promote"] = s.promoteService
}

func validStatus(v string) bool {
	switch apitypes.DeploymentStatus(v) {
	case apitypes.DeploymentPending, apitypes.DeploymentRunning, apitypes.DeploymentSucceeded, apitypes.DeploymentFailed,
		apitypes.DeploymentRolledBack, apitypes.DeploymentRollbackFailed, apitypes.DeploymentCancelled, apitypes.DeploymentBlocked:
		return true
	}
	return false
}

func (s *Server) listDeployments(w http.ResponseWriter, r *http.Request) {
	cursor, limit, ok := pageArgs(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	f := store.DeploymentFilter{Project: q.Get("project"), Service: q.Get("service"), Env: q.Get("env"), Status: q.Get("status"),
		Kind: q.Get("kind"), Trigger: q.Get("trigger"), ChangeID: q.Get("change_id"), WaitingFor: q.Get("waiting_for")}
	if f.Status != "" && !validStatus(f.Status) {
		writeError(w, apitypes.CodeInvalid, "unknown status")
		return
	}
	if f.Kind != "" && !validKind(f.Kind) {
		writeError(w, apitypes.CodeInvalid, "unknown kind of service")
		return
	}
	if f.WaitingFor != "" && f.WaitingFor != store.WaitApproval && f.WaitingFor != store.WaitSlot {
		writeError(w, apitypes.CodeInvalid, "waiting_for must be approval or slot")
		return
	}
	if v := q.Get("since"); v != "" {
		t, err := time.Parse(time.RFC3339, v)
		if err != nil {
			writeError(w, apitypes.CodeInvalid, "since must be an RFC 3339 time")
			return
		}
		f.Since = t
	}
	c, cancel := reqCtx(r)
	defer cancel()
	page, err := s.d.Store.ListDeployments(c, f, cursor, limit)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, r, http.StatusOK, convPage(page, apitypes.SummaryOf))
}

// deployment reads one deployment with its approval.
func (s *Server) deployment(c context.Context, id string) (apitypes.Deployment, error) {
	d, err := s.d.Store.GetDeployment(c, id)
	if err != nil {
		return apitypes.Deployment{}, err
	}
	var approval *store.Approval
	switch a, err := s.d.Store.GetApproval(c, id); {
	case err == nil:
		approval = &a
	case !errors.Is(err, store.ErrNotFound):
		return apitypes.Deployment{}, err
	}
	return deploymentOf(d, approval), nil
}

func (s *Server) getDeployment(w http.ResponseWriter, r *http.Request) {
	c, cancel := reqCtx(r)
	defer cancel()
	d, err := s.deployment(c, r.PathValue("id"))
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, r, http.StatusOK, d)
}

// deploymentEvents replays the log of a deployment and follows it until it is over.
func (s *Server) deploymentEvents(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var after int64
	if v := r.URL.Query().Get("after"); v != "" {
		n, err := strconv.ParseInt(v, 10, 64)
		if err != nil || n < 0 {
			writeError(w, apitypes.CodeInvalid, "after is the sequence number of the last line received")
			return
		}
		after = n
	}
	if v := r.Header.Get(apitypes.HeaderLastEventID); v != "" && after == 0 {
		if n, err := strconv.ParseInt(v, 10, 64); err == nil && n > 0 {
			after = n
		}
	}
	c, cancel := reqCtx(r)
	_, err := s.d.Store.GetDeployment(c, id)
	cancel()
	if err != nil {
		s.fail(w, r, err)
		return
	}
	release, ok := s.acquire(w)
	if !ok {
		return
	}
	defer release()

	sse := newSSE(w)
	defer sse.keepAlive(r.Context(), apitypes.SSEKeepAlive)()
	tick := time.NewTicker(deploymentPoll)
	defer tick.Stop()
	for {
		// The status is read before the lines: a deployment that was over at that moment has written its last line already,
		// so an empty read after it is the end of the log.
		dep, err := s.d.Store.GetDeployment(r.Context(), id)
		if err == nil {
			var lines []store.Event
			if lines, err = s.d.Store.Events(r.Context(), id, after); err == nil {
				for _, e := range lines {
					after = e.Seq
					if sse.sendID(e.Seq, "event", eventOf(e)) != nil {
						return
					}
				}
				if store.Final(dep.Status) && len(lines) == 0 {
					_ = sse.send("end", struct{}{})
					return
				}
			}
		}
		if err != nil {
			if r.Context().Err() == nil {
				s.log.Error("read deployment log", "deployment", id, "err", err)
				_ = sse.send("error", map[string]string{"error": "stream interrupted"})
			}
			return
		}
		select {
		case <-r.Context().Done():
			return
		case <-tick.C:
		}
	}
}

// accepted answers a deployment the engine accepted: it runs in the background, and what is returned is its record now.
func (s *Server) accepted(w http.ResponseWriter, r *http.Request, id string) {
	c, cancel := reqCtx(r)
	defer cancel()
	d, err := s.deployment(c, id)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	noteAudit(r, d.Ref.String()+" "+id)
	writeJSON(w, r, http.StatusAccepted, d)
}

func (s *Server) createDeployment(w http.ResponseWriter, r *http.Request) {
	ref, ok := refOf(w, r)
	if !ok {
		return
	}
	var q apitypes.DeployRequest
	if !decode(w, r, &q, false) {
		return
	}
	req := requestOf(q, actorOf(r))
	if req.ChangeID == "" {
		req.ChangeID = store.NewID()
	}
	c, cancel := reqCtx(r)
	defer cancel()
	id, _, err := s.d.Engine.Deploy(c, ref, req)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	s.accepted(w, r, id)
}

// decide runs an operation on a deployment by id and answers the deployment as it is after.
func (s *Server) decide(w http.ResponseWriter, r *http.Request, body bool, op func(c context.Context, id, who string) error) {
	id := r.PathValue("id")
	if body {
		var q apitypes.ApprovalRequest
		if !decode(w, r, &q, false) {
			return
		}
		if q.Comment != "" {
			noteAudit(r, id+": "+q.Comment)
		}
	}
	c, cancel := reqCtx(r)
	defer cancel()
	if err := op(c, id, actorOf(r)); err != nil {
		s.fail(w, r, err)
		return
	}
	d, err := s.deployment(c, id)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, r, http.StatusOK, d)
}

func (s *Server) cancelDeployment(w http.ResponseWriter, r *http.Request) {
	s.decide(w, r, false, s.d.Engine.Cancel)
}

func (s *Server) approveDeployment(w http.ResponseWriter, r *http.Request) {
	s.decide(w, r, true, s.d.Engine.Approve)
}

func (s *Server) rejectDeployment(w http.ResponseWriter, r *http.Request) {
	s.decide(w, r, true, s.d.Engine.Reject)
}

func (s *Server) retryDeployment(w http.ResponseWriter, r *http.Request) {
	c, cancel := reqCtx(r)
	defer cancel()
	id, _, err := s.d.Engine.Retry(c, r.PathValue("id"), actorOf(r))
	if err != nil {
		s.fail(w, r, err)
		return
	}
	s.accepted(w, r, id)
}

func (s *Server) rollbackService(w http.ResponseWriter, r *http.Request) {
	ref, ok := refOf(w, r)
	if !ok {
		return
	}
	c, cancel := reqCtx(r)
	defer cancel()
	id, _, err := s.d.Engine.Rollback(c, ref, actorOf(r))
	if err != nil {
		s.fail(w, r, err)
		return
	}
	s.accepted(w, r, id)
}

func (s *Server) promoteService(w http.ResponseWriter, r *http.Request) {
	ref, ok := refOf(w, r)
	if !ok {
		return
	}
	var q apitypes.PromoteRequest
	if !decode(w, r, &q, true) {
		return
	}
	if q.To == "" {
		writeError(w, apitypes.CodeInvalid, "to names the environment to promote into")
		return
	}
	c, cancel := reqCtx(r)
	defer cancel()
	id, _, err := s.d.Engine.Promote(c, ref, q.To, actorOf(r))
	if err != nil {
		s.fail(w, r, err)
		return
	}
	s.accepted(w, r, id)
}
