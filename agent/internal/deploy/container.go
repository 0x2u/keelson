package deploy

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strings"

	"github.com/0x2u/keelson/agent/internal/build"
	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/secrets"
	"github.com/0x2u/keelson/agent/internal/store"
)

var (
	tagPattern    = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$`)
	digestPattern = regexp.MustCompile(`^sha256:[a-f0-9]{64}$`)
)

// buildDatabaseArg is the build argument set to "1" when the service's build block says `database: true` and nothing
// has been deployed yet: the database is still the empty one the agent created, so the Dockerfile may create its
// tables. After the first success it is gone, and the steps before the activation migrate, after the backup.
const buildDatabaseArg = "KEELSON_BUILD_DATABASE"

// containerActivator deploys the services of kind container: Docker containers kept running, replaced blue/green behind
// the proxy (strategy switch) or in place (strategy replace).
type containerActivator struct{ e *Engine }

func newContainerActivator(e *Engine) *containerActivator { return &containerActivator{e: e} }

func (c *containerActivator) Kind() string { return "container" }

// repository is the repository the images of the service live in, and the tag its file names (the one deployed when
// none is asked for). A service that only builds has no repository in its file: its images are named after it.
func repository(in Instance) (repo, defaultTag string) {
	ct := in.Container()
	if ct.Image == "" {
		return "keelson-local/" + in.Ref.Base(), ""
	}
	return splitImage(ct.Image)
}

// Resolve turns a request into the image reference to run: repo:tag for a tag, repo@digest for a digest, repo:sha for a
// commit to build, a complete version as it is. With nothing, the tag the file's image names.
func (c *containerActivator) Resolve(ctx context.Context, in Instance, req Request) (Resolution, error) {
	ct := in.Container()
	repo, defTag := repository(in)
	asked := 0
	for _, s := range []string{req.Version, req.Tag, req.Digest, req.SHA} {
		if s != "" {
			asked++
		}
	}
	if asked > 1 {
		return Resolution{}, fmt.Errorf("%w: give one of version, tag, digest or sha", ErrInvalidTarget)
	}
	var res Resolution
	switch {
	case req.Version != "":
		r, tagOrDigest := splitImage(req.Version)
		tag := imageTag(req.Version)
		if r != repo || !validTagOrDigest(tagOrDigest) || (tag != "" && !tagPattern.MatchString(tag)) {
			return Resolution{}, fmt.Errorf("%w: %q is not a version of %s", ErrInvalidTarget, req.Version, repo)
		}
		res.Version = req.Version
	case req.Tag != "":
		if !tagPattern.MatchString(req.Tag) {
			return Resolution{}, fmt.Errorf("%w: %q is not a tag", ErrInvalidTarget, req.Tag)
		}
		res.Version = repo + ":" + req.Tag
	case req.Digest != "":
		if !digestPattern.MatchString(req.Digest) {
			return Resolution{}, fmt.Errorf("%w: %q is not a sha256 digest", ErrInvalidTarget, req.Digest)
		}
		res.Version = repo + "@" + req.Digest
	case req.SHA != "":
		if ct.Build == nil || c.e.o.Builder == nil {
			return Resolution{}, ErrNoBuild
		}
		if !build.ValidSHA(req.SHA) {
			return Resolution{}, fmt.Errorf("%w: %q is not a full commit hash", ErrInvalidTarget, req.SHA)
		}
		res.Version, res.Build = repo+":"+req.SHA, true
		breq, err := c.buildRequest(ctx, in, req, "")
		if err != nil {
			return Resolution{}, err
		}
		if err := c.e.o.Builder.Validate(breq); err != nil {
			return Resolution{}, err
		}
		return res, nil
	case defTag != "":
		res.Version = repo + ":" + defTag
		// An image update took the service to a later tag than the file's: a deployment that names no version must not
		// take it back. A tag changed in the file since wins.
		if ct.Build == nil {
			s, err := c.e.served(ctx, in.Ref)
			switch {
			case err != nil && !errors.Is(err, store.ErrNotFound):
				return Resolution{}, err
			case err == nil && s.detail.Follows == defTag && s.tag != defTag && s.repo == repo:
				res.Version = s.state.Version
			}
		}
	default:
		return Resolution{}, fmt.Errorf("%w: name a tag, a digest or a commit to build: the file's image has no tag", ErrInvalidTarget)
	}

	// A tag this server built itself exists nowhere else: deploying it again (an older build, the one before a bad
	// release) must use the local image, not ask a registry that has never heard of it.
	local, err := c.e.st.BuiltHere(ctx, in.Ref, res.Version)
	if err != nil {
		return Resolution{}, err
	}
	if !local && ct.Build != nil && req.Digest == "" {
		// A service with a build block gets its images from this server: a tag it never built is not in any registry the
		// operator controls, and names such as `keelson-local/<service>` exist on Docker Hub for anyone to register, so
		// pulling one would run a stranger's image. An image already on the engine is used as it is, without a pull.
		if _, err := c.e.eng.ImageRepoDigests(ctx, res.Version); err != nil {
			if !docker.IsNotFound(err) {
				return Resolution{}, fmt.Errorf("look for the local image %s: %w", res.Version, err)
			}
			return Resolution{}, fmt.Errorf("%w: %s is not on this server and %s has a build block, so it never pulls a tag it did not build: deploy a commit to build, or remove the build block to deploy a registry image", ErrNoVersion, res.Version, in.Ref)
		}
		local = true
	}
	res.Local = local
	return res, nil
}

func validTagOrDigest(s string) bool {
	return tagPattern.MatchString(s) || digestPattern.MatchString(s)
}

// buildRequest is the build of a commit of the service. network is the one the build runs on ("" for the engine's
// default); the arguments are the file's, under the variables stored for builds of the service.
func (c *containerActivator) buildRequest(ctx context.Context, in Instance, req Request, workspace string) (build.Request, error) {
	ct := in.Container()
	repo, _ := repository(in)
	args := maps.Clone(ct.Build.Args)
	if args == nil {
		args = map[string]string{}
	}
	if c.e.o.Secrets != nil {
		vars, err := c.e.o.Secrets.Values(secrets.BuildScope(in.Ref))
		if err != nil {
			return build.Request{}, fmt.Errorf("read build variables: %w", err)
		}
		for n, v := range vars {
			if _, set := args[n]; !set {
				args[n] = v.Reveal()
			}
		}
	}
	network := ct.Build.Network
	if ct.Build.Database {
		past, err := c.e.st.Succeeded(ctx, in.Ref, 1)
		if err != nil {
			return build.Request{}, fmt.Errorf("read the deployments of %s: %w", in.Ref, err)
		}
		if len(past) == 0 {
			args[buildDatabaseArg] = "1"
		}
		if network == "" {
			network = c.databaseNetwork(in, true)
		}
	}
	breq := build.Request{Image: repo, SHA: req.SHA, Config: ct.Build, Source: req.Source, Args: args, Port: containerPort(ct), HealthPath: httpHealthPath(ct), Network: network}
	switch {
	case workspace != "":
		breq.Dir = workspace
	case req.Source.URL == "":
		if in.Project.Source == nil || in.Project.Source.Dir == "" {
			return build.Request{}, fmt.Errorf("%w: the request names no source, and the project has no source.dir", ErrNoBuild)
		}
		breq.Dir = in.Project.Source.Dir
	}
	return breq, nil
}

// databaseNetwork is the network a container, or a build, of the service reaches its databases on: the platform's, when
// the service uses a database and can join networks (not the host's network: it reaches the database on loopback).
func (c *containerActivator) databaseNetwork(in Instance, forBuild bool) string {
	ct := in.Container()
	if c.e.o.Databases == nil {
		return ""
	}
	if ct.Run != nil && ct.Run.Network == "host" {
		if forBuild {
			return model.BuildNetworkHost
		}
		return ""
	}
	for _, u := range uses(in) {
		if u.Database == "" {
			continue
		}
		if n := c.e.o.Databases.Network(model.Of(in.Ref.Project, u.Database, in.Ref.Env)); n != "" {
			return n
		}
	}
	return ""
}

// StepContext: the steps that run in the service's own image run in its version, on its network, with its volumes.
func (c *containerActivator) StepContext(r *Run) StepContext {
	ct := r.Container()
	sc := StepContext{Image: r.Version}
	if ct.Run != nil {
		sc.Network = ct.Run.Network
		sc.Volumes = bindsOf(r.Ref, ct.Run.Volumes)
	}
	return sc
}

// Serving says what serves: the container the state names, else the one named after the service (a container that was
// there before the agent managed it, which a first deployment replaces).
func (c *containerActivator) Serving(ctx context.Context, in Instance) (Serving, error) {
	st, err := c.e.st.GetServiceState(ctx, in.Ref)
	name := in.Ref.Base()
	switch {
	case err == nil:
		name = st.Container
	case !errors.Is(err, store.ErrNotFound):
		return Serving{}, err
	}
	sv := Serving{Container: name}
	if len(st.Others) == 0 {
		det, err := c.e.eng.Inspect(ctx, name)
		if docker.IsNotFound(err) {
			return sv, nil
		}
		if err != nil {
			return Serving{}, err
		}
		sv = servingIn(det, name, st.HostPort)
	} else {
		best := len(replicaRank)
		for _, r := range st.Replicas() {
			det, err := c.e.eng.Inspect(ctx, r.Container)
			if err != nil && !docker.IsNotFound(err) {
				return Serving{}, err
			}
			if err != nil {
				det = nil
			}
			rep := c.e.replicaOf(r.Container, det)
			reps := append(sv.Replicas, rep)
			if rank := slices.Index(replicaRank, rep.State); det != nil && rank < best {
				best, sv = rank, servingIn(det, r.Container, r.HostPort)
				if rep.State == ReplicaFailing {
					sv.Health = "unhealthy" // its image may have no health check: the probe of the file says so
				}
			}
			sv.Replicas = reps
		}
		if !sv.Present {
			return sv, nil
		}
	}
	if st.Version != "" {
		sv.Version = st.Version
	}
	return sv, nil
}

// replicaRank orders the replicas of a service from the one that serves best.
var replicaRank = []ReplicaState{ReplicaServing, ReplicaFailing, ReplicaRestarting, ReplicaStopped, ReplicaGone}

// servingIn is what a container says of the version it serves.
func servingIn(det *docker.Detail, name string, port int) Serving {
	return Serving{
		Version: det.Image, Present: true, Running: det.State.Running, Restarting: det.State.Restarting,
		Health: det.State.Health, ExitCode: det.State.ExitCode, Container: name, HostPort: port,
	}
}

// Previous is the first candidate that can still be run: a version this server built is only usable while its image is
// still here (older images are removed after keep_images deployments); a pulled one comes back from its registry.
func (c *containerActivator) Previous(ctx context.Context, in Instance, candidates []string) (string, error) {
	for _, v := range candidates {
		local, err := c.e.st.BuiltHere(ctx, in.Ref, v)
		if err != nil {
			return "", err
		}
		if local {
			if _, err := c.e.eng.ImageRepoDigests(ctx, v); err != nil {
				if docker.IsNotFound(err) {
					continue
				}
				return "", err
			}
		}
		return v, nil
	}
	return "", nil
}

// Promote runs in the target environment the image that serves in the source one: by digest when the engine knows one
// (what the registry holds under the tag may move), else the reference as it is. An image built here is recorded for the
// target too, so that it is not pulled.
func (c *containerActivator) Promote(ctx context.Context, from, to Instance) (Resolution, error) {
	sv, err := c.Serving(ctx, from)
	if err != nil {
		return Resolution{}, err
	}
	if !sv.Present || sv.Version == "" {
		return Resolution{}, fmt.Errorf("%w: nothing serves in %s: there is nothing to promote", ErrInvalidTarget, from.Ref)
	}
	fromRepo, _ := repository(from)
	toRepo, _ := repository(to)
	version := sv.Version
	built, err := c.e.st.BuiltHere(ctx, from.Ref, version)
	if err != nil {
		return Resolution{}, err
	}
	if !built {
		if digest := c.servingDigest(ctx, fromRepo, sv.Container); digest != "" {
			version = fromRepo + "@" + digest
		}
	}
	if fromRepo != toRepo {
		// Another repository holds the same image under its digest only when both are the same registry's: say it, do not
		// guess.
		_, tagOrDigest := splitImage(version)
		if !digestPattern.MatchString(tagOrDigest) {
			return Resolution{}, fmt.Errorf("%w: %s and %s use different images (%s, %s) and the serving version has no digest to run in both", ErrInvalidTarget, from.Ref, to.Ref, fromRepo, toRepo)
		}
		version = toRepo + "@" + tagOrDigest
	}
	if built {
		if err := c.e.st.RecordVersion(ctx, to.Ref, version, store.OriginBuilt, c.e.now()); err != nil {
			return Resolution{}, err
		}
		return Resolution{Version: version, Local: true}, nil
	}
	return Resolution{Version: version}, nil
}

// servingDigest is the digest of the repository the container's image is known by, "" when it has none. A failure is not
// worth failing a promotion for: it then promotes the reference.
func (c *containerActivator) servingDigest(ctx context.Context, repo, container string) string {
	det, err := c.e.eng.Inspect(ctx, container)
	if err != nil || det.ImageID == "" {
		return ""
	}
	digests, err := c.e.eng.ImageRepoDigests(ctx, det.ImageID)
	if err != nil {
		return ""
	}
	for _, rd := range digests {
		if r, digest, ok := strings.Cut(rd, "@"); ok && r == repo {
			return digest
		}
	}
	return ""
}

// containerPort is the port the service listens on inside its container, 0 when it names none.
func containerPort(ct *model.Container) int {
	if ct.Run == nil {
		return 0
	}
	return ct.Run.Port.Container
}

// httpHealthPath is the path an HTTP health probe requests, "" for any other probe: the image a preset generates checks
// it with its HEALTHCHECK.
func httpHealthPath(ct *model.Container) string {
	if p := ct.Run.HealthSpec().Probe(); p.Kind == model.ProbeHTTP {
		return p.Path
	}
	return ""
}
