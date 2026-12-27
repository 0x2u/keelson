package api

import (
	"context"
	"maps"
	"slices"
	"sort"
	"strconv"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/databases"
	"github.com/0x2u/keelson/agent/internal/deploy"
	"github.com/0x2u/keelson/agent/internal/jobs"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/secrets"
	"github.com/0x2u/keelson/agent/internal/store"
)

// snapshot is what the views of services, environments and projects are computed from: the configuration in force, the
// instances it and the store define, and what the engine says about each. It is read once per request.
type snapshot struct {
	cfg    *model.Config
	insts  []model.Instance
	envs   []store.Environment
	status map[model.Ref]deploy.ServiceStatus
	jobs   map[model.Ref]jobs.Status
	dbs    map[model.Ref]databases.View
	states map[model.Ref]store.ServiceState
}

// snapshot reads what a view needs about one project, or about every project when project is empty. A part whose source
// is not wired is empty.
func (s *Server) snapshot(ctx context.Context, project string) (*snapshot, error) {
	cfg := s.d.Config.Current()
	snap := &snapshot{cfg: cfg, status: map[model.Ref]deploy.ServiceStatus{}, jobs: map[model.Ref]jobs.Status{},
		dbs: map[model.Ref]databases.View{}, states: map[model.Ref]store.ServiceState{}}
	envs, err := s.d.Store.Environments(ctx, project)
	if err != nil {
		return nil, err
	}
	snap.envs = envs
	snap.insts = instancesOf(cfg, envs, project)
	if s.d.Engine != nil {
		list, err := s.d.Engine.Status(ctx)
		if err != nil {
			return nil, err
		}
		for _, st := range list {
			snap.status[st.Ref] = st
		}
	}
	if s.d.Jobs != nil {
		list, err := s.d.Jobs.Jobs(ctx)
		if err != nil {
			return nil, err
		}
		for _, j := range list {
			snap.jobs[j.Ref] = j
		}
	}
	if s.d.Databases != nil {
		list, err := s.d.Databases.Databases(ctx)
		if err != nil {
			return nil, err
		}
		for _, d := range list {
			snap.dbs[d.Ref] = d
		}
	}
	states, err := s.d.Store.ServiceStates(ctx, project)
	if err != nil {
		return nil, err
	}
	for _, st := range states {
		snap.states[st.Ref] = st
	}
	return snap, nil
}

// instancesOf lists the services of the declared environments and of the generated ones, of one project or of all, ordered
// by project, environment and service. A generated environment whose template is gone has no definition left and is not
// listed (the sweeper removes it).
func instancesOf(cfg *model.Config, envs []store.Environment, project string) []model.Instance {
	var out []model.Instance
	for _, in := range cfg.Instances() {
		if project == "" || in.Ref.Project == project {
			out = append(out, in)
		}
	}
	for _, e := range envs {
		p := projectOf(cfg, e.Project)
		pr, err := strconv.Atoi(e.Key)
		if p == nil || err != nil {
			continue
		}
		env, err := p.Instantiate(e.Template, pr)
		if err != nil {
			continue
		}
		out = append(out, cfg.EnvInstances(p, env)...)
	}
	sort.SliceStable(out, func(a, b int) bool {
		x, y := out[a].Ref, out[b].Ref
		if x.Project != y.Project {
			return x.Project < y.Project
		}
		if x.Env != y.Env {
			return x.Env < y.Env
		}
		return x.Service < y.Service
	})
	return out
}

func projectOf(cfg *model.Config, name string) *model.Project {
	for _, p := range cfg.Projects {
		if p.Name == name {
			return p
		}
	}
	return nil
}

// instance finds the service a reference names.
func (snap *snapshot) instance(ref model.Ref) (model.Instance, bool) {
	for _, in := range snap.insts {
		if in.Ref == ref {
			return in, true
		}
	}
	return model.Instance{}, false
}

// ---- services

// serviceView builds the view of one service of one environment.
func (s *Server) serviceView(ctx context.Context, snap *snapshot, in model.Instance) (apitypes.ServiceView, error) {
	c := in.Service.Common()
	st, known := snap.status[in.Ref]
	v := apitypes.ServiceView{
		Ref: in.Ref, Kind: apitypes.ServiceKind(in.Service.Kind), Enabled: in.Enabled(), State: apitypes.StateUnknown,
		Hosts: hostsOf(in.Env, in.Ref.Service), Uses: usesOf(c.Uses), Stale: []apitypes.StaleReason{},
		Triggers: triggersOf(effectiveTriggers(c, in.Env), fromRegistry(in)),
	}
	if a, gated := model.ApprovalsOf(c, in.Env); gated {
		v.Gate, v.Approvals, v.NoSelfApproval = model.GateManual, a.Needed, !a.Self
	}
	if known {
		v.State = apitypes.ServiceState(st.State)
		v.StateReason = st.Reason
		v.Version = st.Version
		if st.LastDeployment != nil {
			sum := apitypes.SummaryOf(*st.LastDeployment)
			v.LastDeployment = &sum
			v.PreviousVersion = st.LastDeployment.PreviousVersion
		}
		if st.Stale {
			reasons, err := s.staleReasons(ctx, snap, in, st)
			if err != nil {
				return v, err
			}
			v.Stale = reasons
		}
	}
	if ss, ok := snap.states[in.Ref]; ok {
		at := ss.UpdatedAt.UTC()
		v.UpdatedAt = &at
	}
	if ct, ok := in.Service.Spec.(*model.Container); ok {
		v.Health = healthOf(ct)
		if !in.BuildOnly {
			v.Replicas = replicasOf(ct.Copies(), st.Replicas)
		}
		v.BuildOnly = in.BuildOnly
		if srv := s.d.Config.Current().Server; !in.BuildOnly && ct.Build != nil && ct.Build.On != "" && (srv == nil || ct.Build.On != srv.Name) {
			v.BuildOn = ct.Build.On
		}
	}
	switch spec := in.Service.Spec.(type) {
	case *model.Job:
		v.Job = jobInfo(spec, snap.jobs[in.Ref])
	case *model.Database:
		v.Database = databaseInfo(spec, snap.dbs[in.Ref], snap.jobs[in.Ref])
	}
	v.Plan = planOf(in.Service, v.BuildOn, len(v.Hosts) > 0)
	return v, nil
}

func healthOf(c *model.Container) apitypes.HealthKind {
	if c.Run == nil || c.Run.Health == nil {
		return ""
	}
	h := c.Run.Health
	switch {
	case h.None:
		return apitypes.HealthNone
	case h.HTTP != nil || h.Path != "":
		return apitypes.HealthHTTP
	case h.TCP != nil:
		return apitypes.HealthTCP
	case len(h.Exec) > 0:
		return apitypes.HealthExec
	case h.Docker:
		return apitypes.HealthDocker
	}
	return ""
}

func jobInfo(j *model.Job, st jobs.Status) *apitypes.JobInfo {
	info := &apitypes.JobInfo{Schedule: j.Schedule, Timezone: j.Timezone, Paused: j.Paused, Action: jobAction(j.Does())}
	if st.Kind != "" {
		info.Paused = st.Paused
		info.NextRun = utc(st.NextRun)
		if st.LastRun != nil {
			r := jobRunOf(*st.LastRun)
			info.LastRun = &r
		}
	}
	return info
}

func jobAction(a model.Action) apitypes.JobAction {
	switch {
	case a.Run != nil:
		return apitypes.JobActionRun
	case len(a.Host) > 0:
		return apitypes.JobActionHost
	case a.HTTP != nil:
		return apitypes.JobActionHTTP
	}
	return apitypes.JobActionBackup
}

func databaseInfo(d *model.Database, view databases.View, job jobs.Status) *apitypes.DatabaseInfo {
	info := &apitypes.DatabaseInfo{Engine: d.Engine, Managed: d.Managed, Host: d.Host, Port: d.Port, Database: d.Database, User: d.User, Version: d.Version,
		Volume: d.Volume, Path: d.Path}
	if view.Engine != "" {
		info.Managed, info.Host, info.Port, info.Database, info.User, info.Version = view.Managed, view.Host, view.Port, view.Database, view.User, view.Version
		info.HasPassword, info.Services = view.HasPassword, view.Services
	}
	if b := d.Backups; b != nil {
		bi := &apitypes.BackupInfo{Schedule: b.Schedule, Timezone: b.Timezone, KeepDays: b.KeepDays, Paused: b.Paused,
			Destinations: []string{}, Recipients: len(b.Recipients)}
		if b.Keep != nil {
			bi.Keep = *b.Keep
		}
		for _, dest := range b.Destinations {
			if dest.Local != "" {
				bi.Destinations = append(bi.Destinations, "local:"+dest.Local)
			} else {
				bi.Destinations = append(bi.Destinations, dest.Connection)
			}
		}
		if view.Backup != nil {
			bi.Keep, bi.KeepDays, bi.Paused, bi.Recipients = view.Backup.Keep, view.Backup.KeepDays, view.Backup.Paused, view.Backup.Recipients
			bi.NextRun = utc(view.Backup.NextRun)
		}
		if job.Kind != "" {
			bi.Paused = job.Paused
			bi.NextRun = utc(job.NextRun)
			if job.LastRun != nil {
				r := jobRunOf(*job.LastRun)
				bi.LastRun = &r
			}
		}
		info.Backups = bi
	}
	return info
}

func usesOf(uses []model.Use) []apitypes.UseView {
	out := make([]apitypes.UseView, 0, len(uses))
	for _, u := range uses {
		out = append(out, apitypes.UseView{Connection: u.Connection, Database: u.Database, Service: u.Service, Env: u.Env.Map, Variable: u.Env.Single})
	}
	return out
}

// effectiveTriggers is what deploys the service, as the engine decides it (deploy.effectiveTriggers): the environment's
// `on` when it has one (it overrides the service's), else the service's own.
func effectiveTriggers(c *model.Common, env *model.Env) *model.Triggers {
	if env.On != nil {
		return env.On
	}
	return c.On
}

// fromRegistry says the service is a container run from an image nobody builds: on.image_update is about those only.
func fromRegistry(in model.Instance) bool {
	ct, ok := in.Service.Spec.(*model.Container)
	return ok && ct.Image != "" && ct.Build == nil
}

func triggersOf(t *model.Triggers, fromRegistry bool) apitypes.TriggerSummary {
	out := apitypes.TriggerSummary{PushBranches: []string{}, PushPaths: []string{}}
	if t == nil {
		out.Manual = true
		return out
	}
	if t.Push != nil {
		out.Push = true
		out.PushBranches = append(out.PushBranches, t.Push.Branches...)
		out.PushPaths = append(out.PushPaths, t.Push.Paths...)
	}
	out.Tag, out.PullRequest, out.Workflow, out.Watch = t.Tag, t.PullRequest, t.Workflow, t.Watch
	if t.ImageUpdate != nil && fromRegistry {
		out.ImageUpdate = t.ImageUpdate.Policy
	}
	out.Manual = !out.Push && out.Tag == "" && !out.PullRequest && out.Workflow == "" && !out.Watch && out.ImageUpdate == ""
	return out
}

// hostsOf lists the hostnames the routes of an environment send to a service.
func hostsOf(env *model.Env, service string) []string {
	hosts := []string{}
	for _, r := range env.Routes {
		if routeTargets(r, service) {
			hosts = append(hosts, r.AllHosts()...)
		}
	}
	return uniqueSorted(hosts)
}

func routeTargets(r model.Route, service string) bool {
	if slices.Contains(r.To, service) {
		return true
	}
	for _, p := range r.Paths {
		if slices.Contains(p.To, service) {
			return true
		}
	}
	return false
}

func uniqueSorted(in []string) []string {
	out := slices.Clone(in)
	slices.Sort(out)
	out = slices.Compact(out)
	if out == nil {
		out = []string{}
	}
	return out
}

// staleReasons says what changed after the deployment that serves and that the service uses: a secret it receives, a
// connection it uses. The engine knows that the inputs changed; this names them.
func (s *Server) staleReasons(ctx context.Context, snap *snapshot, in model.Instance, st deploy.ServiceStatus) ([]apitypes.StaleReason, error) {
	out := []apitypes.StaleReason{}
	var since time.Time
	deps, err := s.d.Store.Succeeded(ctx, in.Ref, 1)
	switch {
	case err != nil:
		return nil, err
	case len(deps) > 0:
		since = deps[0].CreatedAt
		if deps[0].StartedAt != nil {
			since = *deps[0].StartedAt
		}
	case st.LastDeployment != nil:
		since = st.LastDeployment.CreatedAt
	}
	c := in.Service.Common()
	eff, err := s.d.Secrets.Effective(in.Ref, c.Secrets, in.Env.Template)
	if err != nil {
		return nil, err
	}
	for name, val := range eff {
		if val.Updated().After(since) {
			out = append(out, apitypes.StaleReason{Kind: apitypes.StaleSecret, Name: name, Scope: val.Scope().String(), ChangedAt: val.Updated().UTC()})
		}
	}
	infos, err := s.d.Secrets.ListConnections()
	if err != nil {
		return nil, err
	}
	used := secrets.Usage(snap.cfg)
	for _, ci := range infos {
		if ci.UpdatedAt.After(since) && slices.Contains(used[ci.Name], in.Ref) {
			out = append(out, apitypes.StaleReason{Kind: apitypes.StaleConnection, Name: ci.Name, ChangedAt: ci.UpdatedAt.UTC()})
		}
	}
	sort.Slice(out, func(a, b int) bool {
		if out[a].Kind != out[b].Kind {
			return out[a].Kind < out[b].Kind
		}
		return out[a].Name < out[b].Name
	})
	return out, nil
}

// worst is the state of a set of services, as the dashboard colours it: down, then degraded, blocked, stale, unknown, live;
// stopped only when nothing else is there; unknown for none.
func worst(states []apitypes.ServiceState) apitypes.ServiceState {
	rank := map[apitypes.ServiceState]int{
		apitypes.StateDown: 6, apitypes.StateDegraded: 5, apitypes.StateBlocked: 4, apitypes.StateStale: 3,
		apitypes.StateUnknown: 2, apitypes.StateLive: 1, apitypes.StateStopped: 0,
	}
	if len(states) == 0 {
		return apitypes.StateUnknown
	}
	w := states[0]
	for _, st := range states[1:] {
		if rank[st] > rank[w] {
			w = st
		}
	}
	return w
}

// ---- environments

// environmentsOf lists the environments of a project: the declared ones, the templates among them, and the generated
// instances, ordered by name.
func environmentsOf(snap *snapshot, p *model.Project) []apitypes.Environment {
	out := []apitypes.Environment{}
	stateOf := func(env string) apitypes.ServiceState {
		var states []apitypes.ServiceState
		for _, in := range snap.insts {
			if in.Ref.Project == p.Name && in.Ref.Env == env {
				states = append(states, serviceState(snap, in.Ref))
			}
		}
		return worst(states)
	}
	for _, name := range p.EnvNames() {
		eff, _ := p.Effective(name)
		if eff == nil {
			continue
		}
		e := apitypes.Environment{Name: name, Kind: apitypes.EnvDeclared, Server: eff.Server, Enabled: eff.Enabled,
			Services: []string{}, Hosts: []string{}, State: stateOf(name)}
		if a, gated := model.ApprovalsOf(&model.Common{}, eff); gated {
			e.Gate, e.Approvals, e.NoSelfApproval = model.GateManual, a.Needed, !a.Self
		}
		if decl := p.Environments[name]; decl != nil {
			e.From, e.Per = decl.From, decl.Per
			if decl.Per != "" {
				e.Kind = apitypes.EnvTemplate
				e.Max = decl.Max
				if decl.TTL != nil {
					ttl := int64(decl.TTL.Std().Seconds())
					e.TTLSeconds = &ttl
				}
			}
		}
		if e.Kind == apitypes.EnvTemplate {
			e.Services = append(e.Services, deployedIn(snap.cfg, p, eff)...)
		} else {
			for n := range eff.Services {
				e.Services = append(e.Services, n)
			}
			sort.Strings(e.Services)
			var hosts []string
			for _, r := range eff.Routes {
				hosts = append(hosts, r.AllHosts()...)
			}
			e.Hosts = uniqueSorted(hosts)
		}
		out = append(out, e)
	}
	for _, se := range snap.envs {
		if se.Project != p.Name {
			continue
		}
		out = append(out, instanceEnvironment(snap, p, se))
	}
	sort.SliceStable(out, func(a, b int) bool { return out[a].Name < out[b].Name })
	return out
}

// instanceEnvironment is the view of an environment generated from a template.
func instanceEnvironment(snap *snapshot, p *model.Project, se store.Environment) apitypes.Environment {
	e := apitypes.Environment{Name: se.Name, Kind: apitypes.EnvInstance, Enabled: true, Template: se.Template, Key: se.Key,
		Domain: se.Domain, Version: se.Version, DeploymentID: se.DeploymentID, Services: []string{}, Hosts: []string{}}
	created, updated, expires := se.CreatedAt.UTC(), se.UpdatedAt.UTC(), se.ExpiresAt.UTC()
	e.CreatedAt, e.UpdatedAt, e.ExpiresAt = &created, &updated, &expires
	var states []apitypes.ServiceState
	var hosts []string
	for _, in := range snap.insts {
		if in.Ref.Project == p.Name && in.Ref.Env == se.Name {
			e.Services = append(e.Services, in.Ref.Service)
			states = append(states, serviceState(snap, in.Ref))
			for _, r := range in.Env.Routes {
				hosts = append(hosts, r.AllHosts()...)
			}
		}
	}
	sort.Strings(e.Services)
	e.Hosts = uniqueSorted(hosts)
	e.State = worst(states)
	return e
}

func serviceState(snap *snapshot, ref model.Ref) apitypes.ServiceState {
	if st, ok := snap.status[ref]; ok {
		return apitypes.ServiceState(st.State)
	}
	return apitypes.StateUnknown
}

// routesOf lists the routes of a project, per environment: the declared environments and the generated instances.
func routesOf(snap *snapshot, p *model.Project) []apitypes.RouteView {
	out := []apitypes.RouteView{}
	for _, name := range p.EnvNames() {
		eff, _ := p.Effective(name)
		if eff == nil || eff.Generated {
			continue
		}
		out = append(out, routeViews(name, eff.Routes)...)
	}
	for _, se := range snap.envs {
		if se.Project != p.Name {
			continue
		}
		for _, in := range snap.insts {
			if in.Ref.Project == p.Name && in.Ref.Env == se.Name {
				out = append(out, routeViews(se.Name, in.Env.Routes)...)
				break
			}
		}
	}
	return out
}

func routeViews(env string, routes []model.Route) []apitypes.RouteView {
	out := make([]apitypes.RouteView, 0, len(routes))
	for _, r := range routes {
		v := apitypes.RouteView{Env: env, Hosts: nonNil(r.AllHosts()), To: nonNil(r.To), Paths: []apitypes.PathRuleView{}, Upstream: r.Upstream,
			Headers: map[string]string{}, Allow: []string{}}
		for _, p := range r.Paths {
			v.Paths = append(v.Paths, apitypes.PathRuleView{Path: p.Path, To: nonNil(p.To)})
		}
		for k, h := range r.Headers {
			v.Headers[k] = h
		}
		if r.Redirect != nil {
			v.Redirect = &apitypes.RedirectView{To: r.Redirect.To, Code: r.Redirect.Code}
		}
		if r.TLS != nil {
			v.Certificate = r.TLS.Certificate
		}
		if r.Access != nil {
			v.Allow = nonNil(r.Access.Allow)
			if b := r.Access.BasicAuth; b != nil {
				v.BasicAuth = &apitypes.BasicAuthView{Users: nonNil(slices.Sorted(maps.Keys(b.Users))), Except: nonNil(b.Except)}
			}
		}
		out = append(out, v)
	}
	return out
}

func nonNil[T any](in []T) []T {
	if in == nil {
		return []T{}
	}
	return slices.Clone(in)
}

// ---- projects

// sourceOf is where a project's code comes from, nil when it declares no source.
func sourceOf(p *model.Project) *apitypes.SourceView {
	if p.Source == nil {
		return nil
	}
	return &apitypes.SourceView{Provider: p.Source.Provider, Repo: p.Source.Repo, Branch: p.Source.Branch, Dir: p.Source.Dir, Hosts: nonNil(p.Source.Hosts)}
}

// volumesOf names the volumes of a project's resources.
func volumesOf(p *model.Project) []string {
	out := []string{}
	if p.Resources != nil {
		for n := range p.Resources.Volumes {
			out = append(out, n)
		}
	}
	sort.Strings(out)
	return out
}

func notificationsOf(p *model.Project) *apitypes.NotificationsView {
	if p.Notifications == nil {
		return nil
	}
	return &apitypes.NotificationsView{Channels: nonNil(p.Notifications.Channels), Events: nonNil(p.Notifications.Events)}
}

// appliedHash is the hash of the file in force. A change is recorded as a version only once it is applied, so the latest
// version is the file the agent runs; without one the file on disk is.
func (s *Server) appliedHash(ctx context.Context, scope, onDisk string) string {
	v, err := s.d.Store.LatestConfigVersion(ctx, scope)
	if err != nil || v.Hash == "" {
		return onDisk
	}
	return v.Hash
}

// fileError is why the file on disk is not in force, "" when it is.
func (s *Server) fileError(hash, applied string) string {
	if hash == applied {
		return ""
	}
	return s.d.Config.Problem()
}
