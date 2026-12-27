package api

import (
	"errors"
	"net/http"
	"slices"
	"sort"
	"strconv"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/deploy"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

func (s *Server) environmentRoutes(h map[string]http.HandlerFunc) {
	h["GET /v2/projects/{project}/environments"] = s.listEnvironments
	h["PUT /v2/projects/{project}/environments/{pr}"] = s.putEnvironment
	h["DELETE /v2/projects/{project}/environments/{pr}"] = s.deleteEnvironment
}

func (s *Server) listEnvironments(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("project")
	cursor, limit, ok := pageArgs(w, r)
	if !ok {
		return
	}
	c, cancel := reqCtx(r)
	defer cancel()
	if _, err := s.d.Config.Project(name); err != nil {
		s.fail(w, r, err)
		return
	}
	snap, err := s.snapshot(c, name)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	var all []apitypes.Environment
	if p := projectOf(snap.cfg, name); p != nil {
		all = environmentsOf(snap, p)
	}
	page, err := pageByKey(all, func(e apitypes.Environment) string { return e.Name }, cursor, limit)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, r, http.StatusOK, page)
}

// prOf reads the pull request number of the path.
func prOf(w http.ResponseWriter, r *http.Request) (int, bool) {
	pr, err := strconv.Atoi(r.PathValue("pr"))
	if err != nil || pr < 1 {
		writeError(w, apitypes.CodeInvalid, "the pull request is a number")
		return 0, false
	}
	return pr, true
}

// templateOf is the environment that generates the instances of a project: the one the request names, or the project's only
// one.
func templateOf(p *model.Project, asked string) (string, error) {
	if asked != "" {
		return asked, nil
	}
	var found []string
	for name, e := range p.Environments {
		if e != nil && e.Per == model.PerPullRequest {
			found = append(found, name)
		}
	}
	sort.Strings(found)
	switch len(found) {
	case 0:
		return "", errors.New("the project has no environment that generates previews (per: pull_request)")
	case 1:
		return found[0], nil
	}
	return "", errors.New("the project has several environments that generate previews: name the template")
}

// putEnvironment creates the environment of a pull request, or deploys into it. The engine deploys one version to every
// service of the environment, so the request must ask for the same version of all of them (or name none).
func (s *Server) putEnvironment(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("project")
	pr, ok := prOf(w, r)
	if !ok {
		return
	}
	var q apitypes.EnvironmentPut
	if !decode(w, r, &q, true) {
		return
	}
	c, cancel := contextWithTimeout(r, deployStartTimeout)
	defer cancel()
	cfg := s.d.Config.Current()
	p := projectOf(cfg, name)
	if p == nil {
		s.fail(w, r, store.ErrNotFound)
		return
	}
	template, err := templateOf(p, q.Template)
	if err != nil {
		writeError(w, apitypes.CodeInvalid, err.Error())
		return
	}
	req, err := previewRequest(p, template, pr, q.Services, cfg, actorOf(r))
	if err != nil {
		writeError(w, apitypes.CodeInvalid, err.Error())
		return
	}
	envName := model.PreviewEnvName(pr)
	created := false
	if _, err := s.d.Store.GetEnvironment(c, name, envName); errors.Is(err, store.ErrNotFound) {
		created = true
	} else if err != nil {
		s.fail(w, r, err)
		return
	}
	res, err := s.d.Engine.PutPreview(c, name, template, pr, req)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	noteAudit(r, name+"/@"+envName)
	out := apitypes.EnvironmentResult{Created: created, Deployments: []apitypes.DeploymentSummary{}}
	for _, id := range res.DeploymentIDs {
		d, err := s.d.Store.GetDeployment(c, id)
		if err != nil {
			s.fail(w, r, err)
			return
		}
		out.Deployments = append(out.Deployments, apitypes.SummaryOf(d))
	}
	snap, err := s.snapshot(c, name)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	p = projectOf(snap.cfg, name)
	for _, se := range snap.envs {
		if se.Name == envName && p != nil {
			out.Environment = instanceEnvironment(snap, p, se)
		}
	}
	s.record(r.Context(), apitypes.EventEnvironmentUpdated, model.Ref{Project: name, Env: envName}, out.Environment)
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	writeJSON(w, r, status, out)
}

// deployStartTimeout bounds the call that creates an environment and starts its deployments.
const deployStartTimeout = 60 * time.Second

// deployedIn lists the services that a preview deploys: env is its template, or the environment made from it. What runs on
// another server and what the template turns off have no version to ask for.
func deployedIn(cfg *model.Config, p *model.Project, env *model.Env) []string {
	var names []string
	for _, in := range cfg.EnvInstances(p, env) {
		if in.Enabled() {
			names = append(names, in.Ref.Service)
		}
	}
	return names
}

// previewRequest turns the per-service requests into the one request the engine takes. They must all be the same and
// cover the services of the environment: the engine has no way to deploy a version of one service and not another.
func previewRequest(p *model.Project, template string, pr int, services map[string]apitypes.DeployRequest, cfg *model.Config, actor string) (deploy.Request, error) {
	trigger := deploy.TriggerPreview
	if len(services) == 0 {
		return deploy.Request{Trigger: trigger, Actor: actor}, nil
	}
	env, err := p.Instantiate(template, pr)
	if err != nil {
		return deploy.Request{}, err
	}
	have := deployedIn(cfg, p, env)
	var first *apitypes.DeployRequest
	for _, name := range have {
		q, ok := services[name]
		if !ok {
			return deploy.Request{}, errors.New("every service of the environment is deployed together: " + name + " is missing from services")
		}
		if first == nil {
			first = &q
		} else if !sameTarget(q, *first) {
			return deploy.Request{}, errors.New("every service of a pull request environment is deployed with the same version: the requests differ")
		}
	}
	for name := range services {
		if !slices.Contains(have, name) {
			return deploy.Request{}, errors.New("the environment has no service " + name)
		}
	}
	if first == nil {
		return deploy.Request{Trigger: trigger, Actor: actor}, nil
	}
	req := requestOf(*first, actor)
	if first.Trigger == "" {
		req.Trigger = trigger
	}
	return req, nil
}

func (s *Server) deleteEnvironment(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("project")
	pr, ok := prOf(w, r)
	if !ok {
		return
	}
	c, cancel := contextWithTimeout(r, deleteProjectTimeout)
	defer cancel()
	envName := model.PreviewEnvName(pr)
	se, err := s.d.Store.GetEnvironment(c, name, envName)
	switch {
	case errors.Is(err, store.ErrNotFound):
		// Removing what is not there is not an error.
		w.WriteHeader(http.StatusNoContent)
		return
	case err != nil:
		s.fail(w, r, err)
		return
	}
	if err := s.d.Engine.RemovePreview(c, name, se.Template, pr); err != nil {
		s.fail(w, r, err)
		return
	}
	noteAudit(r, name+"/@"+envName)
	s.record(r.Context(), apitypes.EventEnvironmentRemoved, model.Ref{Project: name, Env: envName}, apitypes.EnvironmentRemoved{Project: name, Name: envName})
	w.WriteHeader(http.StatusNoContent)
}

// sameTarget says two requests ask for the same version, whoever and whatever else they carry.
func sameTarget(a, b apitypes.DeployRequest) bool {
	return a.Version == b.Version && a.Tag == b.Tag && a.Digest == b.Digest && a.Sha == b.Sha && a.Branch == b.Branch
}
