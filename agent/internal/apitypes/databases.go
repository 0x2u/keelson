package apitypes

import (
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

// BackupKind is why a backup was taken; it is part of its key, so that retention counts each kind apart.
type BackupKind string

// The kinds of backup besides a scheduled or manual one (whose Kind is empty).
const (
	// BackupPreDeploy is taken before a deployment that changes the database's service.
	BackupPreDeploy BackupKind = "pre-deploy"
	// BackupPreRestore is the safety copy taken before a restore over the live database.
	BackupPreRestore BackupKind = "pre-restore"
)

// Backup is one backup as the destination lists it: the destination is the source of truth for which backups exist.
type Backup struct {
	// Key is the identifier to restore: pass it back unchanged.
	Key       string    `json:"key"`
	Name      string    `json:"name"`
	SizeBytes int64     `json:"size_bytes"`
	CreatedAt time.Time `json:"created_at"`
	// Kind is absent for a scheduled or manual backup.
	Kind BackupKind `json:"kind,omitempty"`
}

// BackupRequest is the body of POST /v2/services/{ref}/backups: back the database up now, to its destinations. The run is
// a JobRun; it fails with CodeBusy while a restore or another backup is going.
type BackupRequest struct {
	// Note is kept in the audit log with the request.
	Note string `json:"note,omitempty"`
}

// RestoreRequest is the body of POST /v2/services/{ref}/restore.
type RestoreRequest struct {
	// Backup is the Key of the backup to restore.
	Backup string `json:"backup"`
	// Identity is the age secret key that opens the backup. The agent holds it in memory for the run and never stores,
	// logs, audits or echoes it.
	Identity string `json:"identity"`
	// Target is the database to restore into; absent means a new "<database>_restore_<YYYYMMDD>".
	Target string `json:"target,omitempty"`
	// Overwrite and Confirm are both needed to restore over the live database: Confirm must be its name.
	Overwrite bool   `json:"overwrite,omitempty"`
	Confirm   string `json:"confirm,omitempty"`
}

// RestoreStarted is the answer of an accepted restore: it runs in the background and its progress is the JobRun RunID.
type RestoreStarted struct {
	RunID string `json:"run_id"`
	// Target is the database the restore writes into.
	Target string `json:"target"`
}

// RestoreTestRequest is the body of POST /v2/services/{ref}/restore-test: restore a backup into a scratch database, compare
// its tables with the live ones, and drop the scratch database.
type RestoreTestRequest struct {
	// Backup is the Key of the backup to test; absent means the newest scheduled one.
	Backup string `json:"backup,omitempty"`
	// Identity is the age secret key that opens the backup; held in memory, never stored, logged or echoed.
	Identity string `json:"identity"`
}

// RestoreTestStarted is the answer of an accepted restore test; its result is read from the restore tests of the service.
type RestoreTestStarted struct {
	TestID string `json:"test_id"`
	// Backup is the key of the backup being tested.
	Backup string `json:"backup"`
}

// RestoreTestsQuery is the query of GET /v2/services/{ref}/restore-tests, newest first.
type RestoreTestsQuery struct {
	PageQuery
}

// VerifyKeyRequest is the body of POST /v2/services/{ref}/verify-key: prove that an age identity opens a backup.
type VerifyKeyRequest struct {
	// Identity is the age secret key; held in memory, never stored, logged or echoed.
	Identity string `json:"identity"`
	// Backup is the Key of the backup to open; absent means the newest scheduled one.
	Backup string `json:"backup,omitempty"`
}

// KeyFailure is why a key did not open a backup.
type KeyFailure string

// The reasons a key proof fails.
const (
	KeyWrong       KeyFailure = "wrong_key"
	KeyNotAge      KeyFailure = "not_age"
	KeyNoBackup    KeyFailure = "no_backup"
	KeyFetchFailed KeyFailure = "fetch_failed"
)

// KeyCheck is the answer of a key proof: the backup is told only when the key opened it.
type KeyCheck struct {
	OK         bool       `json:"ok"`
	Reason     KeyFailure `json:"reason,omitempty"`
	Backup     string     `json:"backup,omitempty"`
	BackupTime *time.Time `json:"backup_time,omitempty"`
}

// CloneRequest is the body of POST /v2/services/{ref}/clone: replace the data of this database (the target) with a copy of
// another database of the same engine, such as production's into staging. The target is overwritten; the agent takes a
// safety backup of it first.
type CloneRequest struct {
	// From is the database service to copy.
	From model.Ref `json:"from"`
	// Backup is the Key of a backup of From to copy instead of dumping it now.
	Backup string `json:"backup,omitempty"`
	// Identity opens Backup when it is given; held in memory, never stored, logged or echoed.
	Identity string `json:"identity,omitempty"`
	// Confirm must be the target's reference ("project/service@env"): a clone is destructive.
	Confirm string `json:"confirm"`
}

// RotatePasswordRequest is the body of POST /v2/services/{ref}/rotate-password: change the password of a managed database.
// The agent generates it and keeps it; it is shown to nobody and passed to the services that use the database when they
// are redeployed.
type RotatePasswordRequest struct {
	// Confirm must be the database's reference ("project/service@env").
	Confirm string `json:"confirm"`
}

// RotatePasswordResult is the answer of a rotation: it holds no password.
type RotatePasswordResult struct {
	// Stale are the services that use the database and read the new password only when they are redeployed.
	Stale []model.Ref `json:"stale"`
}

// Live is what a database server says when probed through a throwaway client container: GET /v2/services/{ref}/live.
type Live struct {
	ServerVersion string `json:"server_version"`
	SizeBytes     int64  `json:"size_bytes"`
	ClientImage   string `json:"client_image"`
	// Files is how many files a volume database holds; a volume has no server version.
	Files int `json:"files,omitempty"`
}

// PostgresStatus is GET /v2/server/postgres: the shared PostgreSQL of the platform. It holds no secret.
type PostgresStatus struct {
	// Exists is false until the first managed database is asked for.
	Exists bool `json:"exists"`
	// State is the container's: "missing", "created", "running", "restarting", "exited"...
	State   string `json:"state"`
	Running bool   `json:"running"`
	// Health is the container's HEALTHCHECK: "starting", "healthy", "unhealthy"; empty when it does not exist.
	Health    string `json:"health,omitempty"`
	Container string `json:"container"`
	Image     string `json:"image"`
	// Major is the PostgreSQL major version of the image.
	Major int `json:"major"`
	// ServerVersion and SizeBytes are what the server itself says (the size is that of all its databases); empty and zero
	// while it does not answer.
	ServerVersion string `json:"server_version,omitempty"`
	SizeBytes     int64  `json:"size_bytes"`
	Volume        string `json:"volume"`
	Network       string `json:"network"`
	// Host is what a service on a Docker network connects to; Port is the loopback port a service on the host network
	// connects to, 0 when it is not published.
	Host        string `json:"host"`
	Port        int    `json:"port"`
	MemoryBytes int64  `json:"memory_bytes"`
	// SettingsCurrent is false when platform.postgres asks for another port or memory than the container was created with,
	// which only apply to a new container, or for a later version, which takes an upgrade.
	SettingsCurrent bool `json:"settings_current"`
	// Newer are the major versions it can be upgraded to, the latest first.
	Newer []int `json:"newer,omitempty"`
	// Upgrade is the upgrade that runs, or the last one.
	Upgrade *PostgresUpgrade `json:"upgrade,omitempty"`
	// Previous are the data kept from before the last change of version.
	Previous *PostgresPrevious `json:"previous,omitempty"`
	// UpdateAvailable says the registry has a later image for the version it runs: a minor version, or a new build.
	UpdateAvailable bool `json:"update_available,omitempty"`
	// Update is the update that runs, or the last one.
	Update *DatabaseServerUpdate `json:"update,omitempty"`
	// Databases are the managed databases the instance holds, by service.
	Databases []PostgresDatabase `json:"databases"`
}

// MySQLStatus is GET /v2/server/mysql: the shared MySQL of the platform. It holds no secret, and its fields are those of
// PostgresStatus.
type MySQLStatus struct {
	Exists          bool                  `json:"exists"`
	State           string                `json:"state"`
	Running         bool                  `json:"running"`
	Health          string                `json:"health,omitempty"`
	Container       string                `json:"container"`
	Image           string                `json:"image"`
	ServerVersion   string                `json:"server_version,omitempty"`
	SizeBytes       int64                 `json:"size_bytes"`
	Volume          string                `json:"volume"`
	Network         string                `json:"network"`
	Host            string                `json:"host"`
	Port            int                   `json:"port"`
	MemoryBytes     int64                 `json:"memory_bytes"`
	SettingsCurrent bool                  `json:"settings_current"`
	UpdateAvailable bool                  `json:"update_available,omitempty"`
	Update          *DatabaseServerUpdate `json:"update,omitempty"`
	Databases       []PostgresDatabase    `json:"databases"`
}

// DatabaseServerUpdatePhase is where an update of a managed database server is.
type DatabaseServerUpdatePhase string

const (
	// DatabaseServerDownloading and DatabaseServerSaving: the new image is fetched, then each database is backed up.
	DatabaseServerDownloading DatabaseServerUpdatePhase = "downloading"
	DatabaseServerSaving      DatabaseServerUpdatePhase = "saving"
	// DatabaseServerWaiting: it waits for the backups and deployments that run.
	DatabaseServerWaiting DatabaseServerUpdatePhase = "waiting"
	// DatabaseServerRestarting: the databases are away.
	DatabaseServerRestarting DatabaseServerUpdatePhase = "restarting"
	DatabaseServerUpdated    DatabaseServerUpdatePhase = "done"
	// DatabaseServerNotUpdated: it failed, and runs as before.
	DatabaseServerNotUpdated DatabaseServerUpdatePhase = "failed"
)

// DatabaseServerUpdate is how an update of a managed database server goes, or went: it starts on the later image of the same
// major version, on the same data.
type DatabaseServerUpdate struct {
	// From and To are the versions the server gave of itself; the same when there was nothing newer, or only a new build.
	From  string                    `json:"from,omitempty"`
	To    string                    `json:"to,omitempty"`
	Phase DatabaseServerUpdatePhase `json:"phase"`
	Error string                    `json:"error,omitempty"`
	// EndedAt is absent while it runs.
	StartedAt time.Time  `json:"started_at"`
	EndedAt   *time.Time `json:"ended_at,omitempty"`
	// AwaySeconds is how long the databases did not answer; absent when nothing was newer.
	AwaySeconds int `json:"away_seconds,omitempty"`
}

// PostgresUpgradePhase is where an upgrade of the shared PostgreSQL is.
type PostgresUpgradePhase string

const (
	PostgresPreparing PostgresUpgradePhase = "preparing"
	// PostgresTrying: the databases are copied while they serve, to see that the new version takes them.
	PostgresTrying PostgresUpgradePhase = "trying"
	// PostgresWaiting: it waits for the backups and deployments that run.
	PostgresWaiting PostgresUpgradePhase = "waiting"
	// PostgresCopying and PostgresStarting: the databases are away.
	PostgresCopying  PostgresUpgradePhase = "copying"
	PostgresStarting PostgresUpgradePhase = "starting"
	PostgresUpgraded PostgresUpgradePhase = "done"
	// PostgresNotUpgraded: it failed, and runs on its old data as before.
	PostgresNotUpgraded PostgresUpgradePhase = "failed"
)

// PostgresUpgrade is how an upgrade of the shared PostgreSQL goes, or went.
type PostgresUpgrade struct {
	From int `json:"from"`
	To   int `json:"to"`
	// TryOnly: the databases were only copied to see, and nothing changed.
	TryOnly   bool                 `json:"try_only,omitempty"`
	Phase     PostgresUpgradePhase `json:"phase"`
	Error     string               `json:"error,omitempty"`
	StartedAt time.Time            `json:"started_at"`
	// EndedAt is absent while it runs.
	EndedAt *time.Time `json:"ended_at,omitempty"`
	// TrialSeconds is how long the trial took, about how long the databases will be away; AwaySeconds how long they were.
	TrialSeconds int `json:"trial_seconds,omitempty"`
	AwaySeconds  int `json:"away_seconds,omitempty"`
}

// PostgresPrevious are the data the shared PostgreSQL ran on before its last change of version.
type PostgresPrevious struct {
	Version   int       `json:"version"`
	Volume    string    `json:"volume"`
	SizeBytes int64     `json:"size_bytes"`
	LeftAt    time.Time `json:"left_at"`
}

// PostgresUpgradeRequest is the body of POST /v2/server/postgres/upgrade. It answers once the upgrade runs; GET
// /v2/server/postgres says how it goes.
type PostgresUpgradeRequest struct {
	Version int `json:"version"`
	// TryOnly stops after the trial, which interrupts nothing.
	TryOnly bool `json:"try_only,omitempty"`
}

// PostgresRevertRequest is the body of POST /v2/server/postgres/revert: run again on the data kept from before the last
// change of version. What was written since is not in them; it stays in the data that are left, kept in their turn.
type PostgresRevertRequest struct {
	// Version is the one to go back to.
	Version int `json:"version"`
}

// PostgresDatabase is a managed database of the shared instance.
type PostgresDatabase struct {
	model.Ref
	// Database and User are the names inside the instance.
	Database string `json:"database"`
	User     string `json:"user"`
}
