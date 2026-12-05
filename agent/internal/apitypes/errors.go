package apitypes

import (
	"net/http"

	"github.com/0x2u/keelson/agent/internal/model"
)

// ErrorCode is the stable name of a kind of failure. A client keys on it, never on the message.
type ErrorCode string

// The codes of an ErrorBody.
const (
	// CodeInvalid: the request is malformed or the document it carries is refused. Issues says where and why.
	CodeInvalid ErrorCode = "invalid"
	// CodeChanged: the base_hash of a write is not the hash of the document any more; somebody else changed it. Hash is
	// the current one.
	CodeChanged ErrorCode = "changed"
	// CodeBusy: the agent cannot take the request now and the same request will work later: another deployment, build,
	// restore or backup is running on that service, the build queue is full, a configuration is being applied.
	CodeBusy ErrorCode = "busy"
	// CodeNotFound: the project, service, deployment or other object does not exist on this server.
	CodeNotFound ErrorCode = "not_found"
	// CodeUnauthorized: the request carries no valid credential: no token, a bad signature, a replayed or expired one.
	CodeUnauthorized ErrorCode = "unauthorized"
	// CodeForbidden: the credential is valid and may not do this (a read token on a write, the server's privileges).
	CodeForbidden ErrorCode = "forbidden"
	// CodeConflict: the request contradicts the state: a deployment of a stopped service, a confirmation that does not
	// match, a connection still in use, a change that needs `force` (Issues lists the warnings that ask for it).
	CodeConflict ErrorCode = "conflict"
	// CodeUnavailable: a dependency does not answer (Docker, the proxy, a backup destination) or the agent is stopping.
	CodeUnavailable ErrorCode = "unavailable"
	// CodeInternal: the agent failed; the cause is in its log and not in the answer.
	CodeInternal ErrorCode = "internal"
)

// ErrorReason is the finer kind of a failure that a code alone does not tell apart: an ErrorBody carries one when the request
// can fail in several ways a client explains differently. A client keys on it, like on the code, never on the message.
type ErrorReason string

// The reasons of POST /v2/server/proxy/enable.
const (
	// ReasonProxyPortsBusy: port 80 or 443 is held by something else, so no Caddy can serve here.
	ReasonProxyPortsBusy ErrorReason = "proxy_ports_busy"
	// ReasonProxyImagePull: the image of Caddy could not be pulled.
	ReasonProxyImagePull ErrorReason = "proxy_image_pull"
	// ReasonProxyEngine: the container engine refused or does not answer.
	ReasonProxyEngine ErrorReason = "proxy_engine"
	// ReasonProxyForeignContainer: a container that is not the agent's has the name of the agent's Caddy.
	ReasonProxyForeignContainer ErrorReason = "proxy_container_foreign"
	// ReasonProxyCaddyFailed: the Caddy container started and does not answer, or stopped.
	ReasonProxyCaddyFailed ErrorReason = "proxy_caddy_failed"
	// ReasonProxyCustomAdmin: the server file points the proxy at an admin address the agent does not start a Caddy for.
	ReasonProxyCustomAdmin ErrorReason = "proxy_admin_custom"
	// ReasonProxyNotInSync: the Caddy runs and the file is written, but the proxy does not serve what the agent generates.
	ReasonProxyNotInSync ErrorReason = "proxy_not_in_sync"
)

// Status is the HTTP status that carries the code.
func (c ErrorCode) Status() int {
	switch c {
	case CodeInvalid:
		return http.StatusBadRequest
	case CodeUnauthorized:
		return http.StatusUnauthorized
	case CodeForbidden:
		return http.StatusForbidden
	case CodeNotFound:
		return http.StatusNotFound
	case CodeChanged, CodeBusy, CodeConflict:
		return http.StatusConflict
	case CodeUnavailable:
		return http.StatusServiceUnavailable
	}
	return http.StatusInternalServerError // CodeInternal
}

// ErrorBody is the body of every failure. Error is a sentence for a person and never carries a secret, a path to a secret
// file or the output of a remote system.
type ErrorBody struct {
	Error string    `json:"error"`
	Code  ErrorCode `json:"code"`
	// Reason is the finer kind of the failure, for the requests that document some.
	Reason ErrorReason `json:"reason,omitempty"`
	// Issues are the problems found in a document the request carried, as the editor shows them.
	Issues []model.Issue `json:"issues,omitempty"`
	// Hash is the current hash of the document, with CodeChanged.
	Hash string `json:"hash,omitempty"`
}
