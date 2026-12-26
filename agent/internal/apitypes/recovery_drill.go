package apitypes

import (
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

// RecoveryDrill is GET and POST /v2/server/recovery-drill: what would come back if this machine was lost now, tried for
// real from the copies that are not on it. Nothing in place is touched.
type RecoveryDrill struct {
	Running bool `json:"running"`
	// StartedAt is null when none was ever run; EndedAt while one runs.
	StartedAt *time.Time `json:"started_at,omitempty"`
	EndedAt   *time.Time `json:"ended_at,omitempty"`
	// Ready is true once it ended with nothing that would be lost.
	Ready bool `json:"ready"`
	// Error says why it stopped before its end.
	Error string `json:"error,omitempty"`
	// Lines are what was tried so far, in the order a recovery needs them.
	Lines []RecoveryLine `json:"lines"`
}

// RecoveryDrillRequest is the body of POST /v2/server/recovery-drill.
type RecoveryDrillRequest struct {
	// Identity is the age secret key that opens the backups. The agent holds it in memory while the drill runs and never
	// stores, logs, audits or echoes it.
	Identity string `json:"identity"`
}

// RecoveryKind is what a line of a drill is about.
type RecoveryKind string

const (
	// RecoveryServer: the configuration of the server, its projects and their secrets.
	RecoveryServer RecoveryKind = "server"
	// RecoveryData: a database or a volume.
	RecoveryData RecoveryKind = "data"
	// RecoveryImage: the image of the version a service runs.
	RecoveryImage RecoveryKind = "image"
)

// RecoveryState is how a line of a drill went.
type RecoveryState string

const (
	// RecoveryReady: it came back.
	RecoveryReady RecoveryState = "ready"
	// RecoveryDoubt: it may not come back, or not as it is: nothing says that it matters.
	RecoveryDoubt RecoveryState = "doubt"
	// RecoveryLost: it would be lost.
	RecoveryLost RecoveryState = "lost"
)

// RecoveryLine is one thing a drill tried to bring back.
type RecoveryLine struct {
	Kind RecoveryKind `json:"kind"`
	// Service is null for the server itself.
	Service *model.Ref    `json:"service,omitempty"`
	State   RecoveryState `json:"state"`
	Detail  string        `json:"detail"`
	// BackupAt is when the copy was made: what was written since would be lost.
	BackupAt *time.Time `json:"backup_at,omitempty"`
	// Seconds is how long bringing it back took, 0 when nothing was.
	Seconds float64 `json:"seconds,omitempty"`
}
