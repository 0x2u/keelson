package deploy

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"github.com/0x2u/keelson/agent/internal/build"
	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

// A generated environment is the instance of an environment template (per: pull_request) for one pull request: pr-<n>,
// made of the services of the template that can run for a pull request, with nothing of production in them (see
// model.Project.Instantiate). It is not in the files but in the store, is deployed like any environment, and goes away
// with its pull request, at the end of its ttl, or when newer instances push it out (max).

// sweepEvery is how often the sweeper looks for generated environments to remove.
const sweepEvery = time.Minute

// Errors of the generated environments.
var (
	// ErrNoPreview: the project has no such template, or nothing of it runs on this server.
	ErrNoPreview = errors.New("no environment of the project generates previews that run on this server")
	// ErrInvalidPR: not a pull request number.
	ErrInvalidPR = errors.New("invalid pull request number")
)

// PreviewResult is what asking for a generated environment started.
type PreviewResult struct {
	// DeploymentIDs are the deployments started, one per service of the environment, in the order of the services.
	DeploymentIDs []string `json:"deployment_ids"`
	// Env is the name of the environment (pr-12), URL where it is served ("" when it has no route).
	Env string `json:"env"`
	URL string `json:"url,omitempty"`
	// Evicted are the environments removed to stay within the template's max, the first to go first.
	Evicted []string `json:"evicted,omitempty"`
	// Done close when the matching deployment ended.
	Done []<-chan struct{} `json:"-"`
}

// PreviewRemoval is what the engine tells about a generated environment it removed on its own (the sweeper, an
// eviction): the agent records it in its audit log.
type PreviewRemoval struct {
	Project string
	Env     string
	// Action is "preview.expire", "preview.evict" or "preview.remove"; Detail says why, in a sentence.
	Action string
	Detail string
}

// previewState is what the engine keeps about generated environments.
type previewState struct {
	// mu serializes the creation, the removal and the sweeping of environments: the room made for a new one must not be
	// taken by another at the same time.
	mu sync.Mutex
	// onRemoval is told about each removal the engine decided itself.
	onRemoval atomic.Pointer[func(PreviewRemoval)]
}

// OnPreviewRemoval sets what is told about the generated environments the engine removes by itself.
func (e *Engine) OnPreviewRemoval(fn func(PreviewRemoval)) { e.px.pv.onRemoval.Store(&fn) }

// instancesOf lists the services of an environment that run on this server.
func instancesOf(cfg *model.Config, p *model.Project, env *model.Env) []Instance {
	var out []Instance
	for _, in := range cfg.EnvInstances(p, env) {
		out = append(out, Instance{Instance: in, Server: cfg.Server})
	}
	return out
}

// firstHost is the host the first route of the environment answers for, "" when it has none.
func firstHost(env *model.Env) string {
	for _, r := range env.Routes {
		if hosts := r.AllHosts(); len(hosts) > 0 {
			return hosts[0]
		}
	}
	return ""
}

// requestVersion is what a request asks for, as the environment records it.
func requestVersion(req Request) string {
	for _, v := range []string{req.Version, req.Tag, req.Digest, req.SHA} {
		if v != "" {
			return v
		}
	}
	return ""
}

// PutPreview creates the environment of pull request pr from the template, or deploys it again, and starts one
// deployment per service of it with the request (the same tag, commit or version for each; see previewRequest). It returns once they are under
// way; Done closes when each ended. Creating an environment beyond the template's max first removes the first to go
// of the others; when none can be removed (they are being deployed) it is refused as busy. An environment whose first
// deployment fails is removed again: nothing was ever served.
func (e *Engine) PutPreview(ctx context.Context, project, template string, pr int, req Request) (PreviewResult, error) {
	if e.stopping.Load() {
		return PreviewResult{}, ErrShuttingDown
	}
	if !model.ValidPreviewNumber(pr) {
		return PreviewResult{}, ErrInvalidPR
	}
	cfg := e.config()
	p := projectOf(cfg, project)
	if p == nil {
		return PreviewResult{}, fmt.Errorf("%w: project %s is not configured", ErrNoPreview, project)
	}
	env, err := p.Instantiate(template, pr)
	if err != nil {
		return PreviewResult{}, fmt.Errorf("%w: %v", ErrNoPreview, err)
	}
	instances := instancesOf(cfg, p, env)
	if len(instances) == 0 {
		return PreviewResult{}, fmt.Errorf("%w: nothing of %s runs here", ErrNoPreview, template)
	}
	var deployable []Instance
	for _, in := range instances {
		if in.Enabled() {
			deployable = append(deployable, in)
		}
	}
	if len(deployable) == 0 {
		return PreviewResult{}, &StoppedError{Ref: instances[0].Ref}
	}

	e.px.pv.mu.Lock()
	defer e.px.pv.mu.Unlock()

	res := PreviewResult{Env: env.Name}
	if host := firstHost(env); host != "" {
		res.URL = "https://" + host
	}
	_, err = e.st.GetEnvironment(ctx, project, env.Name)
	isNew := errors.Is(err, store.ErrNotFound)
	if err != nil && !isNew {
		return res, err
	}
	if isNew {
		if res.Evicted, err = e.makeRoom(ctx, project, template, env.PreviewMax(), env.Name); err != nil {
			return res, err
		}
	}

	// The row exists before the deployments: they find their instance through it, and the proxy routes are built from it.
	now := e.now()
	row := store.Environment{
		Project: project, Name: env.Name, Template: template, Key: strconv.Itoa(pr), Domain: firstHost(env),
		Version: requestVersion(req), ExpiresAt: now.Add(env.PreviewTTL()),
	}
	created, err := e.st.UpsertEnvironment(ctx, row, now)
	if err != nil {
		return res, err
	}
	req.Trigger = TriggerPreview
	if req.ChangeID == "" {
		req.ChangeID = req.SHA
	}
	if req.ChangeID == "" {
		req.ChangeID = store.NewID()
	}
	for _, in := range deployable {
		id, done, err := e.Deploy(ctx, in.Ref, previewRequest(in, req))
		if err != nil {
			if created && len(res.DeploymentIDs) == 0 {
				if derr := e.st.DeleteEnvironment(context.WithoutCancel(ctx), project, env.Name); derr != nil {
					e.log.Error("forget a generated environment that could not start", "env", env.Name, "err", derr)
				}
			}
			return res, fmt.Errorf("%s: %w", in.Ref, err)
		}
		res.DeploymentIDs = append(res.DeploymentIDs, id)
		res.Done = append(res.Done, done)
	}
	row.DeploymentID = res.DeploymentIDs[len(res.DeploymentIDs)-1]
	if _, err := e.st.UpsertEnvironment(ctx, row, now); err != nil {
		e.log.Error("record the deployment of a generated environment", "env", env.Name, "err", err)
	}
	if created {
		go e.dropIfNeverServed(row, deployable, res.Done)
	}
	return res, nil
}

// previewRequest is what a preview deploys of one service. A container that is not built from the source has no version for a
// commit, and one that others use (a Redis) none for the tag of the project either: they run the image their file names.
func previewRequest(in Instance, req Request) Request {
	ct := in.Container()
	if ct == nil || ct.Build != nil {
		return req
	}
	if _, tag := splitImage(ct.Image); tag == "" {
		return req
	}
	used := func() bool {
		for _, s := range in.Env.Services {
			if c := s.Common(); c != nil && slices.ContainsFunc(c.Uses, func(u model.Use) bool { return u.Service == in.Ref.Service }) {
				return true
			}
		}
		return false
	}
	if req.SHA != "" || used() {
		req.SHA, req.Tag, req.Digest, req.Version = "", "", "", ""
		req.Source = build.Source{}
	}
	return req
}

// makeRoom removes environments of the template until one more fits within max: the failed ones first, then the least
// recently deployed. One whose service is being deployed is skipped; when too many are busy nothing more is removed and
// the request is refused as busy. The caller holds the lock of the generated environments.
func (e *Engine) makeRoom(ctx context.Context, project, template string, max int, except string) ([]string, error) {
	order, err := e.st.EvictionOrder(ctx, project, template, except)
	if err != nil {
		return nil, err
	}
	var evicted []string
	for _, victim := range order {
		if len(order)-len(evicted) < max {
			break
		}
		detail := fmt.Sprintf("%s: first to go of %d (max %d), removed to make room for %s", victim.Name, len(order), max, except)
		switch err := e.removeAudited(ctx, victim, "preview.evict", detail); {
		case err == nil:
			evicted = append(evicted, victim.Name)
		case errors.Is(err, ErrBusy):
		default:
			return evicted, fmt.Errorf("evict %s: %w", victim.Name, err)
		}
	}
	if len(order)-len(evicted) >= max {
		return evicted, ErrBusy
	}
	return evicted, nil
}

// dropIfNeverServed removes the environment whose first deployments all ended and none of whose services serves: it
// must not linger, nor count against the template's max. The deployment records stay for whoever follows them. An
// environment deployed again in the meantime is left alone.
func (e *Engine) dropIfNeverServed(row store.Environment, instances []Instance, done []<-chan struct{}) {
	for _, d := range done {
		select {
		case <-d:
		case <-e.base.Done():
			return
		}
	}
	// A deployment is announced just before it gives its turn back: the turn is waited for, for a moment.
	for range neverServedAttempts {
		if !e.dropUnserved(row, instances) {
			return
		}
		select {
		case <-time.After(neverServedPause):
		case <-e.base.Done():
			return
		}
	}
	e.log.Warn("could not remove a generated environment that never served: it stayed busy", "env", row.Name)
}

// Waiting for the turn of an environment that never served: neverServedAttempts tries, neverServedPause apart.
const (
	neverServedAttempts = 100
	neverServedPause    = 20 * time.Millisecond
)

// dropUnserved is one try of dropIfNeverServed. It reports true when the environment is to be removed and a service of it
// is busy.
func (e *Engine) dropUnserved(row store.Environment, instances []Instance) (busy bool) {
	e.px.pv.mu.Lock()
	defer e.px.pv.mu.Unlock()
	ctx := e.base
	cur, err := e.st.GetEnvironment(ctx, row.Project, row.Name)
	if err != nil || cur.DeploymentID != row.DeploymentID {
		return false
	}
	for _, in := range instances {
		if _, err := e.st.GetServiceState(ctx, in.Ref); !errors.Is(err, store.ErrNotFound) {
			return false // it serves a version (or the state cannot be read): keep it
		}
	}
	switch err := e.destroyEnv(ctx, cur); {
	case errors.Is(err, ErrBusy):
		return true
	case err != nil:
		e.log.Warn("could not remove a generated environment that never served", "env", row.Name, "err", err)
	default:
		e.event(row.DeploymentID, "info", "removed %s: its first deployment failed", row.Name)
	}
	return false
}

// RemovePreview removes the environment of pull request pr completely: the route, the containers and files, the row,
// the images. Removing what does not exist is not an error. It refuses with ErrBusy while a service of it is deployed.
func (e *Engine) RemovePreview(ctx context.Context, project, template string, pr int) error {
	if e.stopping.Load() {
		return ErrShuttingDown
	}
	if !model.ValidPreviewNumber(pr) {
		return ErrInvalidPR
	}
	e.px.pv.mu.Lock()
	defer e.px.pv.mu.Unlock()
	row, err := e.st.EnvironmentByKey(ctx, project, template, strconv.Itoa(pr))
	if errors.Is(err, store.ErrNotFound) {
		return nil // only what the agent created under this name is ever touched
	}
	if err != nil {
		return err
	}
	return e.destroyEnv(ctx, row)
}

// removeAudited removes an environment the engine decided to remove and tells so. The caller holds the lock.
func (e *Engine) removeAudited(ctx context.Context, row store.Environment, action, detail string) error {
	if err := e.destroyEnv(ctx, row); err != nil {
		return err
	}
	if fn := e.px.pv.onRemoval.Load(); fn != nil {
		(*fn)(PreviewRemoval{Project: row.Project, Env: row.Name, Action: action, Detail: detail})
	}
	return nil
}

// destroyEnv removes everything of a generated environment. The route goes first (the proxy stops sending visitors),
// then what each service made, then its databases, then the state and the row, then the images, so that a failure part way
// leaves a row to retry from. The caller holds the lock of the generated environments.
func (e *Engine) destroyEnv(ctx context.Context, row store.Environment) error {
	cfg := e.config()
	var instances []Instance
	if p := projectOf(cfg, row.Project); p != nil {
		if pr, ok := model.ParsePreviewEnv(row.Name); ok {
			if env, err := p.Instantiate(row.Template, pr); err == nil {
				instances = instancesOf(cfg, p, env)
			}
		}
	}
	all, err := e.st.ServiceStates(ctx, row.Project)
	if err != nil {
		return err
	}
	var states []store.ServiceState
	for _, st := range all {
		if st.Env == row.Name {
			states = append(states, st)
		}
	}

	// Every service is held for the removal: a deployment that runs meanwhile would put back what is being removed.
	refs := map[model.Ref]bool{}
	for _, in := range instances {
		refs[in.Ref] = true
	}
	for _, st := range states {
		refs[st.Ref] = true
	}
	ordered := make([]model.Ref, 0, len(refs))
	for r := range refs {
		ordered = append(ordered, r)
	}
	sort.Slice(ordered, func(i, j int) bool { return ordered[i].String() < ordered[j].String() })
	var held []func()
	defer func() {
		for _, release := range held {
			release()
		}
	}()
	for _, r := range ordered {
		release, ok := e.hold(r, "remove")
		if !ok {
			return ErrBusy
		}
		held = append(held, release)
	}

	left, err := e.leaveRoutes(ctx, row.Project, row.Name)
	if err != nil {
		return fmt.Errorf("remove the routes: %w", err)
	}
	defer left()

	for _, in := range instances {
		a, err := e.activator(in)
		if err != nil {
			continue
		}
		if err := a.Remove(ctx, in); err != nil {
			return fmt.Errorf("remove %s: %w", in.Ref, err)
		}
	}
	if err := e.removeEnvLeftovers(ctx, row, states, instances); err != nil {
		return err
	}
	if err := e.dropPreviewDatabases(ctx, row.Project, row.Name); err != nil {
		return err
	}
	for _, st := range states {
		if err := e.st.DeleteServiceState(ctx, st.Ref); err != nil {
			return err
		}
	}
	for ref := range refs {
		e.forgetLogs(ref)
	}
	if err := e.st.DeleteEnvironment(ctx, row.Project, row.Name); err != nil {
		return err
	}
	e.removeEnvImages(ctx, row, instances)
	e.log.Info("generated environment removed", "project", row.Project, "env", row.Name)
	return nil
}

// removeEnvLeftovers removes what an environment has that no service of the template accounts for: the containers a
// deployment cut short left, and the versions of a service the template no longer has. The labels, not the names, say
// what belongs to the environment.
func (e *Engine) removeEnvLeftovers(ctx context.Context, row store.Environment, states []store.ServiceState, instances []Instance) error {
	list, err := e.eng.ListByLabel(ctx, model.LabelProject+"="+row.Project)
	if err != nil {
		return err
	}
	stop := int(model.DefaultStopTimeout.Seconds())
	for _, c := range list {
		if c.Labels[model.LabelEnv] != row.Name || c.Labels[model.LabelRole] == model.RoleStep {
			continue
		}
		if err := e.eng.Stop(ctx, c.Name, stop); err != nil && !docker.IsNotFound(err) {
			e.log.Warn("could not stop a container of a generated environment", "env", row.Name, "container", c.Name, "err", err)
		}
		if err := e.eng.Remove(ctx, c.Name); err != nil && !docker.IsNotFound(err) {
			return fmt.Errorf("remove container %s: %w", c.Name, err)
		}
	}
	if e.o.DataDir == "" {
		return nil
	}
	for _, st := range states {
		if st.Kind == "container" || slices.ContainsFunc(instances, func(in Instance) bool { return in.Ref == st.Ref }) {
			continue
		}
		if err := os.RemoveAll(filepath.Dir(SiteRoot(e.o.DataDir, st.Ref))); err != nil {
			return fmt.Errorf("remove the files of %s: %w", st.Ref, err)
		}
	}
	return nil
}

// removeEnvImages removes the images the environment's deployments used, except those anything else still needs: what
// serves anywhere, and what the same service keeps in its other environments (a preview shares its repository with
// production). It never forces a removal and never fails the one that called it.
func (e *Engine) removeEnvImages(ctx context.Context, row store.Environment, instances []Instance) {
	protected := map[string]bool{}
	states, err := e.st.ServiceStates(ctx, "")
	if err != nil {
		e.log.Warn("could not read what serves to remove the images of a generated environment", "env", row.Name, "err", err)
		return
	}
	for _, st := range states {
		protected[st.Version] = true
	}
	var candidates []string
	for _, in := range instances {
		ct := in.Container()
		if ct == nil {
			continue
		}
		page, err := e.st.ListDeployments(ctx, store.DeploymentFilter{Project: in.Ref.Project, Service: in.Ref.Service, Env: in.Ref.Env}, "", 100)
		if err != nil {
			e.log.Warn("could not list the deployments to remove the images of a generated environment", "env", row.Name, "err", err)
			return
		}
		for _, d := range page.Items {
			if d.Version != "" && !slices.Contains(candidates, d.Version) {
				candidates = append(candidates, d.Version)
			}
		}
		for _, other := range e.config().Instances() {
			if other.Ref.Project != in.Ref.Project || other.Ref.Service != in.Ref.Service || other.Ref.Env == in.Ref.Env {
				continue
			}
			kept, err := e.st.Succeeded(ctx, other.Ref, containerKeep(Instance{Instance: other})+1)
			if err != nil {
				e.log.Warn("could not read the versions another environment keeps", "env", row.Name, "err", err)
				return
			}
			for _, d := range kept {
				protected[d.Version] = true
			}
		}
	}
	for _, v := range candidates {
		if protected[v] {
			continue
		}
		if err := e.eng.RemoveImage(ctx, v); err != nil && !errors.Is(err, docker.ErrImageInUse) && !docker.IsNotFound(err) {
			e.log.Warn("could not remove an image of a generated environment", "env", row.Name, "image", v, "err", err)
		}
	}
}

// containerKeep is how many versions of a container service the engine keeps: those images are never removed for it.
func containerKeep(in Instance) int {
	if ct := in.Container(); ct != nil {
		return ct.Run.ImagesToKeep()
	}
	return 0
}

// PreviewStatus is a generated environment as the API lists it.
type PreviewStatus struct {
	Project  string `json:"project"`
	Env      string `json:"env"`
	Template string `json:"template"`
	PR       int    `json:"pr"`
	// Domain and URL are where it is served.
	Domain string `json:"domain"`
	URL    string `json:"url,omitempty"`
	// Version is what the latest deployment asked for.
	Version string `json:"version"`
	// Status is "deploying", "running" (the latest deployment succeeded) or "failed".
	Status       string    `json:"status"`
	DeploymentID string    `json:"deployment_id,omitempty"`
	CreatedAt    time.Time `json:"created_at"`
	UpdatedAt    time.Time `json:"updated_at"`
	ExpiresAt    time.Time `json:"expires_at"`
}

// Statuses of a generated environment.
const (
	PreviewDeploying = "deploying"
	PreviewRunning   = "running"
	PreviewFailed    = "failed"
)

// Previews lists the generated environments, the oldest first.
func (e *Engine) Previews(ctx context.Context) ([]PreviewStatus, error) {
	rows, err := e.st.Environments(ctx, "")
	if err != nil {
		return nil, err
	}
	cfg := e.config()
	out := make([]PreviewStatus, 0, len(rows))
	for _, row := range rows {
		pr, _ := model.ParsePreviewEnv(row.Name)
		s := PreviewStatus{
			Project: row.Project, Env: row.Name, Template: row.Template, PR: pr, Domain: row.Domain, Version: row.Version,
			DeploymentID: row.DeploymentID, CreatedAt: row.CreatedAt, UpdatedAt: row.UpdatedAt, ExpiresAt: row.ExpiresAt,
			Status: PreviewDeploying,
		}
		if p := projectOf(cfg, row.Project); p != nil {
			if env, err := p.Instantiate(row.Template, pr); err == nil && firstHost(env) != "" {
				s.Domain = firstHost(env) // the template in force: a changed pattern moves the environment at the next reconcile
			}
		}
		if s.Domain != "" {
			s.URL = "https://" + s.Domain
		}
		dep, err := e.st.GetDeployment(ctx, row.DeploymentID)
		switch {
		case errors.Is(err, store.ErrNotFound): // the row is written just before the deployment: still starting
		case err != nil:
			return nil, err
		case dep.Status == store.StatusSucceeded:
			s.Status = PreviewRunning
		case store.Final(dep.Status):
			s.Status = PreviewFailed
		}
		out = append(out, s)
	}
	return out, nil
}

// SweepPreviews removes the generated environments that are expired, whose template is gone, or that exceed their
// template's max (the first to go first), each through the same removal as RemovePreview, and tells of each. An
// environment being deployed is left for the next sweep.
func (e *Engine) SweepPreviews(ctx context.Context) {
	rows, err := e.st.Environments(ctx, "")
	if err != nil {
		e.log.Warn("list the generated environments to sweep", "err", err)
		return
	}
	cfg := e.config()
	now := e.now()
	stop := func() bool { return ctx.Err() != nil || e.stopping.Load() }
	remove := func(row store.Environment, action, detail string) bool {
		e.px.pv.mu.Lock()
		defer e.px.pv.mu.Unlock()
		switch err := e.removeAudited(ctx, row, action, detail); {
		case err == nil:
			return true
		case errors.Is(err, ErrBusy):
		case ctx.Err() == nil:
			e.log.Warn("could not remove a generated environment", "env", row.Name, "action", action, "err", err)
		}
		return false
	}

	type template struct{ project, name string }
	kept := map[template]bool{}
	for _, row := range rows { // oldest first
		if stop() {
			return
		}
		p := projectOf(cfg, row.Project)
		pr, _ := model.ParsePreviewEnv(row.Name)
		if p == nil || pr == 0 {
			remove(row, "preview.remove", row.Name+": its project is not configured here")
			continue
		}
		if _, err := p.Instantiate(row.Template, pr); err != nil {
			remove(row, "preview.remove", row.Name+": its template "+row.Template+" was removed")
			continue
		}
		if !now.Before(row.ExpiresAt) &&
			remove(row, "preview.expire", fmt.Sprintf("%s: expired %s ago", row.Name, now.Sub(row.ExpiresAt).Round(time.Second))) {
			continue
		}
		kept[template{row.Project, row.Template}] = true
	}
	for t := range kept {
		p := projectOf(cfg, t.project)
		env, _ := p.Effective(t.name)
		if env == nil {
			continue
		}
		order, err := e.st.EvictionOrder(ctx, t.project, t.name, "")
		if err != nil {
			e.log.Warn("order generated environments for eviction", "project", t.project, "template", t.name, "err", err)
			continue
		}
		gone := 0
		for _, row := range order {
			if len(order)-gone <= env.PreviewMax() {
				break
			}
			if stop() {
				return
			}
			if remove(row, "preview.evict", fmt.Sprintf("%s: first to go of %d, above the template's max of %d", row.Name, len(order), env.PreviewMax())) {
				gone++
			}
		}
	}
}

// RunSweeper calls SweepPreviews every minute until ctx ends.
func (e *Engine) RunSweeper(ctx context.Context) {
	t := time.NewTicker(sweepEvery)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			e.SweepPreviews(ctx)
		}
	}
}
