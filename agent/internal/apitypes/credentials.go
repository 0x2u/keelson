package apitypes

import "time"

// ServerCredentials is GET /v2/server/credentials, and the answer of every step of a rotation: what a dashboard needs to
// know to rotate, or to finish one. It never carries a secret.
type ServerCredentials struct {
	// ClientCertificate is true when a rotation can replace the client certificate: the agent is reached directly, over
	// mutual TLS.
	ClientCertificate bool `json:"client_certificate"`
	// RelayCredential is true when the agent connects out to a dashboard: a rotation can replace its relay credential.
	RelayCredential bool `json:"relay_credential"`
	// RotationID and RotatedAt are of the last confirmed rotation.
	RotationID string     `json:"rotation_id,omitempty"`
	RotatedAt  *time.Time `json:"rotated_at,omitempty"`
	// Pending is the rotation that waits for its confirmation.
	Pending *PendingRotation `json:"pending,omitempty"`
}

// PendingRotation is new credentials that work next to the current ones until they are confirmed or they expire.
type PendingRotation struct {
	ID        string    `json:"id"`
	ExpiresAt time.Time `json:"expires_at"`
	// ClientCertPEM is the certificate the agent made of the key the rotation sent. It is not secret: the key never left
	// the dashboard.
	ClientCertPEM string `json:"client_cert_pem,omitempty"`
}

// RotationRequest is the body of POST /v2/server/credentials/rotation: the new credentials, which the dashboard made and
// already keeps. Sending the same one again is answered the same way.
type RotationRequest struct {
	// ID names the rotation: 16 to 64 hex digits, never used before.
	ID string `json:"id"`
	// Token and DeploySecret are 32 to 256 characters of base64url, different from each other and from the current ones.
	Token        string `json:"token"`
	DeploySecret string `json:"deploy_secret"`
	// RelayCredential replaces the relay credential of an agent that connects out.
	RelayCredential string `json:"relay_credential,omitempty"`
	// ClientPublicKeyPEM asks for a new client certificate of this key (ECDSA P-256), for an agent reached over mutual TLS.
	ClientPublicKeyPEM string `json:"client_public_key_pem,omitempty"`
}

// CertificateExpiry is when the certificates the agent serves with end.
type CertificateExpiry struct {
	ServerNotAfter *time.Time `json:"server_not_after,omitempty"`
	// CANotAfter is the end of the server's authority: nothing renews it, a new installation does.
	CANotAfter *time.Time `json:"ca_not_after,omitempty"`
}
