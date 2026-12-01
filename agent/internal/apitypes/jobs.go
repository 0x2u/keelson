package apitypes

import (
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

// JobRunStatus is where a run of a job is.
type JobRunStatus string

// The statuses of a run.
const (
	RunRunning   JobRunStatus = "running"
	RunSucceeded JobRunStatus = "succeeded"
	RunFailed    JobRunStatus = "failed"
	// RunSkipped: a firing dropped because the previous run of the same job was still going.
	RunSkipped JobRunStatus = "skipped"
	// RunMissed: scheduled runs that did not happen because the agent, or the server, was not running.
	RunMissed JobRunStatus = "missed"
)

// JobRunTrigger is what started a run.
type JobRunTrigger string

// The triggers of a run.
const (
	RunBySchedule JobRunTrigger = "schedule"
	RunManual     JobRunTrigger = "manual"
)

// JobRun is one execution of a job; for a database service, one backup, restore or clone.
type JobRun struct {
	ID string `json:"id"`
	model.Ref
	Trigger JobRunTrigger `json:"trigger"`
	Status  JobRunStatus  `json:"status"`
	// Detail is the outcome in a few words: "HTTP 500", "exit status 3", "timed out after 1m".
	Detail string `json:"detail,omitempty"`
	// Output is the tail of what it printed, or the start of the HTTP body, at most 4 KiB.
	Output     string     `json:"output,omitempty"`
	StartedAt  time.Time  `json:"started_at"`
	FinishedAt *time.Time `json:"finished_at,omitempty"`
}

// RunRequest is the body of POST /v2/services/{ref}/runs: run the job now, outside its schedule. The run skips when one is
// already going (CodeBusy).
type RunRequest struct {
	// Note is kept in the audit log with the request.
	Note string `json:"note,omitempty"`
}
