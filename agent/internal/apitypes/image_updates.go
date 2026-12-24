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
}

// ImageUntracked is why no update of an image is looked for.
type ImageUntracked string

// The reasons.
const (
	// ImagePinned: it runs by digest, which no update moves.
	ImagePinned ImageUntracked = "pinned"
	// ImageUnlisted: its registry does not show it. It was built here, or the registry asks for a login the server does not have.
	ImageUnlisted ImageUntracked = "unlisted"
)
