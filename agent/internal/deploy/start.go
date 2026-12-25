package deploy

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

// instance finds the service of an environment that runs on this server: one the files declare, or one of a generated
// environment the store keeps (a preview).
func (e *Engine) instance(ctx context.Context, ref model.Ref) (Instance, error) {
	cfg := e.config()
	for _, p := range cfg.Projects {
		if p.Name != ref.Project {
			continue
		}
		var env *model.Env
		if _, isPreview := model.ParsePreviewEnv(ref.Env); isPreview {
			row, err := e.st.GetEnvironment(ctx, ref.Project, ref.Env)
			if err != nil {
				break
			}
			if env, err = p.Instantiate(row.Template, mustPR(ref.Env)); err != nil {
				break
			}
		} else if env, _ = p.Effective(ref.Env); env == nil || env.Generated {
			break
		}
		for _, in := range cfg.EnvInstances(p, env) {
			if in.Ref == ref {
				return Instance{Instance: in, Server: cfg.Server}, nil
			}
		}
		// A service another server runs and this one builds (build.on): its deployments build and stop here.
		for _, in := range cfg.BuildEnvInstances(p, env) {
			if in.Ref == ref {
				return Instance{Instance: in, Server: cfg.Server}, nil
			}
		}
	}
	return Instance{}, fmt.Errorf("%w: %s", ErrUnknownService, ref)
}

func mustPR(env string) int {
	n, _ := model.ParsePreviewEnv(env)
	return n
}

// activator returns the activator of the instance's kind.
func (e *Engine) activator(in Instance) (Activator, error) {
	a := e.activators[in.Service.Kind]
	if a == nil {
		return nil, fmt.Errorf("%w: %s", ErrNoKind, in.Service.Kind)
	}
	return a, nil
}

// gated says a deployment of the instance waits for an approval.
func gated(in Instance) bool {
	return in.Env.Gate == "manual" || in.Common().Gate == "manual"
}

// Deploy asks for a deployment of a service. It returns once the deployment is recorded: id is its identifier and done
// closes when it has reached its final status. The deployment runs in the background, independent of the caller's
// context: a dropped HTTP connection must not abort a half-finished swap. It runs at once when nothing else of the
// service runs, waits for its turn otherwise, and waits for an approval first when the service or its environment has a
// manual gate.
func (e *Engine) Deploy(ctx context.Context, ref model.Ref, req Request) (id string, done <-chan struct{}, err error) {
	in, err := e.instance(ctx, ref)
	if err != nil {
		return "", nil, err
	}
	return e.start(ctx, in, req, nil, Detail{})
}

// start records and queues a deployment. res is the resolution when the caller already has it (a promotion, a rollback).
func (e *Engine) start(ctx context.Context, in Instance, req Request, res *Resolution, detail Detail) (string, <-chan struct{}, error) {
	if e.stopping.Load() {
		return "", nil, ErrShuttingDown
	}
	if !in.Enabled() {
		return "", nil, &StoppedError{Ref: in.Ref}
	}
	if in.BuildOnly && req.SHA == "" {
		return "", nil, fmt.Errorf("%w: %s is run by another server, so only a commit can be deployed here (it is built and handed over)", ErrBuildOnly, in.Ref)
	}
	if ct := in.Container(); ct != nil && !in.BuildOnly && req.SHA != "" && ct.Build != nil && ct.Build.On != "" && !e.config().Server.IsNamed(ct.Build.On) {
		return "", nil, fmt.Errorf("%w: %s is built on %s (build.on): that server builds the commit and hands the image over, then a version is deployed here; remove build.on from the file to build on this server", ErrBuiltElsewhere, in.Ref, ct.Build.On)
	}
	if err := checkSource(in, req); err != nil {
		return "", nil, err
	}
	a, err := e.activator(in)
	if err != nil {
		return "", nil, err
	}
	if res == nil {
		r, err := a.Resolve(ctx, in, req)
		if err != nil {
			return "", nil, err
		}
		res = &r
	}
	if res.Build && e.o.Builder == nil {
		return "", nil, ErrNoBuild
	}
	if req.Trigger == "" {
		req.Trigger = "api"
	}
	if ct := in.Container(); ct != nil && fromRegistry(in) {
		if detail.Follows, err = e.follows(ctx, in, req); err != nil {
			return "", nil, err
		}
	}
	raw, err := json.Marshal(detail)
	if err != nil {
		return "", nil, err
	}
	dep := store.Deployment{
		ID: store.NewID(), Ref: in.Ref, Kind: in.Service.Kind, Version: res.Version,
		Trigger: req.Trigger, Actor: req.Actor, ChangeID: req.ChangeID, CommitSHA: req.SHA, Branch: req.Branch,
		Detail: raw, CreatedAt: e.now(), CommittedAt: req.CommittedAt,
	}
	if err := e.st.CreateDeployment(ctx, dep); err != nil {
		return "", nil, err
	}
	done := make(chan struct{})
	e.mu.Lock()
	e.waiters[dep.ID] = done
	e.requests[dep.ID] = queued{req: req, res: *res}
	e.mu.Unlock()
	e.publish(apitypes.EventDeploymentCreated, dep)

	if gated(in) && !in.BuildOnly && req.Trigger != TriggerRollback {
		if err := e.st.RequestApproval(ctx, dep.ID, e.now()); err != nil {
			e.finishCancelled(dep.ID, "the approval could not be requested: "+err.Error())
			return "", nil, err
		}
		e.event(dep.ID, "info", "waiting for an approval")
		e.publishMoved(dep.ID)
		e.emitPendingApproval(in, dep)
		return dep.ID, done, nil
	}
	enqueue := e.enqueue
	if req.Trigger == TriggerImageUpdate {
		enqueue = e.enqueueIdle
	}
	if err := enqueue(in, dep.ID); err != nil {
		e.finishCancelled(dep.ID, err.Error())
		return "", nil, err
	}
	return dep.ID, done, nil
}

// Rollback puts back the most recent version that succeeded before and is not the one that serves: a full deployment
// of it, like any other, that skips the manual gate (it goes back to something that already passed it).
func (e *Engine) Rollback(ctx context.Context, ref model.Ref, actor string) (id string, done <-chan struct{}, err error) {
	in, err := e.instance(ctx, ref)
	if err != nil {
		return "", nil, err
	}
	if in.BuildOnly {
		return "", nil, buildOnly(in, "rolled back")
	}
	a, err := e.activator(in)
	if err != nil {
		return "", nil, err
	}
	sv, err := a.Serving(ctx, in)
	if err != nil {
		return "", nil, err
	}
	past, err := e.st.Succeeded(ctx, ref, 50)
	if err != nil {
		return "", nil, err
	}
	var candidates []string
	if fromRegistry(in) {
		if candidates, err = e.imageTargets(ctx, ref, sv.Version, past); err != nil {
			return "", nil, err
		}
	} else {
		for _, p := range past {
			if p.Version != sv.Version && !slices.Contains(candidates, p.Version) {
				candidates = append(candidates, p.Version)
			}
		}
	}
	version, err := a.Previous(ctx, in, candidates)
	if err != nil {
		return "", nil, err
	}
	if version == "" {
		return "", nil, ErrNoRollbackTarget
	}
	return e.start(ctx, in, Request{Version: version, Trigger: TriggerRollback, Actor: actor}, nil, Detail{})
}

// follows is Detail.Follows of a deployment that is asked for (see Resolve).
func (e *Engine) follows(ctx context.Context, in Instance, req Request) (string, error) {
	switch {
	case req.Trigger == TriggerImageUpdate || req.Trigger == TriggerRollback || req.Trigger == TriggerRetry:
	// Somebody chose a version: the file's tag is taken again the next time none is named.
	case req.Trigger == TriggerPromotion || req.Version != "" || req.Tag != "" || req.Digest != "" || req.SHA != "":
		return "", nil
	}
	s, err := e.served(ctx, in.Ref)
	if errors.Is(err, store.ErrNotFound) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	if _, fileTag := repository(in); req.Trigger == TriggerImageUpdate && s.tag == fileTag {
		return fileTag, nil
	}
	return s.detail.Follows, nil
}

// imageTargets are the versions a rollback of an image pulled from a registry may go to, the newest first. A tag can be
// moved: once the history shows that one named two images (or what serves was deployed by digest), a version is asked
// for by the digest it ran as, so that going back is going back.
func (e *Engine) imageTargets(ctx context.Context, ref model.Ref, serving string, past []store.Deployment) ([]string, error) {
	var servingDigest string
	switch s, err := e.served(ctx, ref); {
	case err == nil && s.state.Version == serving && !s.detail.Built:
		servingDigest = s.digest
	case err != nil && !errors.Is(err, store.ErrNotFound):
		return nil, err
	}
	digests, moved := map[string]string{}, map[string]bool{}
	note := func(version, digest string) {
		if digest == "" {
			return
		}
		name, _, _ := strings.Cut(version, "@")
		if d, ok := digests[name]; ok && d != digest {
			moved[name] = true
		}
		digests[name] = digest
	}
	note(serving, servingDigest)
	for _, p := range past {
		note(p.Version, deploymentDigest(p))
	}
	exact := func(version, digest string) string {
		if digest == "" || strings.Contains(version, "@") || imageTag(version) == "" {
			return version
		}
		return version + "@" + digest
	}
	pinned := strings.Contains(serving, "@") && imageTag(serving) != ""
	var out []string
	for _, p := range past {
		digest, version := deploymentDigest(p), p.Version
		same := version == serving && (digest == "" || servingDigest == "" || digest == servingDigest)
		if same || exact(version, digest) == exact(serving, servingDigest) {
			continue
		}
		if name, _, _ := strings.Cut(version, "@"); pinned || moved[name] {
			version = exact(version, digest)
		}
		if !slices.Contains(out, version) {
			out = append(out, version)
		}
	}
	return out, nil
}

// Promote deploys what serves in the environment of from to the environment toEnv of the same service, with the same
// version and nothing rebuilt. The target environment's own gate, steps and strategy apply.
func (e *Engine) Promote(ctx context.Context, from model.Ref, toEnv, actor string) (id string, done <-chan struct{}, err error) {
	src, err := e.instance(ctx, from)
	if err != nil {
		return "", nil, err
	}
	to, err := e.instance(ctx, model.Of(from.Project, from.Service, toEnv))
	if err != nil {
		return "", nil, err
	}
	if src.BuildOnly || to.BuildOnly {
		return "", nil, buildOnly(src, "promoted")
	}
	if from.Env == to.Ref.Env {
		return "", nil, fmt.Errorf("%w: %s is already in %s", ErrInvalidTarget, from, toEnv)
	}
	if src.Service.Kind != to.Service.Kind {
		return "", nil, fmt.Errorf("%w: %s is a %s service and %s a %s one", ErrInvalidTarget, from, src.Service.Kind, to.Ref, to.Service.Kind)
	}
	a, err := e.activator(to)
	if err != nil {
		return "", nil, err
	}
	res, err := a.Promote(ctx, src, to)
	if err != nil {
		return "", nil, err
	}
	return e.start(ctx, to, Request{Trigger: TriggerPromotion, Actor: actor}, &res, Detail{From: from.Env})
}

// Retry deploys again what a deployment that has ended asked for.
func (e *Engine) Retry(ctx context.Context, id, actor string) (newID string, done <-chan struct{}, err error) {
	dep, err := e.st.GetDeployment(ctx, id)
	if err != nil {
		return "", nil, err
	}
	if !store.Final(dep.Status) {
		return "", nil, fmt.Errorf("%w: it is %s", ErrNotFinished, dep.Status)
	}
	in, err := e.instance(ctx, dep.Ref)
	if err != nil {
		return "", nil, err
	}
	return e.start(ctx, in, Request{
		Version: dep.Version, Trigger: TriggerRetry, Actor: actor, ChangeID: dep.ChangeID, Branch: dep.Branch, CommittedAt: dep.CommittedAt,
	}, nil, Detail{})
}

// isUnknown reports whether err says a service is not configured here.
func isUnknown(err error) bool { return errors.Is(err, ErrUnknownService) }
