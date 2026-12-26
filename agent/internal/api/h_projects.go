package api

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"sort"
	"strconv"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/confmgr"
	"github.com/0x2u/keelson/agent/internal/deploy"
	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

func (s *Server) projectRoutes(h map[string]http.HandlerFunc) {
	h["GET /v2/projects"] = s.listProjects
	h["GET /v2/projects/{project}"] = s.getProject
	h["GET /v2/projects/{project}/review"] = s.reviewProject
	h["GET /v2/projects/{project}/config"] = s.projectConfig
	h["PUT /v2/projects/{project}/config"] = s.putProjectConfig
	h["PATCH /v2/projects/{project}/config"] = s.patchProjectConfig
	h["POST /v2/projects/{project}/config/validate"] = s.validateProjectConfig
	h["DELETE /v2/projects/{project}"] = s.deleteProject
	h["GET /v2/projects/{project}/config/versions"] = s.projectVersions
	h["GET /v2/projects/{project}/config/versions/{id}"] = s.projectVersion
	h["POST /v2/projects/{project}/config/versions/{id}/restore"] = s.restoreProjectVersion
	h["GET /v2/server/config"] = s.serverConfig
	h["PUT /v2/server/config"] = s.putServerConfig
	h["PATCH /v2/server/config"] = s.patchServerConfig
	h["POST /v2/server/config/validate"] = s.validateServerConfig
	h["GET /v2/server/config/versions"] = s.serverVersions
	h["GET /v2/server/config/versions/{id}"] = s.serverVersion
	h["POST /v2/server/config/versions/{id}/restore"] = s.restoreServerVersion
}

// actorOf is who the request says it comes from; "api" when it says nothing.
func actorOf(r *http.Request) string {
	return firstNonEmpty(cleanActor(r.Header.Get(HeaderActor)), "api")
}

// record appends an event to the server's stream. The request has been served: a failure to record it is logged, not
// answered.
func (s *Server) record(ctx context.Context, typ apitypes.EventType, ref model.Ref, data any) {
	raw, err := json.Marshal(data)
	if err != nil {
		s.log.Error("encode server event", "type", typ, "err", err)
		return
	}
	if _, err := s.d.Store.AddServerEvent(context.WithoutCancel(ctx), store.ServerEvent{Time: s.now().UTC(), Type: string(typ), Ref: ref, Data: raw}); err != nil {
		s.log.Error("record server event", "type", typ, "err", err)
	}
}

func sha256Hex(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

func issuesOf(is model.Issues) []model.Issue {
	if is == nil {
		return []model.Issue{}
	}
	return is
}

// ---- the list and the view

func (s *Server) listProjects(w http.ResponseWriter, r *http.Request) {
	cursor, limit, ok := pageArgs(w, r)
	if !ok {
		return
	}
	c, cancel := reqCtx(r)
	defer cancel()
	files, err := s.d.Config.Projects()
	if err != nil {
		s.fail(w, r, err)
		return
	}
	snap, err := s.snapshot(c, "")
	if err != nil {
		s.fail(w, r, err)
		return
	}
	all := make([]apitypes.ProjectSummary, 0, len(files))
	for _, f := range files {
		all = append(all, s.projectSummary(c, snap, f))
	}
	page, err := pageByKey(all, func(p apitypes.ProjectSummary) string { return p.Name }, cursor, limit)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, r, http.StatusOK, page)
}

func (s *Server) projectSummary(ctx context.Context, snap *snapshot, f confmgr.FileView) apitypes.ProjectSummary {
	applied := s.appliedHash(ctx, f.Scope, f.Hash)
	out := apitypes.ProjectSummary{Name: f.Scope, Enabled: true, Hash: f.Hash, AppliedHash: applied, ModifiedAt: f.ModifiedAt.UTC(),
		Environments: []string{}, State: apitypes.StateUnknown, Error: s.fileError(f.Hash, applied)}
	p := projectOf(snap.cfg, f.Scope)
	if p == nil {
		return out
	}
	out.Enabled = p.IsEnabled()
	if p.Source != nil {
		out.Repo = p.Source.Repo
	}
	for _, n := range p.EnvNames() {
		out.Environments = append(out.Environments, n)
	}
	out.Services = len(p.Services)
	var states []apitypes.ServiceState
	for _, in := range snap.insts {
		if in.Ref.Project != p.Name {
			continue
		}
		states = append(states, serviceState(snap, in.Ref))
		if snap.status[in.Ref].Stale {
			out.Stale++
		}
	}
	out.State = worst(states)
	return out
}

// reviewProject reads the file in force: one that is refused is not what runs.
func (s *Server) reviewProject(w http.ResponseWriter, r *http.Request) {
	cfg := s.d.Config.Current()
	p := projectOf(cfg, r.PathValue("project"))
	if p == nil {
		writeError(w, apitypes.CodeNotFound, "no such project in force")
		return
	}
	writeJSON(w, r, http.StatusOK, apitypes.ProjectReview{Items: nonNil(cfg.Review(p))})
}

func (s *Server) getProject(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("project")
	c, cancel := reqCtx(r)
	defer cancel()
	f, err := s.d.Config.Project(name)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	snap, err := s.snapshot(c, name)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	applied := s.appliedHash(c, name, f.Hash)
	issues, err := s.d.Config.ValidateProject(name, []byte(f.Content))
	if err != nil {
		s.fail(w, r, err)
		return
	}
	v := apitypes.ProjectView{Name: name, Enabled: true, Environments: []apitypes.Environment{}, Services: []apitypes.ServiceView{},
		Routes: []apitypes.RouteView{}, Secrets: []string{}, Volumes: []string{}, Uses: []apitypes.UseView{},
		Hash: f.Hash, AppliedHash: applied, ModifiedAt: f.ModifiedAt.UTC(), Issues: issuesOf(issues), Error: s.fileError(f.Hash, applied)}
	if p := projectOf(snap.cfg, name); p != nil {
		v.Enabled = p.IsEnabled()
		v.Source = sourceOf(p)
		v.Environments = environmentsOf(snap, p)
		v.Routes = routesOf(snap, p)
		v.Notifications = notificationsOf(p)
		v.Secrets = nonNil(p.Secrets)
		sort.Strings(v.Secrets)
		v.Volumes = volumesOf(p)
		v.Uses = usesOf(p.Uses)
		for _, in := range snap.insts {
			if in.Ref.Project != name {
				continue
			}
			sv, err := s.serviceView(c, snap, in)
			if err != nil {
				s.fail(w, r, err)
				return
			}
			v.Services = append(v.Services, sv)
		}
	}
	writeJSON(w, r, http.StatusOK, v)
}

// ---- documents

// document answers the file of a scope ("" for the server).
func (s *Server) document(w http.ResponseWriter, r *http.Request, scope string, read func() (confmgr.FileView, error)) {
	c, cancel := reqCtx(r)
	defer cancel()
	f, err := read()
	if err != nil {
		s.fail(w, r, err)
		return
	}
	var issues model.Issues
	if scope == "" {
		issues, err = s.d.Config.ValidateServer([]byte(f.Content))
	} else {
		issues, err = s.d.Config.ValidateProject(scope, []byte(f.Content))
	}
	if err != nil {
		s.fail(w, r, err)
		return
	}
	applied := s.appliedHash(c, scope, f.Hash)
	writeJSON(w, r, http.StatusOK, apitypes.ConfigDocument{Project: scope, Content: f.Content, Hash: f.Hash, AppliedHash: applied,
		ModifiedAt: f.ModifiedAt.UTC(), Error: s.fileError(f.Hash, applied), Issues: issuesOf(issues)})
}

func (s *Server) projectConfig(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("project")
	s.document(w, r, name, func() (confmgr.FileView, error) { return s.d.Config.Project(name) })
}

func (s *Server) serverConfig(w http.ResponseWriter, r *http.Request) {
	s.document(w, r, "", s.d.Config.Server)
}

// outcome answers an accepted change with the document as stored, and tells the stream.
func (s *Server) outcome(w http.ResponseWriter, r *http.Request, scope string, out confmgr.Outcome, source apitypes.ConfigSource) {
	content := ""
	var err error
	var f confmgr.FileView
	if scope == "" {
		f, err = s.d.Config.Server()
	} else {
		f, err = s.d.Config.Project(scope)
	}
	switch {
	case err == nil:
		content = f.Content
	case !errors.Is(err, confmgr.ErrNotFound):
		s.fail(w, r, err)
		return
	}
	noteAudit(r, firstNonEmpty(scope, "server"))
	if out.Version != 0 {
		s.record(r.Context(), apitypes.EventConfigChanged, model.Ref{Project: scope}, apitypes.ConfigChange{Project: scope, Hash: out.Hash, Source: source})
	}
	writeJSON(w, r, http.StatusOK, apitypes.ConfigOutcome{Hash: out.Hash, Content: content, Version: out.Version, Unchanged: out.Version == 0, Issues: issuesOf(out.Issues)})
}

func (s *Server) change(r *http.Request, baseHash, comment string, force bool) confmgr.Change {
	return confmgr.Change{BaseHash: baseHash, Comment: comment, Force: force, Actor: actorOf(r)}
}

func (s *Server) putProjectConfig(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("project")
	var q apitypes.ConfigPutRequest
	if !decode(w, r, &q, true) {
		return
	}
	c, cancel := reqCtx(r)
	defer cancel()
	out, err := s.d.Config.PutProject(c, name, []byte(q.Content), s.change(r, q.BaseHash, q.Comment, q.Force))
	if err != nil {
		s.fail(w, r, err)
		return
	}
	s.outcome(w, r, name, out, apitypes.ConfigAPI)
}

func (s *Server) putServerConfig(w http.ResponseWriter, r *http.Request) {
	var q apitypes.ConfigPutRequest
	if !decode(w, r, &q, true) {
		return
	}
	c, cancel := reqCtx(r)
	defer cancel()
	out, err := s.d.Config.PutServer(c, []byte(q.Content), s.change(r, q.BaseHash, q.Comment, q.Force))
	if err != nil {
		s.fail(w, r, err)
		return
	}
	s.outcome(w, r, "", out, apitypes.ConfigAPI)
}

func (s *Server) patchProjectConfig(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("project")
	var q apitypes.ConfigPatchRequest
	if !decode(w, r, &q, true) {
		return
	}
	c, cancel := reqCtx(r)
	defer cancel()
	out, err := s.d.Config.PatchProject(c, name, q.Ops, s.change(r, q.BaseHash, q.Comment, q.Force))
	if err != nil {
		s.fail(w, r, err)
		return
	}
	s.outcome(w, r, name, out, apitypes.ConfigAPI)
}

func (s *Server) patchServerConfig(w http.ResponseWriter, r *http.Request) {
	var q apitypes.ConfigPatchRequest
	if !decode(w, r, &q, true) {
		return
	}
	c, cancel := reqCtx(r)
	defer cancel()
	out, err := s.d.Config.PatchServer(c, q.Ops, s.change(r, q.BaseHash, q.Comment, q.Force))
	if err != nil {
		s.fail(w, r, err)
		return
	}
	s.outcome(w, r, "", out, apitypes.ConfigAPI)
}

// validate checks a document, or edits to the current one, without saving.
func (s *Server) validate(w http.ResponseWriter, r *http.Request, scope string) {
	var q apitypes.ValidateRequest
	if !decode(w, r, &q, true) {
		return
	}
	if (q.Content == "") == (len(q.Ops) == 0) {
		writeError(w, apitypes.CodeInvalid, "give exactly one of content and ops")
		return
	}
	content := q.Content
	if len(q.Ops) > 0 {
		var cur confmgr.FileView
		var err error
		if scope == "" {
			cur, err = s.d.Config.Server()
		} else {
			cur, err = s.d.Config.Project(scope)
		}
		if err != nil {
			s.fail(w, r, err)
			return
		}
		doc, err := model.OpenDocument([]byte(cur.Content))
		if err != nil {
			writeJSON(w, r, http.StatusOK, apitypes.ValidateResult{Issues: []model.Issue{{Severity: model.SeverityError, Path: "yaml", Code: model.CodeSyntax, Message: err.Error()}}})
			return
		}
		if _, err := doc.Apply(q.Ops); err != nil {
			var opErr *model.OpError
			path := "ops"
			if errors.As(err, &opErr) {
				path = "ops[" + strconv.Itoa(opErr.Index) + "]"
			}
			writeJSON(w, r, http.StatusOK, apitypes.ValidateResult{Issues: []model.Issue{{Severity: model.SeverityError, Path: path, Code: model.CodeBadValue, Message: err.Error()}}})
			return
		}
		content = string(doc.Render())
	}
	var issues model.Issues
	var err error
	if scope == "" {
		issues, err = s.d.Config.ValidateServer([]byte(content))
	} else {
		issues, err = s.d.Config.ValidateProject(scope, []byte(content))
	}
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, r, http.StatusOK, apitypes.ValidateResult{OK: issues.Errors() == 0, Issues: issuesOf(issues), Hash: sha256Hex([]byte(content))})
}

func (s *Server) validateProjectConfig(w http.ResponseWriter, r *http.Request) {
	s.validate(w, r, r.PathValue("project"))
}

func (s *Server) validateServerConfig(w http.ResponseWriter, r *http.Request) { s.validate(w, r, "") }

// ---- versions

func (s *Server) versions(w http.ResponseWriter, r *http.Request, scope string) {
	cursor, limit, ok := pageArgs(w, r)
	if !ok {
		return
	}
	var before int64
	if cursor != "" {
		n, err := strconv.ParseInt(cursor, 10, 64)
		if err != nil || n < 1 {
			s.fail(w, r, errBadCursor)
			return
		}
		before = n
	}
	c, cancel := reqCtx(r)
	defer cancel()
	list, err := s.d.Config.Versions(c, scope, limit+1, before)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	page := apitypes.Page[apitypes.ConfigVersion]{Items: []apitypes.ConfigVersion{}}
	for i, v := range list {
		if i == limit {
			page.Next = strconv.FormatInt(list[limit-1].ID, 10)
			break
		}
		page.Items = append(page.Items, configVersionOf(v, ""))
	}
	writeJSON(w, r, http.StatusOK, page)
}

func (s *Server) projectVersions(w http.ResponseWriter, r *http.Request) {
	s.versions(w, r, r.PathValue("project"))
}

func (s *Server) serverVersions(w http.ResponseWriter, r *http.Request) { s.versions(w, r, "") }

// versionOf reads the version the path names, which must belong to the scope: another file's version is not found here.
func (s *Server) versionOf(w http.ResponseWriter, r *http.Request, scope string) (store.ConfigVersion, bool) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id < 1 {
		writeError(w, apitypes.CodeInvalid, "the version id is a number")
		return store.ConfigVersion{}, false
	}
	c, cancel := reqCtx(r)
	defer cancel()
	v, err := s.d.Config.Version(c, id)
	if err == nil && v.Scope != scope {
		err = store.ErrNotFound
	}
	if err != nil {
		s.fail(w, r, err)
		return store.ConfigVersion{}, false
	}
	return v, true
}

func (s *Server) version(w http.ResponseWriter, r *http.Request, scope string) {
	if v, ok := s.versionOf(w, r, scope); ok {
		writeJSON(w, r, http.StatusOK, configVersionOf(v, v.Content))
	}
}

func (s *Server) projectVersion(w http.ResponseWriter, r *http.Request) {
	s.version(w, r, r.PathValue("project"))
}

func (s *Server) serverVersion(w http.ResponseWriter, r *http.Request) { s.version(w, r, "") }

func (s *Server) restore(w http.ResponseWriter, r *http.Request, scope string) {
	v, ok := s.versionOf(w, r, scope)
	if !ok {
		return
	}
	var q apitypes.ConfigRestoreRequest
	if !decode(w, r, &q, true) {
		return
	}
	c, cancel := reqCtx(r)
	defer cancel()
	out, err := s.d.Config.Restore(c, v.ID, s.change(r, q.BaseHash, q.Comment, q.Force))
	if err != nil {
		s.fail(w, r, err)
		return
	}
	s.outcome(w, r, scope, out, apitypes.ConfigRestore)
}

func (s *Server) restoreProjectVersion(w http.ResponseWriter, r *http.Request) {
	s.restore(w, r, r.PathValue("project"))
}

func (s *Server) restoreServerVersion(w http.ResponseWriter, r *http.Request) { s.restore(w, r, "") }

// ---- deleting a project

// deleteProjectTimeout bounds the deletion of a project: stopping a service takes its whole stop_timeout.
const deleteProjectTimeout = 2 * time.Minute

func (s *Server) deleteProject(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("project")
	policy := apitypes.VolumePolicy(r.URL.Query().Get("volumes"))
	if policy != apitypes.VolumesKeep && policy != apitypes.VolumesDelete {
		writeError(w, apitypes.CodeInvalid, "volumes must be keep or delete: data is never deleted by omission")
		return
	}
	if policy == apitypes.VolumesDelete && s.d.RemoveVolume == nil {
		unavailable(w, "the deletion of volumes")
		return
	}
	c, cancel := contextWithTimeout(r, deleteProjectTimeout)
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
	// What runs is stopped while the engine still knows it: once the file is gone the services have no definition.
	out := apitypes.ProjectDeleted{Stopped: []model.Ref{}, Volumes: []string{}, VolumePolicy: policy}
	removed := map[string]bool{}
	for _, se := range snap.envs {
		pr, err := strconv.Atoi(se.Key)
		if err != nil {
			continue
		}
		if err := s.d.Engine.RemovePreview(c, name, se.Template, pr); err != nil {
			s.fail(w, r, err)
			return
		}
		removed[se.Name] = true
	}
	for _, in := range snap.insts {
		if removed[in.Ref.Env] || snap.status[in.Ref].State == deploy.StateStopped {
			continue
		}
		switch err := s.d.Engine.StopService(c, in.Ref); {
		case err == nil:
			out.Stopped = append(out.Stopped, in.Ref)
		case errors.Is(err, deploy.ErrNotControllable):
		case errors.Is(err, store.ErrNotFound), docker.IsNotFound(err): // never deployed, or its container is gone: nothing runs
		default:
			s.fail(w, r, err)
			return
		}
	}
	if p := projectOf(snap.cfg, name); p != nil {
		for _, env := range p.EnvNames() {
			for _, vol := range volumesOf(p) {
				out.Volumes = append(out.Volumes, "keelson-"+name+"-"+env+"-"+vol)
			}
		}
	}
	if _, err := s.d.Config.DeleteProject(c, name, s.change(r, "", r.URL.Query().Get("comment"), true)); err != nil {
		s.fail(w, r, err)
		return
	}
	// The project is gone whatever happens from here: what cannot be removed is said, and the rest is.
	if err := s.d.Engine.RemoveProject(c, name); err != nil {
		s.d.Logger.Warn("could not remove every container of a deleted project", "project", name, "err", err)
	}
	if s.d.RemoveNetwork != nil {
		if err := s.d.RemoveNetwork(c, name); err != nil { // an empty network costs nothing: the project is deleted all the same
			s.d.Logger.Warn("could not remove the network of a deleted project", "project", name, "err", err)
		}
	}
	if policy == apitypes.VolumesDelete {
		declared := out.Volumes
		out.Volumes = []string{}
		for _, v := range declared {
			switch removed, err := s.d.RemoveVolume(c, v); {
			case err != nil:
				s.d.Logger.Warn("could not delete a volume of a deleted project", "project", name, "volume", v, "err", err)
				out.VolumesLeft = append(out.VolumesLeft, v)
			case removed:
				out.Volumes = append(out.Volumes, v)
			}
		}
	}
	s.record(r.Context(), apitypes.EventConfigChanged, model.Ref{Project: name}, apitypes.ConfigChange{Project: name, Source: apitypes.ConfigAPI})
	writeJSON(w, r, http.StatusOK, out)
}
