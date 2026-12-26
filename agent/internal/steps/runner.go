// Package steps runs the steps of a recipe: a command in a throwaway container, a command on the host, an HTTP call, a
// database backup. The deployment engine runs the steps around a build and an activation, a job runs its action, and a
// `files` or `static` service runs the steps that produce what it publishes. They all go through Runner.
package steps

import (
	"context"
	"io"

	"github.com/0x2u/keelson/agent/internal/model"
)

// Request is one step to run, with everything the caller resolved for it. The runner never reads the configuration or the
// secret store: it receives exactly what this step may see.
type Request struct {
	Ref        model.Ref
	Deployment string // the deployment or the run the step belongs to, for names and labels
	// Version is the version being deployed (an image reference, a version id, a run number), exported to the step as
	// KEELSON_VERSION. Empty when there is none.
	Version string
	Step    model.Step
	// Image is the image of the service being deployed. A `run` step with neither image nor use runs in it (the steps of a
	// container after its build); empty elsewhere.
	Image string
	// Workspace is a host directory mounted at /workspace and used as the working directory (a build's workspace). Empty
	// for a step that runs in the service's own image after the build.
	Workspace string
	// Env is what the step sees: the plain variables of the step and of the service, plus ONLY the secrets listed in
	// Step.Secrets, already resolved. An `http` step's bearer token is in it too, under the name Bearer.Secret or
	// Bearer.Env. Every value in it is removed from the step's output and errors.
	Env map[string]string
	// Network, ExtraNetworks and Volumes make a step in the service image run where the service runs (the network it starts
	// on, those it joins besides, its volumes).
	Network       string
	ExtraNetworks []string
	Volumes       []string
	// Produced, for a step that has `use`, names the image an earlier step of the same run built.
	Produced map[string]string
}

// Runner runs one step and writes its output, line by line, to out. It returns an error when the step fails, times out
// or is cancelled; the retry policy of the step (Step.Retry) and its timeout are the runner's to apply, and
// ContinueOnFailure is the caller's.
type Runner interface {
	Run(ctx context.Context, req Request, out io.Writer) error
}
