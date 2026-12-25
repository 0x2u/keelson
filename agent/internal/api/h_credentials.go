package api

import (
	"crypto/x509"
	"errors"
	"net/http"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/credentials"
	"github.com/0x2u/keelson/agent/internal/install"
)

// The rotation of what a dashboard authenticates with (package credentials). Every write is signed, so the read token
// alone cannot start, confirm or drop one, and the replay table of signed requests covers them. Nothing here answers or
// records a secret.

func (s *Server) credentialRoutes(h map[string]http.HandlerFunc) {
	h["GET /v2/server/credentials"] = s.getCredentials
	h["POST /v2/server/credentials/rotation"] = s.postRotation
	h["POST /v2/server/credentials/rotation/{id}/confirm"] = s.confirmRotation
	h["DELETE /v2/server/credentials/rotation/{id}"] = s.deleteRotation
}

func (s *Server) credentialsView() apitypes.ServerCredentials {
	st := s.creds.Status()
	out := apitypes.ServerCredentials{
		ClientCertificate: s.creds.CanRotate() && s.d.RequireClientCert,
		RelayCredential:   s.creds.CanRotate() && s.creds.HasRelay(),
		RotationID:        st.RotationID,
	}
	if !st.RotatedAt.IsZero() {
		out.RotatedAt = &st.RotatedAt
	}
	if p := st.Pending; p != nil {
		out.Pending = &apitypes.PendingRotation{ID: p.ID, ExpiresAt: p.ExpiresAt}
		if p.Client != nil {
			out.Pending.ClientCertPEM = p.Client.CertPEM
		}
	}
	return out
}

func (s *Server) getCredentials(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, r, http.StatusOK, s.credentialsView())
}

func (s *Server) postRotation(w http.ResponseWriter, r *http.Request) {
	var req apitypes.RotationRequest
	if !decode(w, r, &req, true) {
		return
	}
	next := credentials.Rotation{ID: req.ID, Set: credentials.Set{Token: req.Token, DeploySecret: req.DeploySecret, RelayCredential: req.RelayCredential}}
	if req.ClientPublicKeyPEM != "" {
		if !s.d.RequireClientCert {
			writeError(w, apitypes.CodeInvalid, "this agent asks for no client certificate")
			return
		}
		// The same rotation sent again keeps the certificate it was given the first time.
		if p := s.creds.Status().Pending; p != nil && p.ID == req.ID {
			next.Client = p.Client
		} else {
			cert, ca, err := install.PinnedClient([]byte(req.ClientPublicKeyPEM), s.now())
			if err != nil {
				writeError(w, apitypes.CodeInvalid, "client_public_key_pem: "+err.Error())
				return
			}
			next.Client = &credentials.ClientCert{CertPEM: string(cert), CAPEM: string(ca)}
		}
	}
	noteAudit(r, "rotation "+req.ID)
	if _, err := s.creds.Prepare(next); err != nil {
		s.failRotation(w, r, err)
		return
	}
	writeJSON(w, r, http.StatusOK, s.credentialsView())
}

func (s *Server) confirmRotation(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	noteAudit(r, "rotation "+id)
	proof := credentials.Proof{}
	proof.NewSecret, _ = r.Context().Value(pendingSignatureKey{}).(bool)
	var leaf *x509.Certificate
	if verifiedClient(r) {
		leaf = r.TLS.VerifiedChains[0][0]
	}
	proof.Client = leaf
	changed, err := s.creds.Confirm(id, proof)
	if err != nil {
		s.failRotation(w, r, err)
		return
	}
	if changed {
		s.log.Warn("the credentials of this server were rotated", "rotation", id)
		if s.d.OnRotated != nil {
			s.d.OnRotated()
		}
		s.revokeReads()
	}
	writeJSON(w, r, http.StatusOK, s.credentialsView())
}

func (s *Server) deleteRotation(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	noteAudit(r, "rotation "+id)
	if err := s.creds.Abort(id); err != nil {
		s.failRotation(w, r, err)
		return
	}
	writeJSON(w, r, http.StatusOK, s.credentialsView())
}

func (s *Server) failRotation(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, credentials.ErrInvalid):
		writeError(w, apitypes.CodeInvalid, err.Error())
	case errors.Is(err, credentials.ErrNoRotation):
		writeError(w, apitypes.CodeNotFound, err.Error())
	case errors.Is(err, credentials.ErrNotProven):
		writeError(w, apitypes.CodeConflict, err.Error())
	case errors.Is(err, credentials.ErrStatic):
		writeError(w, apitypes.CodeUnavailable, err.Error())
	default:
		s.fail(w, r, err)
	}
}
