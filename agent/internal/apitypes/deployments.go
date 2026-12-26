package apitypes

import (
	"encoding/json"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

// DeploymentStatus is where a deployment is.
type DeploymentStatus string

// The statuses of a deployment. Pending and running are in flight; the others are final.
const (
	// DeploymentPending: created and not started; WaitingFor says what it waits for.
	DeploymentPending DeploymentStatus = "pending"
	DeploymentRunning DeploymentStatus = "running"
	// DeploymentSucceeded: the new version serves.
	DeploymentSucceeded DeploymentStatus = "succeeded"
	// DeploymentFailed: it failed before what served was touched, or there was no previous version to go back to.
	DeploymentFailed DeploymentStatus = "failed"
	// DeploymentRolledBack: it failed and the previous version was restored and is healthy.
	DeploymentRolledBack DeploymentStatus = "rolled_back"
	// DeploymentRollbackFailed: it failed and the previous version could not be restored.
	DeploymentRollbackFailed DeploymentStatus = "rollback_failed"
	// DeploymentCancelled: stopped on request, or rejected at its gate.
	DeploymentCancelled DeploymentStatus = "cancelled"
	// DeploymentBlocked: something it needs (a connection, for one) is missing.
	DeploymentBlocked DeploymentStatus = "blocked"
)

// WaitingFor is what a pending deployment waits for.
type WaitingFor string

// What a pending deployment waits for.
const (
	// WaitApproval: a manual gate; somebody has to approve it.
	WaitApproval WaitingFor = "approval"
	// WaitSlot: another deployment of the same service and environment is running.
	WaitSlot WaitingFor = "slot"
)

// StepName is a step of a deployment, in the order the engine runs them. A deployment records the steps it planned,
// reached or deliberately skipped; activate and verify depend on the kind of service.
type StepName string

// The steps of a deployment.
const (
	StepSource         StepName = "source"
	StepBeforeBuild    StepName = "before_build"
	StepBuild          StepName = "build"
	StepScan           StepName = "scan"
	StepBeforeActivate StepName = "before_activate"
	StepActivate       StepName = "activate"
	StepVerify         StepName = "verify"
	StepAfterActivate  StepName = "after_activate"
	StepLive           StepName = "live"
)

// StepStatus is where a step is.
type StepStatus string

// The statuses of a step.
const (
	// StepPending: planned, not reached yet.
	StepPending StepStatus = "pending"
	StepRunning StepStatus = "running"
	StepDone    StepStatus = "done"
	StepFailed  StepStatus = "failed"
	StepSkipped StepStatus = "skipped"
)

// EventLevel is the severity of a line of a deployment's log.
type EventLevel string

// The levels of a log line.
const (
	LevelInfo  EventLevel = "info"
	LevelWarn  EventLevel = "warn"
	LevelError EventLevel = "error"
)

// DeploymentSummary is a deployment as the lists show it: one attempt to put a version of a service into service,
// whatever the kind of the service.
type DeploymentSummary struct {
	ID string `json:"id"`
	model.Ref
	Kind ServiceKind `json:"kind"`
	// Version is a string of the kind: an image reference, a version identifier, a run number, a migration or backup
	// identifier.
	Version         string `json:"version"`
	PreviousVersion string `json:"previous_version,omitempty"`
	// ServingVersion is what serves once the deployment is over; empty while it runs and when nothing known serves.
	ServingVersion string           `json:"serving_version,omitempty"`
	Status         DeploymentStatus `json:"status"`
	// WaitingFor says what a pending deployment waits for.
	WaitingFor WaitingFor `json:"waiting_for,omitempty"`
	// Trigger is what started it: "api", "cli", "push", "tag", "pull_request", "workflow", "rollback", "promotion", "retry".
	Trigger string `json:"trigger"`
	Actor   string `json:"actor,omitempty"`
	// ChangeID groups the deployments one change (a commit) caused: one per service it touched.
	ChangeID  string    `json:"change_id,omitempty"`
	CommitSHA string    `json:"commit_sha,omitempty"`
	Branch    string    `json:"branch,omitempty"`
	Error     string    `json:"error,omitempty"`
	CreatedAt time.Time `json:"created_at"`
	// StartedAt is absent while the deployment is pending and for one that never ran.
	StartedAt  *time.Time `json:"started_at,omitempty"`
	FinishedAt *time.Time `json:"finished_at,omitempty"`
}

// SummaryOf is a stored deployment as the API names it: in the lists, and in the events of the server's stream.
func SummaryOf(d store.Deployment) DeploymentSummary {
	return DeploymentSummary{
		ID: d.ID, Ref: d.Ref, Kind: ServiceKind(d.Kind), Version: d.Version, PreviousVersion: d.PreviousVersion,
		ServingVersion: d.ServingVersion, Status: DeploymentStatus(d.Status), WaitingFor: WaitingFor(d.WaitingFor),
		Trigger: d.Trigger, Actor: d.Actor, ChangeID: d.ChangeID, CommitSHA: d.CommitSHA, Branch: d.Branch, Error: d.Error,
		CreatedAt: d.CreatedAt.UTC(), StartedAt: utcOf(d.StartedAt), FinishedAt: utcOf(d.FinishedAt),
	}
}

func utcOf(t *time.Time) *time.Time {
	if t == nil {
		return nil
	}
	u := t.UTC()
	return &u
}

// Deployment is GET /v2/deployments/{id}: the summary with its steps, its approval and, for a container, its roll out.
type Deployment struct {
	DeploymentSummary
	// Detail is JSON typed by the kind: for a container the image and its digest, for a static or files service the
	// version identifier and the files, for a job the run, for a database the migration or the backup. A container's roll
	// out is not in it: it is Rollout.
	Detail json.RawMessage `json:"detail,omitempty"`
	// Rollout is how a container deployment puts its version into service, live while it runs; absent for another kind,
	// before the activation and for a deployment made before the agent recorded it.
	Rollout *Rollout `json:"rollout,omitempty"`
	// CommittedAt is when the code was committed, for the lead time of a change; set by a caller that knows it.
	CommittedAt *time.Time `json:"committed_at,omitempty"`
	// Steps are the steps planned or reached, in order.
	Steps []Step `json:"steps"`
	// Approval is present when the deployment went through a manual gate.
	Approval *store.Approval `json:"approval,omitempty"`
}

// Step is one step of a deployment.
type Step struct {
	Name       StepName   `json:"name"`
	Status     StepStatus `json:"status"`
	StartedAt  *time.Time `json:"started_at,omitempty"`
	FinishedAt *time.Time `json:"finished_at,omitempty"`
	Detail     string     `json:"detail,omitempty"`
}

// Event is one line of a deployment's log: a frame of GET /v2/deployments/{id}/events, which replays the log from the
// first line (or from `after`) and follows it until the deployment is over.
type Event struct {
	Seq     int64      `json:"seq"`
	Time    time.Time  `json:"time"`
	Level   EventLevel `json:"level"`
	Message string     `json:"message"`
	// Step is the step that was running when the line was written; absent outside any step.
	Step StepName `json:"step,omitempty"`
}

// DeploymentEventsQuery is the query of GET /v2/deployments/{id}/events.
type DeploymentEventsQuery struct {
	// After resumes after the sequence number of the last line received; 0 for the whole log.
	After int64 `json:"after,omitempty"`
}

// DeploymentsQuery is the query of GET /v2/deployments, newest first. An empty filter matches everything.
type DeploymentsQuery struct {
	PageQuery
	Project string           `json:"project,omitempty"`
	Service string           `json:"service,omitempty"`
	Env     string           `json:"env,omitempty"`
	Status  DeploymentStatus `json:"status,omitempty"`
	Kind    ServiceKind      `json:"kind,omitempty"`
	Trigger string           `json:"trigger,omitempty"`
	// ChangeID keeps the deployments of one change.
	ChangeID string `json:"change_id,omitempty"`
	// WaitingFor keeps the pending deployments that wait for this.
	WaitingFor WaitingFor `json:"waiting_for,omitempty"`
	// Since keeps the deployments created at or after this time.
	Since *time.Time `json:"since,omitempty"`
}

// DeployRequest is the body of POST /v2/services/{ref}/deployments: which version to deploy. Exactly one of Version, Tag,
// Digest and Sha is given; none means the version the file names (the tag of the image of a container, the head of the
// branch of a static service).
type DeployRequest struct {
	// Version is a version of the service in the terms of its kind: for a container an image reference
	// ("repo:tag", "repo@sha256:..."), for a static or files service a version identifier already on this server.
	Version string `json:"version,omitempty"`
	// Tag is the tag of the image of a container, under the repository the file names.
	Tag string `json:"tag,omitempty"`
	// Digest is "sha256:..." of the image of a container: the exact bytes. A digest is asked for, never written in a file.
	Digest string `json:"digest,omitempty"`
	// Sha is a commit of the project's repository to build and deploy.
	Sha string `json:"sha,omitempty"`
	// Branch is the branch of Sha, recorded on the deployment.
	Branch string `json:"branch,omitempty"`
	// Trigger names who asks ("api", "cli", "dashboard", "mcp"); "api" when absent.
	Trigger string `json:"trigger,omitempty"`
	// ChangeID groups this deployment with others started for one change; the agent makes one when absent.
	ChangeID string `json:"change_id,omitempty"`
	// CommittedAt is when the code was committed, for the lead time of a change.
	CommittedAt *time.Time `json:"committed_at,omitempty"`
	// Source says where the code of Sha is downloaded from, for a service that builds and whose project has no source.dir.
	// Only with Sha.
	Source *SourceRef `json:"source,omitempty"`
}

// SourceRef is where the agent downloads the source archive of a commit from: an https URL on a host the build allows
// (source_hosts, GitHub's by default) and a short-lived bearer token for it. The token is held in memory for the download
// and is never logged, stored, recorded in an event, an error or the audit log.
//
// A public repository needs no token: its source says Public instead, with no token, and its URL is on a public code host
// (codeload.github.com) that the build allows. A source has a token or is public, never both, never neither; the agent
// refuses the others before it downloads anything.
type SourceRef struct {
	URL    string `json:"url"`
	Token  string `json:"token,omitempty"`
	Public bool   `json:"public,omitempty"`
}

// PromoteRequest is the body of POST /v2/services/{ref}/promote: deploy to another environment of the same service exactly
// what serves here, with no rebuild (the same digest, the same version identifier).
type PromoteRequest struct {
	// To is the name of the environment to promote into.
	To string `json:"to"`
}

// ApprovalRequest is the body of approving or rejecting a deployment that waits behind a manual gate.
type ApprovalRequest struct {
	// Comment is kept on the approval and in the audit log.
	Comment string `json:"comment,omitempty"`
}
