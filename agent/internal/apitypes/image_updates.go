package apitypes

import "time"

// ImageUpdates is GET /v2/system/image-updates.
type ImageUpdates struct {
	// Enabled says the server file has platform.image_updates; without it there is nothing else to say.
	Enabled bool `json:"enabled"`
	// EverySeconds is how often a registry is asked again.
	EverySeconds int64 `json:"every_seconds"`
	// Items are the images of the running containers, by name.
	Items []ImageUpdate `json:"items"`
}

// ImageUpdate is one image that runs here, and what its registry has now.
type ImageUpdate struct {
	// ID is the image's digest without its "sha256:".
	ID string `json:"id"`
	// Image is the name its containers were created with.
	Image  string      `json:"image"`
	UsedBy []ImageUser `json:"used_by"`
	// Untracked is why no update is looked for; absent for an image that is followed.
	Untracked ImageUntracked `json:"untracked,omitempty"`
	// CheckedAt is the last time the registry answered; absent when it has not yet.
	CheckedAt *time.Time `json:"checked_at,omitempty"`
	// Error is why the registry did not answer the last time; the rest is then what it said before.
	Error string `json:"error,omitempty"`
	// Rebuilt says the tag names another image than the one that runs.
	Rebuilt bool `json:"rebuilt"`
	// Newer is the latest tag of the same form and major version, Major the latest of a later major version; absent when there is none.
	Newer string `json:"newer,omitempty"`
	Major string `json:"major,omitempty"`
	// Policies are the services that run the image and are pulled from a registry: what each does with its updates, or that
	// it could (no policy). Absent from an agent that only reports.
	Policies []ImagePolicy `json:"policies,omitempty"`
}

// ImagePolicy is what one service does with the updates of its image (on.image_update).
type ImagePolicy struct {
	Project string `json:"project"`
	Service string `json:"service"`
	Env     string `json:"env"`
	// Policy is digest, patch or minor; absent for a service that takes no update by itself and could.
	Policy string `json:"policy,omitempty"`
	// Status says what the policy does next, or why it does nothing; absent without a policy.
	Status ImagePolicyStatus `json:"status,omitempty"`
	// Version is the image it is about: the one that is or was to be deployed, or the tag beyond the policy.
	Version string `json:"version,omitempty"`
	// At is when it takes it: the next opening of the window, once the update is old enough.
	At *time.Time `json:"at,omitempty"`
	// DeploymentID is the deployment the status speaks of: the one that failed or waits, or the one a person went back with.
	DeploymentID string `json:"deployment_id,omitempty"`
}

// ImagePolicyStatus is what a policy does next, or why it does nothing.
type ImagePolicyStatus string

// The statuses.
const (
	// PolicyCurrent: nothing newer is within its reach.
	PolicyCurrent ImagePolicyStatus = "current"
	// PolicyDue: Version is deployed at the next look, within a minute.
	PolicyDue ImagePolicyStatus = "due"
	// PolicyScheduled: Version is deployed at At, when the window opens.
	PolicyScheduled ImagePolicyStatus = "scheduled"
	// PolicyYoung: Version is younger than min_age; it is deployed at At.
	PolicyYoung ImagePolicyStatus = "young"
	// PolicyRetry: the deployment of Version (DeploymentID) ended before the image ran: it could not be fetched or checked,
	// or an input was missing. It is tried again at At.
	PolicyRetry ImagePolicyStatus = "retry"
	// PolicyQueued: Version follows the update of another service: one runs at a time.
	PolicyQueued ImagePolicyStatus = "queued"
	// PolicyUpdating: the update DeploymentID runs.
	PolicyUpdating ImagePolicyStatus = "updating"
	// PolicyApproval: a deployment of the service (DeploymentID) waits for an approval.
	PolicyApproval ImagePolicyStatus = "approval"
	// PolicyBusy: the service is being deployed, started or stopped.
	PolicyBusy ImagePolicyStatus = "busy"
	// PolicyFailed: Version was tried and failed (DeploymentID); it is not tried again, a later one is.
	PolicyFailed ImagePolicyStatus = "failed"
	// PolicyHeld: a person went back from, or past, Version (DeploymentID); it is not taken, a later one is.
	PolicyHeld ImagePolicyStatus = "held"
	// PolicyBeyond: what is out (Version, a tag) is further than the policy goes.
	PolicyBeyond ImagePolicyStatus = "beyond"
	// PolicyStopped: the service is stopped or does not run.
	PolicyStopped ImagePolicyStatus = "stopped"
	// PolicyNotDeployed: nothing was deployed yet.
	PolicyNotDeployed ImagePolicyStatus = "not_deployed"
	// PolicyPinned: what serves is no tag of the file's image to follow (a digest, another repository).
	PolicyPinned ImagePolicyStatus = "pinned"
	// PolicyUnchecked: the registry has not said what it has.
	PolicyUnchecked ImagePolicyStatus = "unchecked"
)

// ImageUntracked is why no update of an image is looked for.
type ImageUntracked string

// The reasons.
const (
	// ImagePinned: it runs by digest, which no update moves.
	ImagePinned ImageUntracked = "pinned"
	// ImageUnlisted: its registry does not show it. It was built here, or the registry asks for a login the server does not have.
	ImageUnlisted ImageUntracked = "unlisted"
)
