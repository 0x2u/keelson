package apitypes

import "time"

// ServerRestartState is where a restart of the machine stands.
type ServerRestartState string

// The states of a restart of the machine.
const (
	// ServerRestartIdle: none was ever asked on this server.
	ServerRestartIdle ServerRestartState = "idle"
	// ServerRestartScheduled: it waits for its time.
	ServerRestartScheduled ServerRestartState = "scheduled"
	// ServerRestartPreparing: its time came. The agent waits for the work under way, then backs the databases up. It can
	// still be cancelled.
	ServerRestartPreparing ServerRestartState = "preparing"
	// ServerRestartRestarting: the host was asked to restart; the agent does not answer for a while.
	ServerRestartRestarting ServerRestartState = "restarting"
	// ServerRestartChecking: the machine is back; the agent waits for the services that ran before.
	ServerRestartChecking ServerRestartState = "checking"
	// ServerRestartDone: the machine restarted and every service that ran before runs again.
	ServerRestartDone ServerRestartState = "done"
	// ServerRestartFailed: the machine was not restarted, or something did not come back. Message says which.
	ServerRestartFailed ServerRestartState = "failed"
	// ServerRestartCancelled: somebody called it off before the machine restarted.
	ServerRestartCancelled ServerRestartState = "cancelled"
)

// ServerRestartRequest is the body of PUT /v2/server/restart.
type ServerRestartRequest struct {
	// At is when to restart, 31 days ahead at most. Absent: now.
	At *time.Time `json:"at,omitempty"`
	// SkipBackups restarts without backing the databases up first.
	SkipBackups bool `json:"skip_backups,omitempty"`
}

// ServerRestart is /v2/server/restart: the restart that is planned or under way, else how the last one went. It survives
// the restart of the agent and of the machine.
type ServerRestart struct {
	// Available is true when the host's side is installed: units installed by `keelson-agent install` from the release that
	// introduced this endpoint on. When false a PUT is refused (conflict).
	Available bool               `json:"available"`
	State     ServerRestartState `json:"state"`
	// At is when it is, or was, planned.
	At *time.Time `json:"at,omitempty"`
	// SkipBackups says the databases are not backed up first.
	SkipBackups bool `json:"skip_backups,omitempty"`
	// RequestedBy is who asked, as the request named them.
	RequestedBy string `json:"requested_by,omitempty"`
	// Message says what is going on, or how it ended, in a sentence.
	Message string `json:"message,omitempty"`
	// StartedAt is when the preparation began; RestartedAt when the host was asked to restart; FinishedAt when it was over.
	StartedAt   *time.Time `json:"started_at,omitempty"`
	RestartedAt *time.Time `json:"restarted_at,omitempty"`
	FinishedAt  *time.Time `json:"finished_at,omitempty"`
	// Missing are the services that ran before and do not run after, when some did not come back.
	Missing []string `json:"missing,omitempty"`
}
