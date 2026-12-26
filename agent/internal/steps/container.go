package steps

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"path"
	"path/filepath"
	"strings"

	"github.com/0x2u/keelson/agent/internal/build"
	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
)

// LabelStepTimeout records on the container of a step how long it may run, so that an agent that restarts knows how long a
// step it finds still running may legitimately go on (see Sweep).
const LabelStepTimeout = "keelson.step.timeout"

// workspaceDir is where a step sees its workspace.
const workspaceDir = "/workspace"

// BuiltImage is the reference of the image that the step named step builds (`image: {build: Dockerfile}`) in the given
// deployment. The caller puts it in Request.Produced for the steps that `use` that step, and passes the step names to
// Cleanup when the deployment is over.
func BuiltImage(ref model.Ref, deployment, step string) string {
	sum := sha256.Sum256([]byte(step))
	tag := hex.EncodeToString(sum[:4])
	if deployment != "" {
		tag = deployment + "-" + tag
	}
	return "keelson-step/" + ref.Base() + ":" + tag
}

// Cleanup removes the images that the steps named steps built in the deployment. It reports nothing: an image that is
// already gone or cannot be removed (a container still uses it) is left for the image cleanup of the engine.
func (r *DockerRunner) Cleanup(ctx context.Context, ref model.Ref, deployment string, steps ...string) {
	for _, name := range steps {
		img := BuiltImage(ref, deployment, name)
		if err := r.eng.RemoveImage(ctx, img); err != nil && !docker.IsNotFound(err) {
			r.log.Warn("could not remove the image of a step", "image", img, "err", err)
		}
	}
}

// runContainer runs the step's command in a throwaway container. With a workspace it is mounted at /workspace, which is
// the working directory, and the container runs as the agent's user; without one the step runs in the service's own image
// as that image says, on the service's network and with its volumes.
func (r *DockerRunner) runContainer(ctx context.Context, req Request, o *output) error {
	run := req.Step.Run
	image, err := r.imageOf(ctx, req, o)
	if err != nil {
		return err
	}

	timeout := timeoutOf(req.Step)
	spec := docker.ContainerSpec{
		Name:          fmt.Sprintf("%s-step-%s-%d", req.Ref.Base(), req.Deployment, r.seq.Add(1)),
		Image:         image,
		Labels:        req.Ref.Labels(model.RoleStep),
		Cmd:           run.Command,
		Binds:         append([]string(nil), req.Volumes...),
		NetworkMode:   req.Network,
		ExtraNetworks: req.ExtraNetworks,
		RestartPolicy: "no",
		Memory:        memoryOf(req.Step),
		NanoCPUs:      int64(cpusOf(req.Step) * 1e9),
	}
	spec.Labels[model.LabelDeployment] = req.Deployment
	spec.Labels[LabelStepTimeout] = timeout.String()

	base := map[string]string{}
	if req.Workspace != "" {
		ws, err := filepath.Abs(req.Workspace)
		if err != nil {
			return err
		}
		spec.Binds = append(spec.Binds, ws+":"+workspaceDir)
		spec.User = r.user
		spec.WorkingDir = workspaceDir
		if dir := path.Clean(run.Dir); run.Dir != "" && dir != "." {
			spec.WorkingDir += "/" + dir
		}
		base["HOME"], base["CI"] = "/tmp", "true"
	} else if run.Dir != "" {
		return errors.New("`dir` is a directory of the workspace: this step has no workspace")
	}
	spec.Env = environ(base, run.Env, req.Env, identity(req))

	if len(run.Command) > 0 {
		o.note("running %s", strings.Join(run.Command, " "))
	}
	code, err := docker.RunThrowaway(ctx, r.eng, r.log, spec, o.line)
	switch {
	case err != nil:
		return err
	case code != 0:
		return fmt.Errorf("exit code %d", code)
	}
	return nil
}

// imageOf is the image the step runs in, pulled or built when it is not on this server yet.
func (r *DockerRunner) imageOf(ctx context.Context, req Request, o *output) (string, error) {
	run := req.Step.Run
	switch {
	case run.Use != "":
		img, ok := req.Produced[run.Use]
		if !ok {
			return "", fmt.Errorf("the image of step %s was not built in this run", run.Use)
		}
		return img, nil
	case run.Image.Build != "":
		return r.buildImage(ctx, req, o)
	case run.Image.Name != "":
		return r.pull(ctx, run.Image.Name, o)
	case req.Image != "":
		return req.Image, nil
	}
	return "", errors.New("the step has no image: it needs an image, a use, or the image of its service")
}

// pull fetches an image given as "repository:tag" (latest without a tag) or "repository@sha256:digest" and returns the
// reference to run it by.
func (r *DockerRunner) pull(ctx context.Context, image string, o *output) (string, error) {
	repo, ref, sep := splitImage(image)
	var auth string
	if r.regs != nil {
		var err error
		if auth, err = r.regs.Auth(ctx, repo); err != nil {
			return "", err
		}
	}
	o.note("pulling %s", image)
	if err := r.eng.Pull(ctx, repo, ref, auth, func(line string) { o.note("%s", line) }); err != nil {
		return "", fmt.Errorf("pull %s: %w", image, err)
	}
	return repo + sep + ref, nil
}

// splitImage cuts "repo:tag" at the tag, which comes after the last colon that is not part of a registry port, and
// "repo@digest" at the @. Without either the tag is latest.
func splitImage(image string) (repo, ref, sep string) {
	if i := strings.Index(image, "@"); i >= 0 {
		return image[:i], image[i+1:], "@"
	}
	if i := strings.LastIndex(image, ":"); i >= 0 && i > strings.LastIndex(image, "/") {
		return image[:i], image[i+1:], ":"
	}
	return image, "latest", ":"
}

// buildImage builds the image of a step from the workspace, with the Dockerfile the step names, in the queue of the
// builds of this server.
func (r *DockerRunner) buildImage(ctx context.Context, req Request, o *output) (string, error) {
	dockerfile := path.Clean(req.Step.Run.Image.Build)
	switch {
	case r.builder == nil:
		return "", errors.New("this agent cannot build images")
	case req.Workspace == "":
		return "", errors.New("an image is built from the workspace: this step has none")
	case path.IsAbs(dockerfile) || dockerfile == ".." || strings.HasPrefix(dockerfile, "../"):
		return "", fmt.Errorf("the Dockerfile %s is not in the workspace", req.Step.Run.Image.Build)
	}
	if n := r.builder.QueueLength(); n > 0 {
		o.note("waiting for a build slot: %d build(s) wait", n)
	}
	release, err := r.builder.Acquire(ctx)
	if err != nil {
		return "", err
	}
	defer release()

	labels := req.Ref.Labels(model.RoleStep)
	labels[model.LabelDeployment] = req.Deployment
	tag := BuiltImage(req.Ref, req.Deployment, req.Step.Name)
	err = r.builder.BuildDir(ctx, build.DirRequest{
		Tag: tag, Dir: req.Workspace, Dockerfile: dockerfile, Labels: labels,
		MemoryBytes: memoryOf(req.Step), CPUs: cpusOf(req.Step),
	}, func(_, msg string) { o.line(msg) })
	if err != nil {
		return "", err
	}
	return tag, nil
}
