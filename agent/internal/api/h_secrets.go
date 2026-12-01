package api

import (
	"net/http"
	"slices"
	"sort"
	"strconv"
	"strings"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/secrets"
	"github.com/0x2u/keelson/agent/internal/store"
)

func (s *Server) secretRoutes(h map[string]http.HandlerFunc) {
	h["GET /v2/secrets"] = s.listSecrets
	h["PUT /v2/secrets"] = s.putSecrets
	h["DELETE /v2/secrets"] = s.deleteSecrets
	h["GET /v2/connections"] = s.listConnections
	h["PUT /v2/connections/{type}/{name}"] = s.putConnection
	h["DELETE /v2/connections/{type}/{name}"] = s.deleteConnection
	h["GET /v2/connections/{type}/{name}/fingerprint"] = s.connectionFingerprint
	h["POST /v2/connections/{type}/{name}/test"] = s.testConnection
}

// ---- secrets

// scopeProject is the project a scope text names, "" for the server's.
func scopeProject(text string) string {
	_, rest, ok := strings.Cut(text, ":")
	if !ok {
		return ""
	}
	project, _, _ := strings.Cut(rest, "/")
	return project
}

// candidateScopes lists the scopes that can hold something: the ones the configuration and the store define.
func candidateScopes(snap *snapshot) []secrets.Scope {
	out := []secrets.Scope{secrets.ServerScope()}
	for _, p := range snap.cfg.Projects {
		out = append(out, secrets.ProjectScope(p.Name))
		for _, env := range p.EnvNames() {
			out = append(out, secrets.EnvScope(p.Name, env))
			if e := p.Environments[env]; e != nil && e.Per == model.PerPullRequest {
				out = append(out, secrets.PreviewScope(p.Name, env))
			}
		}
	}
	for _, in := range snap.insts {
		out = append(out, secrets.ServiceScope(in.Ref))
		if in.Service.Kind == string(apitypes.KindContainer) {
			out = append(out, secrets.BuildScope(in.Ref))
		}
	}
	return out
}

func (s *Server) listSecrets(w http.ResponseWriter, r *http.Request) {
	cursor, limit, ok := pageArgs(w, r)
	if !ok {
		return
	}
	c, cancel := reqCtx(r)
	defer cancel()
	var scopes []secrets.Scope
	if text := r.URL.Query().Get("scope"); text != "" {
		sc, err := secrets.ParseScope(text)
		if err != nil {
			writeError(w, apitypes.CodeInvalid, "the scope is not valid: write it like server, project:shop, env:shop/@staging")
			return
		}
		scopes = []secrets.Scope{sc}
	} else {
		snap, err := s.snapshot(c, "")
		if err != nil {
			s.fail(w, r, err)
			return
		}
		scopes = candidateScopes(snap)
	}
	all := []apitypes.SecretInfo{}
	seen := map[string]bool{}
	for _, sc := range scopes {
		if seen[sc.String()] {
			continue
		}
		seen[sc.String()] = true
		infos, err := s.d.Secrets.List(sc)
		if err != nil {
			s.fail(w, r, err)
			return
		}
		for _, i := range infos {
			all = append(all, apitypes.SecretInfo{Name: i.Name, Scope: i.Scope.String(), UpdatedAt: i.UpdatedAt.UTC()})
		}
	}
	sort.Slice(all, func(i, j int) bool { return secretKey(all[i]) < secretKey(all[j]) })
	page, err := pageByKey(all, secretKey, cursor, limit)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, r, http.StatusOK, page)
}

func secretKey(i apitypes.SecretInfo) string { return i.Scope + "\x00" + i.Name }

// declaredNames are the names a scope may hold: what its project declares, in the file, its environments and its
// services; for the server's scope, what any project declares.
func declaredNames(cfg *model.Config, scopeText string) []string {
	var out []string
	add := func(p *model.Project) {
		out = append(out, p.Secrets...)
		for _, name := range p.EnvNames() {
			if env, _ := p.Effective(name); env != nil {
				out = append(out, env.Secrets...)
				for _, svc := range env.Services {
					if c := svc.Common(); c != nil {
						out = append(out, c.Secrets...)
					}
				}
			}
		}
		for _, svc := range p.Services {
			if c := svc.Common(); c != nil {
				out = append(out, c.Secrets...)
			}
		}
	}
	if project := scopeProject(scopeText); project != "" {
		if p := projectOf(cfg, project); p != nil {
			add(p)
		}
	} else {
		for _, p := range cfg.Projects {
			add(p)
		}
	}
	return uniqueSorted(out)
}

// scopeCovers says a value of the scope reaches the service: the scope is its own, its environment's, its project's, the
// server's, or the preview scope of the template that generated it.
func scopeCovers(scopeText string, in model.Instance) bool {
	switch kind, _, _ := strings.Cut(scopeText, ":"); kind {
	case "server":
		return true
	case "project":
		return scopeProject(scopeText) == in.Ref.Project
	case "env":
		return scopeText == secrets.EnvScope(in.Ref.Project, in.Ref.Env).String()
	case "service":
		return scopeText == secrets.ServiceScope(in.Ref).String()
	case "preview":
		return in.Env.Template != "" && scopeText == secrets.PreviewScope(in.Ref.Project, in.Env.Template).String()
	}
	return false // a build scope holds variables of builds: nothing is stale
}

// staleBy lists the services a change of the names in the scope leaves with a value they have not seen.
func staleBy(snap *snapshot, scopeText string, names []string) []model.Ref {
	out := []model.Ref{}
	seen := map[model.Ref]bool{}
	for _, name := range names {
		for _, ref := range secrets.SecretUsers(snap.cfg, name) {
			if seen[ref] {
				continue
			}
			if in, ok := snap.instance(ref); ok && scopeCovers(scopeText, in) {
				seen[ref] = true
				out = append(out, ref)
			}
		}
		// A generated environment is not in the files: its services receive the names their template's services list.
		for _, in := range snap.insts {
			if in.Env.Template == "" || seen[in.Ref] || !scopeCovers(scopeText, in) {
				continue
			}
			if c := in.Service.Common(); c != nil && slices.Contains(c.Secrets, name) {
				seen[in.Ref] = true
				out = append(out, in.Ref)
			}
		}
	}
	slices.SortFunc(out, func(a, b model.Ref) int { return strings.Compare(a.String(), b.String()) })
	return out
}

// secretsDone answers a change that was applied, and tells the stream: names only.
func (s *Server) secretsDone(w http.ResponseWriter, r *http.Request, scopeText string, res secrets.Result) {
	c, cancel := reqCtx(r)
	defer cancel()
	out := apitypes.SecretsResult{Changed: nonNil(res.Changed), Removed: nonNil(res.Removed), Stale: []model.Ref{}}
	if len(res.Changed)+len(res.Removed) > 0 {
		snap, err := s.snapshot(c, scopeProject(scopeText))
		if err != nil {
			s.fail(w, r, err)
			return
		}
		out.Stale = staleBy(snap, scopeText, append(slices.Clone(res.Changed), res.Removed...))
		s.record(r.Context(), apitypes.EventSecretsChanged, model.Ref{Project: scopeProject(scopeText)},
			apitypes.SecretsChanged{Scope: scopeText, Changed: out.Changed, Removed: out.Removed})
	}
	writeJSON(w, r, http.StatusOK, out)
}

func (s *Server) putSecrets(w http.ResponseWriter, r *http.Request) {
	var q apitypes.SecretsChange
	if !decode(w, r, &q, true) {
		return
	}
	sc, err := secrets.ParseScope(q.Scope)
	if err != nil {
		writeError(w, apitypes.CodeInvalid, "the scope is not valid: write it like server, project:shop, env:shop/@staging")
		return
	}
	if len(q.Set) == 0 && len(q.Unset) == 0 {
		writeError(w, apitypes.CodeInvalid, "nothing to set or unset")
		return
	}
	cfg := s.d.Config.Current()
	if project := scopeProject(q.Scope); project != "" && projectOf(cfg, project) == nil {
		s.fail(w, r, store.ErrNotFound)
		return
	}
	// Only the scope and the counts are audited, never a name's value: the request body is not kept.
	noteAudit(r, q.Scope)
	if len(q.Set) == 0 {
		noteAuditAction(r, "secrets.unset")
	}
	res, err := s.d.Secrets.Apply(sc, declaredNames(cfg, q.Scope), secrets.Change{Set: q.Set, Unset: q.Unset})
	if err != nil {
		s.fail(w, r, err)
		return
	}
	s.secretsDone(w, r, q.Scope, res)
}

func (s *Server) deleteSecrets(w http.ResponseWriter, r *http.Request) {
	text := r.URL.Query().Get("scope")
	if text == "" {
		writeError(w, apitypes.CodeInvalid, "scope names what is deleted")
		return
	}
	sc, err := secrets.ParseScope(text)
	if err != nil {
		writeError(w, apitypes.CodeInvalid, "the scope is not valid: write it like server, project:shop, env:shop/@staging")
		return
	}
	noteAudit(r, text)
	infos, err := s.d.Secrets.List(sc)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	if _, err := s.d.Secrets.Delete(sc); err != nil {
		s.fail(w, r, err)
		return
	}
	removed := make([]string, 0, len(infos))
	for _, i := range infos {
		removed = append(removed, i.Name)
	}
	s.secretsDone(w, r, text, secrets.Result{Removed: removed})
}

// ---- connections

func connectionType(name string) (model.ConnectionType, bool) {
	for _, t := range model.ConnectionTypes() {
		if t.Name == name {
			return t, true
		}
	}
	return model.ConnectionType{}, false
}

// connectionView describes one connection: the non-secret half the file defines, which secret fields have a value and who
// uses it.
func (s *Server) connectionView(cfg *model.Config, name string, info *secrets.ConnectionInfo, used map[string][]model.Ref) apitypes.ConnectionView {
	typ, _, _ := strings.Cut(name, "/")
	v := apitypes.ConnectionView{Name: name, Type: typ, Fields: map[string]string{}, SecretsSet: []string{}, Missing: []string{}, UsedBy: nonNil(used[name])}
	if def := cfg.Server.Connections[name]; def != nil {
		v.Defined = true
		for k, val := range def.Fields {
			v.Fields[k] = val
		}
		for k, val := range def.Values {
			v.Fields[k] = val
		}
	}
	if info != nil {
		v.SecretsSet = nonNil(info.Set)
		sort.Strings(v.SecretsSet)
		at := info.UpdatedAt.UTC()
		v.UpdatedAt = &at
		if fp, err := s.d.Secrets.Fingerprint(name); err == nil {
			v.Fingerprint = fp
		}
	}
	if t, ok := connectionType(typ); ok && !t.Free {
		for _, f := range t.Fields {
			if f.Secret && f.Required && !slices.Contains(v.SecretsSet, f.Name) {
				v.Missing = append(v.Missing, f.Name)
			}
		}
	}
	return v
}

func (s *Server) listConnections(w http.ResponseWriter, r *http.Request) {
	cursor, limit, ok := pageArgs(w, r)
	if !ok {
		return
	}
	cfg := s.d.Config.Current()
	infos, err := s.d.Secrets.ListConnections()
	if err != nil {
		s.fail(w, r, err)
		return
	}
	stored := map[string]*secrets.ConnectionInfo{}
	names := map[string]bool{}
	for i := range infos {
		stored[infos[i].Name] = &infos[i]
		names[infos[i].Name] = true
	}
	for n := range cfg.Server.Connections {
		names[n] = true
	}
	used := secrets.Usage(cfg)
	all := []apitypes.ConnectionView{}
	for n := range names {
		all = append(all, s.connectionView(cfg, n, stored[n], used))
	}
	sort.Slice(all, func(i, j int) bool { return all[i].Name < all[j].Name })
	page, err := pageByKey(all, func(v apitypes.ConnectionView) string { return v.Name }, cursor, limit)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, r, http.StatusOK, page)
}

// connectionName reads "<type>/<name>" of the path; the type must be one the agent knows.
func connectionName(w http.ResponseWriter, r *http.Request) (string, bool) {
	typ, name := r.PathValue("type"), r.PathValue("name")
	if _, ok := connectionType(typ); !ok {
		writeError(w, apitypes.CodeInvalid, "unknown connection type "+typ)
		return "", false
	}
	return typ + "/" + name, true
}

// storedConnection finds the stored half of a connection, nil when there is none.
func (s *Server) storedConnection(name string) (*secrets.ConnectionInfo, error) {
	infos, err := s.d.Secrets.ListConnections()
	if err != nil {
		return nil, err
	}
	for i := range infos {
		if infos[i].Name == name {
			return &infos[i], nil
		}
	}
	return nil, nil
}

func (s *Server) connectionsChanged() {
	if s.d.OnConnectionsChanged != nil {
		s.d.OnConnectionsChanged()
	}
}

func (s *Server) putConnection(w http.ResponseWriter, r *http.Request) {
	name, ok := connectionName(w, r)
	if !ok {
		return
	}
	var q apitypes.ConnectionPut
	if !decode(w, r, &q, true) {
		return
	}
	if err := s.d.Secrets.PutConnection(name, q.Secrets); err != nil {
		s.fail(w, r, err)
		return
	}
	s.connectionsChanged()
	s.record(r.Context(), apitypes.EventConnectionChanged, model.Ref{}, apitypes.ConnectionChanged{Name: name})
	info, err := s.storedConnection(name)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	cfg := s.d.Config.Current()
	writeJSON(w, r, http.StatusOK, s.connectionView(cfg, name, info, secrets.Usage(cfg)))
}

func (s *Server) deleteConnection(w http.ResponseWriter, r *http.Request) {
	name, ok := connectionName(w, r)
	if !ok {
		return
	}
	if users := secrets.Usage(s.d.Config.Current())[name]; len(users) > 0 {
		writeError(w, apitypes.CodeConflict, "the connection is used by "+users[0].String()+" and "+plural(len(users)-1, "other")+": remove the use first")
		return
	}
	deleted, err := s.d.Secrets.DeleteConnection(name)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	if !deleted {
		s.fail(w, r, secrets.ErrNotFound)
		return
	}
	s.connectionsChanged()
	s.record(r.Context(), apitypes.EventConnectionChanged, model.Ref{}, apitypes.ConnectionChanged{Name: name, Deleted: true})
	w.WriteHeader(http.StatusNoContent)
}

func plural(n int, what string) string {
	if n == 1 {
		return "1 " + what
	}
	return strconv.Itoa(n) + " " + what + "s"
}

func (s *Server) connectionFingerprint(w http.ResponseWriter, r *http.Request) {
	name, ok := connectionName(w, r)
	if !ok {
		return
	}
	info, err := s.storedConnection(name)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	if info == nil {
		s.fail(w, r, secrets.ErrNotFound)
		return
	}
	fp, err := s.d.Secrets.Fingerprint(name)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, r, http.StatusOK, apitypes.ConnectionFingerprint{Name: name, Fingerprint: fp, UpdatedAt: info.UpdatedAt.UTC()})
}

func (s *Server) testConnection(w http.ResponseWriter, r *http.Request) {
	name, ok := connectionName(w, r)
	if !ok {
		return
	}
	info, err := s.storedConnection(name)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	if _, defined := s.d.Config.Current().Server.Connections[name]; info == nil && !defined {
		s.fail(w, r, secrets.ErrNotFound)
		return
	}
	typ, _ := connectionType(r.PathValue("type"))
	if !typ.Probe || s.d.ProbeConnection == nil {
		writeJSON(w, r, http.StatusOK, apitypes.ConnectionTestResult{Reason: apitypes.ProbeUnsupported})
		return
	}
	c, cancel := contextWithTimeout(r, probeTimeout)
	defer cancel()
	writeJSON(w, r, http.StatusOK, s.d.ProbeConnection(c, name))
}
