package apitypes

import (
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

// Secrets are write-only: a value travels in the request that sets it and never comes back. The agent lists names, scopes
// and dates, and says which services need a redeployment when something changes.
//
// A scope is written as: "server", "project:shop", "env:shop/@staging", "service:shop/web@staging",
// "preview:shop/@previews" (every environment generated from the template "previews") or "build:shop/web@production" (the
// variables of a build: they are not secrets, since a build argument ends up in the image's history).

// SecretsQuery is the query of the secrets endpoints.
type SecretsQuery struct {
	PageQuery
	// Scope is the scope to list or delete, written as above. DELETE needs it; a list without it covers every scope.
	Scope string `json:"scope,omitempty"`
}

// SecretInfo describes a stored secret: never its value.
type SecretInfo struct {
	Name      string    `json:"name"`
	Scope     string    `json:"scope"`
	UpdatedAt time.Time `json:"updated_at"`
}

// SecretsChange is the body of PUT /v2/secrets: what to set and unset in one scope, all or nothing. Only the names the
// project declares (`secrets:`) accept a value, except in a build scope. This is the one place values appear.
type SecretsChange struct {
	Scope string `json:"scope"`
	// Set creates or replaces values. A value written again unchanged is not a change.
	Set map[string]string `json:"set,omitempty"`
	// Unset removes values; a name that is not stored is ignored.
	Unset []string `json:"unset,omitempty"`
}

// SecretsResult is what a change did: names only.
type SecretsResult struct {
	Changed []string `json:"changed"`
	Removed []string `json:"removed"`
	// Stale are the instances that use a name that changed and need a redeployment to see it.
	Stale []model.Ref `json:"stale"`
}

// ConnectionView is a connection of this server: the non-secret half from server.yaml, which of its secret fields have a
// value, and who uses it. It holds no secret.
type ConnectionView struct {
	// Name is "<type>/<name>", such as telegram/ops.
	Name string `json:"name"`
	Type string `json:"type"`
	// Defined is true when server.yaml declares the connection; a connection with secrets and no definition cannot be used.
	Defined bool `json:"defined"`
	// Fields is the non-secret half, by field name.
	Fields map[string]string `json:"fields"`
	// SecretsSet lists the secret fields that have a value, sorted. For a connection of a free type (variables), its keys.
	SecretsSet []string `json:"secrets_set"`
	// Missing lists the required secret fields that have no value yet.
	Missing   []string   `json:"missing"`
	UpdatedAt *time.Time `json:"updated_at,omitempty"`
	// Fingerprint identifies the secret half without revealing it (a keyed hash): two servers holding the same secrets show
	// the same fingerprint, and the dashboard compares them to push the library.
	Fingerprint string `json:"fingerprint,omitempty"`
	// UsedBy are the users: a service through `uses`, a publication or a backup destination; the project (empty Service)
	// through its notification channels; the server (empty Project) through its channels and registries.
	UsedBy []model.Ref `json:"used_by"`
}

// ConnectionPut is the body of PUT /v2/connections/{type}/{name}: the secret fields of the connection, write-only. The first
// write gives every required secret field, a later one may rotate a single field. Fields the type does not declare secret
// belong to server.yaml and are refused here.
type ConnectionPut struct {
	Secrets map[string]string `json:"secrets"`
}

// ConnectionFingerprint is GET /v2/connections/{type}/{name}/fingerprint.
type ConnectionFingerprint struct {
	Name        string    `json:"name"`
	Fingerprint string    `json:"fingerprint"`
	UpdatedAt   time.Time `json:"updated_at"`
}

// ProbeFailure is how a test of a channel or a connection failed: a class, never the text of the error, which could quote a
// URL or a token.
type ProbeFailure string

// The classes of failure of a test.
const (
	ProbeTimeout  ProbeFailure = "timeout"
	ProbeRefused  ProbeFailure = "refused"
	ProbeRejected ProbeFailure = "rejected"
	// ProbeMissing is an address that answers and has no such thing: the bucket of an s3 connection.
	ProbeMissing     ProbeFailure = "missing"
	ProbeUnsupported ProbeFailure = "unsupported"
	ProbeOther       ProbeFailure = "other"
)

// ConnectionTestResult is the answer of POST /v2/connections/{type}/{name}/test.
type ConnectionTestResult struct {
	OK bool `json:"ok"`
	// Reason is set when OK is false; ProbeUnsupported for a type that has no probe.
	Reason ProbeFailure `json:"reason,omitempty"`
}
