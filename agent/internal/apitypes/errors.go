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
	// Issues are the problems found in a document the request carried, as the editor shows them.
	Issues []model.Issue `json:"issues,omitempty"`
	// Hash is the current hash of the document, with CodeChanged.
	Hash string `json:"hash,omitempty"`
}
