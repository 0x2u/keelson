package apitypes

import "time"

// AgentUpdateState is where an update of the agent stands.
type AgentUpdateState string

// The states of an update of the agent.
const (
	// AgentUpdateIdle: no update was ever asked on this server.
	AgentUpdateIdle AgentUpdateState = "idle"
	// AgentUpdateRunning: the host is replacing the agent; the agent restarts during it and may not answer for a while.
	AgentUpdateRunning AgentUpdateState = "running"
	// AgentUpdateDone: the new version runs and answered its health check.
	AgentUpdateDone AgentUpdateState = "done"
	// AgentUpdateFailed: the update stopped and the previous version could not be put back, or the request was refused
	// before anything was changed (Message says which).
	AgentUpdateFailed AgentUpdateState = "failed"
	// AgentUpdateRolledBack: the new version did not come up and the previous one runs again.
	AgentUpdateRolledBack AgentUpdateState = "rolled_back"
)

// AgentUpdateParams is the query of PUT /v2/server/update, whose raw body is the agent binary for this server's platform.
//
// The agent cannot replace itself: it runs as an unprivileged account. It checks the body against SHA256, keeps it in
// its data directory and asks the host's updater (a systemd path unit that runs `keelson-agent apply-update` as root) to
// install it, the way `keelson-agent install --upgrade` does, with the same automatic return to the previous version when
// the new one does not answer its health check. The configuration, the secrets and the certificates are kept.
type AgentUpdateParams struct {
	// Version is the release the binary is (vMAJOR.MINOR.PATCH). It must be newer than the one that runs: updating only
	// goes forward.
	Version string `json:"version"`
	// SHA256 is the hex digest of the body.
	SHA256 string `json:"sha256"`
}

// AgentUpdate is GET /v2/server/update, and the answer of PUT: whether this server can update its own agent, and how the
// last update went. The status is written by the host's updater and survives the restart of the agent.
type AgentUpdate struct {
	// Available is true when the host's updater is installed: units installed by `keelson-agent install` from the release
	// that introduced this endpoint on. When false a PUT is refused (conflict) and the agent is updated by running
	// `keelson-agent install --upgrade` on the server, or from the dashboard over SSH, which installs the updater too.
	Available bool `json:"available"`
	// State is idle when no update was asked.
	State AgentUpdateState `json:"state"`
	// Phase is where a running or failed update was: verifying, installing, starting, rolling-back, done.
	Phase string `json:"phase,omitempty"`
	// From and To are the versions the last update went from and to.
	From string `json:"from,omitempty"`
	To   string `json:"to,omitempty"`
	// Message says what happened, in a sentence, and what to do when it failed.
	Message    string     `json:"message,omitempty"`
	StartedAt  *time.Time `json:"started_at,omitempty"`
	FinishedAt *time.Time `json:"finished_at,omitempty"`
}
