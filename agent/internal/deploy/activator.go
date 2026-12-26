package deploy

import (
	"context"
	"fmt"
	"io"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/secrets"
	"github.com/0x2u/keelson/agent/internal/store"
)

// Instance is one service of one environment that applies to this server, with the server it runs on. Its parts are
// shared with the configuration and must not be changed.
type Instance struct {
	model.Instance
	Server *model.Server
}

// Common returns the keys every kind of service has.
func (i Instance) Common() *model.Common { return i.Service.Common() }

// Template is the environment template this instance was generated from, "" for a declared environment.
func (i Instance) Template() string { return i.Env.Template }

// Container returns the service as a container, nil for another kind.
func (i Instance) Container() *model.Container {
	c, _ := i.Service.Spec.(*model.Container)
	return c
}

// Build is how the service is built from the source: a container's or a job's, nil for one that is not.
func (i Instance) Build() *model.Build {
	switch sp := i.Service.Spec.(type) {
	case *model.Container:
		return sp.Build
	case *model.Job:
		return sp.Build
	}
	return nil
}

// Routed reports whether a route of the environment sends visitors to the service.
func (i Instance) Routed() bool {
	for _, r := range i.Env.Routes {
		for _, to := range routeTargets(r) {
			if to == i.Ref.Service {
				return true
			}
		}
	}
	return false
}

// routeTargets lists every service a route sends traffic to, in the route's order.
func routeTargets(r model.Route) []string {
	out := append([]string(nil), r.To...)
	for _, p := range r.Paths {
		out = append(out, p.To...)
	}
	return out
}

// Resolution is the version a request turned into.
type Resolution struct {
	// Version is the version to run: a string of the kind of service (an image reference for a container).
	Version string
	// Local says the version is on this server and exists nowhere else (it was built or received here): it is never
	// pulled.
	Local bool
	// Build says the deployment makes the version from source: its build step needs the request's source.
	Build bool
}

// Serving is what serves a service now, as far as its kind can tell.
type Serving struct {
	// Version is what serves, "" when nothing known does.
	Version string
	// Present is false when there is nothing to serve it: not deployed yet, or its container is gone.
	Present    bool
	Running    bool
	Restarting bool
	// Health is "starting", "healthy", "unhealthy", or "" for a version without a health check.
	Health   string
	ExitCode int
	// Container and HostPort say where a container service listens; empty and zero for the other kinds.
	Container string
	HostPort  int
	// Replicas are the containers of a service that has several, nil for one that has one. What is above is then said of
	// the one that serves best: the service is down when none does.
	Replicas []Replica
}

// Healthy is true when the version serves and nothing says it should not.
func (s Serving) Healthy() bool {
	return s.Present && s.Running && !s.Restarting && s.Health != "unhealthy"
}

// StepContext is what a step that runs in the service's own image needs to run where the service runs.
type StepContext struct {
	Image   string
	Network string
	// ExtraNetworks are joined besides Network.
	ExtraNetworks []string
	Volumes       []string
}

// Undo is how a version that was made to serve goes back, or becomes final. The activator returns it from Activate.
type Undo interface {
	// Revert puts the service back as it was before Activate, because a later step failed with cause. It returns the
	// final status of the deployment (StatusRolledBack when the previous version serves again, StatusRollbackFailed
	// when it could not be restored, StatusFailed when there was nothing to go back to) and the error to record. It
	// runs on a context that outlives the deployment's own.
	Revert(ctx context.Context, cause error) (status string, err error)
	// Commit is the `live` step: nothing to go back to any more, so the previous version is released (stopped), and the
	// versions beyond the ones the service keeps are removed. What it cannot do is only reported.
	Commit(ctx context.Context) error
}

// Failure is an error that says which status the deployment ends with. An activator returns one from Activate when it
// has already cleaned up and the outcome is not the default (failed: what served keeps serving).
type Failure struct {
	Status string
	Err    error
}

func (f *Failure) Error() string { return f.Err.Error() }
func (f *Failure) Unwrap() error { return f.Err }

// failure builds a Failure.
func failure(status string, format string, args ...any) *Failure {
	return &Failure{Status: status, Err: fmt.Errorf(format, args...)}
}

// Activator is what differs between the kinds of service: how a version is named, made available, made to serve,
// judged and put back. The engine calls the methods in this order for a deployment, and owns everything else (the
// record, the steps around, the queue, the gate, the events):
//
//	Resolve                         when the deployment is asked
//	Fetch                           step build
//	StepContext                     for the steps before_activate and after_activate
//	Activate                        step activate
//	Verify                          step verify
//	Undo.Commit  or  Undo.Revert    step live, or the way back from a failed verify or after_activate
type Activator interface {
	// Kind is the kind of service it deploys: "container", "static"...
	Kind() string

	// Resolve turns a request (a tag, a digest, a commit, a version, nothing) into the version to run, or says why no
	// version can be. Nothing is changed.
	Resolve(ctx context.Context, in Instance, req Request) (Resolution, error)

	// Fetch makes the version available on this server: a pull, a build, a check that it is still here. A failure
	// leaves what serves untouched.
	Fetch(ctx context.Context, r *Run) error

	// StepContext says where the steps that run in the service's own image run.
	StepContext(r *Run) StepContext

	// Activate makes the version serve and returns how to undo it. When it fails it has put everything back: the
	// error is a *Failure when the outcome is not plain failure (a rollback happened, or could not).
	Activate(ctx context.Context, r *Run) (Undo, error)

	// Verify watches the new version after it serves (soak, canary analysis) and fails when it is not fit to keep. It
	// reports whether there was anything to watch: false makes the step skipped.
	Verify(ctx context.Context, r *Run) (verified bool, err error)

	// Serving says what serves now and whether it is healthy.
	Serving(ctx context.Context, in Instance) (Serving, error)

	// Previous is the version a rollback goes to: the first of candidates (the versions that succeeded before, newest
	// first, the serving one left out) that can still be put back. "" when none can.
	Previous(ctx context.Context, in Instance, candidates []string) (string, error)

	// Promote is the version of from that a deployment of to runs: the same one, nothing rebuilt. It makes it
	// available to the instance to (the image is known to be on this server, the files are copied).
	Promote(ctx context.Context, from, to Instance) (Resolution, error)

	// Recover resolves a deployment found running at startup, and returns the status it ends with: the activator looks
	// at what really serves, and puts the service back in a state it can live with.
	Recover(ctx context.Context, d store.Deployment, in Instance) (status string, cause error)

	// Remove removes everything the instance made on this server (containers, version directories, state), for a
	// generated environment that goes away. Removing what is not there is not an error.
	Remove(ctx context.Context, in Instance) error
}

// Controller is implemented by an activator whose services can be started, stopped and restarted.
type Controller interface {
	Start(ctx context.Context, in Instance) error
	Stop(ctx context.Context, in Instance) error
	Restart(ctx context.Context, in Instance) error
}

// Enforcer is implemented by an activator that keeps a service the file stops (enabled: false) stopped.
type Enforcer interface {
	EnforceStopped(ctx context.Context, in Instance) error
}

// Sweeper is implemented by an activator that removes what a crashed deployment left behind.
type Sweeper interface {
	Sweep(ctx context.Context, in Instance) error
}

// Transferer is implemented by an activator whose versions can move between servers.
type Transferer interface {
	// Export streams the version as an archive. Only a version this server built or received can be exported.
	Export(ctx context.Context, in Instance, version string) (io.ReadCloser, error)
	// Import loads the archive in file as the version, after checking it holds exactly that version.
	Import(ctx context.Context, in Instance, version string, file io.ReadSeeker) error
}

// Run is one deployment under way, as its activator sees it.
type Run struct {
	ID string
	Instance
	Request Request
	// Resolution is what the request resolved to.
	Resolution Resolution
	Version    string
	// Previous is the version that served when the deployment reached its activation: "" when none is known.
	Previous string
	Trigger  string
	// Rollback is true for a deployment that puts back an earlier version.
	Rollback bool
	Inputs   Inputs
	// Workspace is the directory the source was read into, "" when the deployment has none.
	Workspace string
	// Detail is the kind-specific record kept with the deployment; the engine saves it when the deployment ends and
	// when SaveDetail is called.
	Detail Detail
	Log    Log

	e *Engine
	a Activator
	// produced names the images the steps of the deployment built, by step name.
	produced map[string]string
	// live is where the new containers of a container service listen (one, or one per replica), once they are up: what the
	// soak watches.
	live []target
	// visitors judges the new version by what its visitors get; nil when they do not judge it.
	visitors *visitorGate
	// rolloutSaved is when the roll out (Detail.Rollout) was last written: its progress is written at most every
	// rolloutEvery.
	rolloutSaved time.Time
}

// Inputs are what a service is given at a deployment: its variables, and the fingerprint of the secrets and connections
// they came from.
type Inputs struct {
	// Plain are the variables written in the file (env, env_file).
	Plain map[string]string
	// Used are the variables that come from the connections and databases the service uses.
	Used map[string]secrets.Value
	// Secrets are the declared secrets that have a value.
	Secrets map[string]secrets.Value
	// Hash is secrets.InputsHash of the above: when it differs from the hash now, the service is stale.
	Hash string
	// Connections are the connections the service uses.
	Connections []string
}

// Detail is the JSON kept in store.Deployment.Detail. The engine fills the common part; an activator the part of its
// kind.
type Detail struct {
	// Inputs is the hash of the secrets and connections the deployment was given (secrets.InputsHash).
	Inputs string `json:"inputs,omitempty"`
	// From is the environment a promotion came from.
	From string `json:"from,omitempty"`

	// Container.
	Image    string `json:"image,omitempty"`
	Digest   string `json:"digest,omitempty"`
	Built    bool   `json:"built,omitempty"`
	Strategy string `json:"strategy,omitempty"`
	// Follows is the tag the file named when an image update took the service past it: a deployment that names no
	// version keeps what serves while the file still names that tag.
	Follows string `json:"follows,omitempty"`
	// Container is the name of the container that serves after the deployment.
	Container string `json:"container,omitempty"`
	HostPort  int    `json:"host_port,omitempty"`
	// Rollout is how the version was put into service, written as it goes (see rollout.go).
	Rollout *apitypes.Rollout `json:"rollout,omitempty"`
}
