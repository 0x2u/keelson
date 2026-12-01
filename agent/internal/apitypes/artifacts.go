package apitypes

import "github.com/0x2u/keelson/agent/internal/model"

// ArtifactKind is what an artifact is.
type ArtifactKind string

// The kinds of artifact the agents exchange.
const (
	// ArtifactImage is a container image, as the archive `docker save` writes.
	ArtifactImage ArtifactKind = "image"
	// ArtifactVersion is a version of a static or files service: a tar archive of its directory.
	ArtifactVersion ArtifactKind = "version"
)

// ArtifactParams names an artifact. It is the JSON body of POST /v2/artifacts/export, and the query of PUT
// /v2/artifacts/import.
//
// The transfer is how one agent hands a build to the agent that serves it (`build.on`): the agent that builds exports the
// artifact, the dashboard or the building agent sends it, as the raw body, to PUT /v2/artifacts/import on the serving agent,
// through the same signed channel as any write. The body is streamed in both directions, never held in memory, and the
// importer checks it against SHA256 when given. A version that already exists with the same digest is not imported again.
type ArtifactParams struct {
	// Ref is the service the artifact is a version of.
	model.Ref
	// Version is the version to export, or the version the imported artifact is recorded as.
	Version string       `json:"version"`
	Kind    ArtifactKind `json:"kind"`
	// SHA256 is the hex digest of the archive: on import, what the body must hash to.
	SHA256 string `json:"sha256,omitempty"`
}

// ArtifactResult is the answer of an import.
type ArtifactResult struct {
	ArtifactParams
	// Bytes is the size of the archive received.
	Bytes int64 `json:"bytes"`
	// Existed is true when the version was already on this server and nothing was written.
	Existed bool `json:"existed"`
}
