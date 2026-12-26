package apitypes

import (
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

// ServerBackups is GET /v2/server/backups: the copies of what this server is made of (its file, its projects, its secrets),
// and how making them goes.
type ServerBackups struct {
	// Scheduled says the server file asks for them (platform.backups.server); Schedule, Timezone and Keep are what it says.
	Scheduled bool   `json:"scheduled"`
	Schedule  string `json:"schedule,omitempty"`
	Timezone  string `json:"timezone,omitempty"`
	Keep      int    `json:"keep"`
	// Recipients is how many keys can open a backup: with none, none is made.
	Recipients int `json:"recipients"`
	// Destinations names where they go: "local:/dir" or a connection. OffServer is false when every one is on this machine,
	// and lost with it.
	Destinations []string         `json:"destinations"`
	OffServer    bool             `json:"off_server"`
	NextRun      *time.Time       `json:"next_run,omitempty"`
	Running      bool             `json:"running"`
	LastRun      *ServerBackupRun `json:"last_run,omitempty"`
	LastSuccess  *ServerBackupRun `json:"last_success,omitempty"`
	// Items are the backups the destinations hold, newest first: those of this server and of the others that write there,
	// so that a new machine can take the place of one that is gone. At most the 200 newest.
	Items []ServerBackup `json:"items"`
	// Unreachable names the destinations that could not be listed.
	Unreachable []string `json:"unreachable,omitempty"`
}

// ServerBackup is one stored backup of a server.
type ServerBackup struct {
	// Key is the identifier to restore: pass it back unchanged.
	Key string `json:"key"`
	// Server is the name of the server it was made on.
	Server    string    `json:"server"`
	CreatedAt time.Time `json:"created_at"`
	SizeBytes int64     `json:"size_bytes"`
}

// ServerBackupRun is one backup of the server as it went.
type ServerBackupRun struct {
	StartedAt time.Time `json:"started_at"`
	EndedAt   time.Time `json:"ended_at"`
	OK        bool      `json:"ok"`
	// Error says why it failed; Key and SizeBytes are what a good one stored.
	Error     string `json:"error,omitempty"`
	Key       string `json:"key,omitempty"`
	SizeBytes int64  `json:"size_bytes,omitempty"`
	Projects  int    `json:"projects,omitempty"`
}

// ServerRestoreRequest is the body of POST /v2/server/backups/restore. Without Apply nothing is written: the answer says
// what the backup holds and what restoring it here would change.
type ServerRestoreRequest struct {
	Backup string `json:"backup"`
	// Identity is the age secret key that opens the backup. The agent holds it in memory for the request and never stores,
	// logs, audits or echoes it.
	Identity string `json:"identity"`
	Apply    bool   `json:"apply,omitempty"`
}

// DashboardBackupParams is the query of PUT /v2/server/dashboard-backup, whose raw body is the gzipped database of a
// dashboard (256 MiB at most).
type DashboardBackupParams struct {
	// Name tells the copies of one dashboard from those of another in the same destination.
	Name string `json:"name"`
	// SHA256 is the hex digest of the body.
	SHA256 string `json:"sha256"`
	// Keep is how many copies of this dashboard stay: the oldest ones beyond it are deleted.
	Keep int `json:"keep"`
}

// DashboardBackup is a stored copy of a dashboard's data.
type DashboardBackup struct {
	Key       string `json:"key"`
	SizeBytes int64  `json:"size_bytes"`
	// Destinations names where it is; OffServer is false when every one is on this machine.
	Destinations []string `json:"destinations"`
	OffServer    bool     `json:"off_server"`
}

// RestoredProjectState is what restoring does to a project's file.
type RestoredProjectState string

const (
	// RestoredNew: this server has no such project.
	RestoredNew RestoredProjectState = "new"
	// RestoredReplaced: this server has the project, with another content, which is replaced.
	RestoredReplaced RestoredProjectState = "replaced"
	// RestoredSame: this server has the very same file.
	RestoredSame RestoredProjectState = "same"
)

// RestoredProject is a project a backup of a server holds.
type RestoredProject struct {
	Name  string               `json:"name"`
	State RestoredProjectState `json:"state"`
}

// ServedVersion is what a service ran when the backup was made.
type ServedVersion struct {
	model.Ref
	Kind    string `json:"kind"`
	Version string `json:"version"`
}

// ServerRestore is what a backup of a server holds and what restoring it changes, or changed.
type ServerRestore struct {
	Server       string    `json:"server"`
	TakenAt      time.Time `json:"taken_at"`
	AgentVersion string    `json:"agent_version"`
	// ServerFileChanges says the server file differs from the one here.
	ServerFileChanges bool              `json:"server_file_changes"`
	Projects          []RestoredProject `json:"projects"`
	// Kept are the projects of this server the backup does not have: they stay.
	Kept []string `json:"kept"`
	// Secrets counts the values the backup holds, Connections names the connections whose credentials it has.
	Secrets     int      `json:"secrets"`
	Connections []string `json:"connections"`
	// Serving is what ran then. The images and the data are not in the backup: a service is deployed again, a database
	// restored from its own backups.
	Serving []ServedVersion `json:"serving"`
	// Issues are what is wrong with the files next to those that stay; an error refuses the restore.
	Issues  []model.Issue `json:"issues"`
	Applied bool          `json:"applied"`
	// SafetyBackup is the backup of this server made before it was changed; absent when it had no project, or no key.
	SafetyBackup string `json:"safety_backup,omitempty"`
}
