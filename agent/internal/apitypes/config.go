package apitypes

import (
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

// ConfigDocument is the file of a project (GET /v2/projects/{project}/config) or of the server (GET /v2/server/config).
type ConfigDocument struct {
	// Project names the project; absent for the server's file.
	Project string `json:"project,omitempty"`
	// Content is the file as written, comments included. A file never holds a secret value; whatever looks like one is
	// redacted.
	Content string `json:"content"`
	// Hash is the hash of the file on disk: send it back as base_hash to change it.
	Hash string `json:"hash"`
	// AppliedHash is the hash of the file in force; it differs from Hash while the file on disk is refused.
	AppliedHash string    `json:"applied_hash"`
	ModifiedAt  time.Time `json:"modified_at"`
	// Error is why the file on disk is not in force, with the file and the line; empty when it is. The agent keeps running
	// the last good one.
	Error string `json:"error,omitempty"`
	// Issues are the warnings of the file.
	Issues []model.Issue `json:"issues"`
}

// ConfigPutRequest is the body of PUT on a configuration: replace the whole file. A project file that does not exist yet
// is created when BaseHash is absent.
type ConfigPutRequest struct {
	// Content is the new file.
	Content string `json:"content"`
	// BaseHash is the Hash of the document the change was made on; a mismatch is refused with CodeChanged.
	BaseHash string `json:"base_hash,omitempty"`
	// Comment is kept with the version in the history.
	Comment string `json:"comment,omitempty"`
	// Force acknowledges the warnings that need it (removing a service, changing the proxy): without it they are refused
	// with CodeConflict and listed in Issues.
	Force bool `json:"force,omitempty"`
}

// ConfigPatchRequest is the body of PATCH on a configuration: a list of edits applied to the document with its comments
// kept, all or nothing. The result is validated like a whole file.
type ConfigPatchRequest struct {
	Ops      []model.Op `json:"ops"`
	BaseHash string     `json:"base_hash"`
	Comment  string     `json:"comment,omitempty"`
	Force    bool       `json:"force,omitempty"`
}

// ConfigRestoreRequest is the body of restoring a version: the same guards as a write.
type ConfigRestoreRequest struct {
	BaseHash string `json:"base_hash"`
	Comment  string `json:"comment,omitempty"`
	Force    bool   `json:"force,omitempty"`
}

// ConfigOutcome is the answer of a write that was accepted: PUT, PATCH or a restore. A refused one is an ErrorBody.
type ConfigOutcome struct {
	// Hash is the hash of the new document, Content the document as stored (a patch returns it so that the editor
	// refreshes).
	Hash    string `json:"hash"`
	Content string `json:"content"`
	// Version is the id of the version recorded in the history; 0 when nothing changed.
	Version int64 `json:"version"`
	// Unchanged is true when the request left the document as it was.
	Unchanged bool `json:"unchanged"`
	// Issues are the warnings of the new document.
	Issues []model.Issue `json:"issues"`
}

// ValidateRequest is the body of the validate endpoints: check a document without saving it, with the same validation as
// the CLI and the loader. Exactly one of Content and Ops is given.
type ValidateRequest struct {
	// Content is a whole file.
	Content string `json:"content,omitempty"`
	// Ops are edits to apply to the current file.
	Ops []model.Op `json:"ops,omitempty"`
}

// ValidateResult says whether the document would be accepted.
type ValidateResult struct {
	OK bool `json:"ok"`
	// Issues are the errors and the warnings, with their path, line and code.
	Issues []model.Issue `json:"issues"`
	// Hash is the hash the document would have.
	Hash string `json:"hash"`
}

// ConfigSource is where a configuration version came from.
type ConfigSource string

// The sources of a version.
const (
	// ConfigStartup is the file as the agent found it at start.
	ConfigStartup ConfigSource = "startup"
	// ConfigAPI is a version saved through the API.
	ConfigAPI ConfigSource = "api"
	// ConfigFile is a version edited on the server by hand and picked up.
	ConfigFile ConfigSource = "file"
	// ConfigRestore is an older version put back.
	ConfigRestore ConfigSource = "restore"
)

// ConfigVersion is one state of a configuration file in its history.
type ConfigVersion struct {
	ID int64 `json:"id"`
	// Scope names the file: absent for the server's, the project's name for a project's.
	Scope   string       `json:"scope,omitempty"`
	At      time.Time    `json:"at"`
	Hash    string       `json:"hash"`
	Source  ConfigSource `json:"source"`
	Actor   string       `json:"actor,omitempty"`
	Comment string       `json:"comment,omitempty"`
	// Content is the file of that version, redacted; only the endpoint of one version fills it, not the list.
	Content string `json:"content,omitempty"`
}
