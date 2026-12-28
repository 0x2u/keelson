package api

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
	"github.com/0x2u/keelson/agent/internal/traffic"
)

const (
	defaultLogTail = 200
	maxLogTail     = 10000
)

func (s *Server) serviceRoutes(h map[string]http.HandlerFunc) {
	h["GET /v2/projects/{project}/services"] = s.listServices
	h["GET /v2/services/{ref}"] = s.getService
	h["GET /v2/services/{ref}/logs"] = s.serviceLogs
	h["GET /v2/services/{ref}/logs/search"] = s.searchLogs
	h["GET /v2/services/{ref}/logs/past"] = s.pastLogs
	h["GET /v2/services/{ref}/logs/past/{id}"] = s.pastLog
	h["GET /v2/services/{ref}/stats"] = s.serviceStats
	h["GET /v2/services/{ref}/stats/stream"] = s.serviceStatsStream
	h["GET /v2/services/{ref}/availability"] = s.serviceAvailability
	h["POST /v2/services/{ref}/actions"] = s.serviceAction
}

// lookup finds the service of a reference among the declared environments and the generated ones.
func (s *Server) lookup(ctx context.Context, ref model.Ref) (model.Instance, error) {
	envs, err := s.d.Store.Environments(ctx, ref.Project)
	if err != nil {
		return model.Instance{}, err
	}
	cfg := s.d.Config.Current()
	for _, in := range instancesOf(cfg, envs, ref.Project) {
		if in.Ref == ref {
			return in, nil
		}
	}
	// A service another server runs and this one builds (build.on): it is not listed anywhere, but it can be deployed
	// (a commit is built here and handed over) and its image exported.
	for _, in := range cfg.BuildInstances() {
		if in.Ref == ref {
			return in, nil
		}
	}
	return model.Instance{}, store.ErrNotFound
}

// serviceOf answers the reference of the path when it names a service of this server.
func (s *Server) serviceOf(w http.ResponseWriter, r *http.Request, c context.Context) (model.Instance, bool) {
	ref, ok := refOf(w, r)
	if !ok {
		return model.Instance{}, false
	}
	in, err := s.lookup(c, ref)
	if err != nil {
		s.fail(w, r, err)
		return model.Instance{}, false
	}
	return in, true
}

func (s *Server) listServices(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("project")
	cursor, limit, ok := pageArgs(w, r)
	if !ok {
		return
	}
	env, kind := r.URL.Query().Get("env"), r.URL.Query().Get("kind")
	if kind != "" && !validKind(kind) {
		writeError(w, apitypes.CodeInvalid, "unknown kind of service")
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
	var all []apitypes.ServiceView
	for _, in := range snap.insts {
		if (env != "" && in.Ref.Env != env) || (kind != "" && in.Service.Kind != kind) {
			continue
		}
		v, err := s.serviceView(c, snap, in)
		if err != nil {
			s.fail(w, r, err)
			return
		}
		all = append(all, v)
	}
	page, err := pageByKey(all, func(v apitypes.ServiceView) string { return v.Env + "\x00" + v.Service }, cursor, limit)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, r, http.StatusOK, page)
}

func validKind(k string) bool {
	switch apitypes.ServiceKind(k) {
	case apitypes.KindContainer, apitypes.KindStatic, apitypes.KindFiles, apitypes.KindJob, apitypes.KindDatabase:
		return true
	}
	return false
}

// viewOf builds the view of one service.
func (s *Server) viewOf(ctx context.Context, ref model.Ref) (apitypes.ServiceView, error) {
	snap, err := s.snapshot(ctx, ref.Project)
	if err != nil {
		return apitypes.ServiceView{}, err
	}
	in, ok := snap.instance(ref)
	if !ok {
		for _, b := range s.d.Config.Current().BuildInstances() {
			if b.Ref == ref {
				return s.serviceView(ctx, snap, b)
			}
		}
		return apitypes.ServiceView{}, store.ErrNotFound
	}
	return s.serviceView(ctx, snap, in)
}

func (s *Server) getService(w http.ResponseWriter, r *http.Request) {
	ref, ok := refOf(w, r)
	if !ok {
		return
	}
	c, cancel := reqCtx(r)
	defer cancel()
	v, err := s.viewOf(c, ref)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, r, http.StatusOK, v)
}

// ---- containers

var errNoContainer = errors.New("this service has no container: it is not deployed, or it is not a container")

// containerOf finds the container that serves a service, through the labels the agent puts on everything it creates: a
// name is never parsed. When two run (a switch in progress) the running, newest one is the one that serves. A container
// adopted in place has no labels: it is the one the service's state names.
func (s *Server) containerOf(ctx context.Context, ref model.Ref) (string, error) {
	if s.d.Docker == nil {
		return "", errors.New("docker is not wired")
	}
	list, err := s.d.Docker.ListByLabel(ctx, model.LabelProject+"="+ref.Project)
	if err != nil {
		return "", err
	}
	best := -1
	for i, c := range list {
		l := c.Labels
		if l[model.LabelManaged] != "true" || l[model.LabelService] != ref.Service || l[model.LabelEnv] != ref.Env || l[model.LabelRole] != model.RoleService {
			continue
		}
		if best < 0 || (c.State == "running" && list[best].State != "running") || (c.State == list[best].State && c.Created > list[best].Created) {
			best = i
		}
	}
	if best >= 0 {
		return list[best].ID, nil
	}
	st, err := s.d.Store.GetServiceState(ctx, ref)
	if errors.Is(err, store.ErrNotFound) {
		return "", errNoContainer
	}
	if err != nil {
		return "", err
	}
	det, err := s.d.Docker.Inspect(ctx, st.Container)
	if docker.IsNotFound(err) {
		return "", errNoContainer
	}
	if err != nil {
		return "", err
	}
	return det.ID, nil
}

func (s *Server) serviceLogs(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	tail := defaultLogTail
	if v := q.Get("tail"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 0 || n > maxLogTail {
			writeError(w, apitypes.CodeInvalid, "tail must be a number of lines, at most "+strconv.Itoa(maxLogTail))
			return
		}
		tail = n
	}
	opt := docker.LogOptions{Follow: true, Tail: strconv.Itoa(tail)}
	var since time.Time
	if v := q.Get("since"); v != "" {
		t, err := time.Parse(time.RFC3339, v)
		if err != nil {
			writeError(w, apitypes.CodeInvalid, "since must be an RFC 3339 time")
			return
		}
		opt.Since, since = strconv.FormatInt(t.Unix(), 10), t
	}
	only := apitypes.LogStream(q.Get("stream"))
	if only != "" && only != apitypes.LogStdout && only != apitypes.LogStderr {
		writeError(w, apitypes.CodeInvalid, "stream must be stdout or stderr")
		return
	}
	show := apitypes.LogShow(q.Get("show"))
	var ref model.Ref
	var list []running
	switch show {
	case "", apitypes.LogShowOutput, apitypes.LogShowAll:
		var ok bool
		if list, ok = s.containers(w, r); !ok {
			return
		}
		if ref, ok = refOf(w, r); !ok {
			return
		}
	case apitypes.LogShowVisits: // the proxy knows them whether a container runs or not
		c, cancel := reqCtx(r)
		in, ok := s.serviceOf(w, r, c)
		cancel()
		if !ok {
			return
		}
		ref = in.Ref
	default:
		writeError(w, apitypes.CodeInvalid, "show must be output, visits or all")
		return
	}
	release, ok := s.acquire(w)
	if !ok {
		return
	}
	defer release()

	sse := newSSE(w)
	defer sse.keepAlive(r.Context(), apitypes.SSEKeepAlive)()
	var visits *traffic.Visits
	if show == apitypes.LogShowVisits || show == apitypes.LogShowAll {
		var err error
		visits, err = s.visitsOf(r.Context(), ref)
		known := errors.Is(err, traffic.ErrNoAccessLog) || errors.Is(err, traffic.ErrNoHost)
		switch {
		case known && show == apitypes.LogShowVisits:
			// Said in the stream: a browser does not get to read the answer of a stream that is refused.
			_ = sse.send("error", map[string]string{"error": err.Error()})
			return
		case err != nil && !known:
			s.endStream(sse, r, err)
			return
		}
		// Said first: an agent that knows no visits ignores the parameter, and the reader can tell.
		showing := map[string]string{"show": string(show)}
		if err != nil {
			showing = map[string]string{"show": string(apitypes.LogShowOutput), "why": err.Error()}
		}
		if err := sse.send("show", showing); err != nil {
			return
		}
	}
	keep := func(l docker.LogLine) bool {
		if l.Stream == string(apitypes.LogVisit) && l.Time.Before(since) {
			return false
		}
		return only == "" || l.Stream == string(only)
	}
	send := func(l line) error { return sse.send("log", l.view()) }
	if len(list) > 1 || visits != nil {
		s.endStream(sse, r, s.followAll(r.Context(), list, visits, opt, tail, keep, send))
		return
	}
	err := s.d.Docker.Logs(r.Context(), list[0].id, opt, func(l docker.LogLine) error {
		if !keep(l) {
			return nil
		}
		return send(line{l, list[0].replica})
	})
	s.endStream(sse, r, err)
}

// visitsOf returns the visits of a service, as the proxy's access log has them.
func (s *Server) visitsOf(ctx context.Context, ref model.Ref) (*traffic.Visits, error) {
	if s.d.Traffic == nil {
		return nil, traffic.ErrNoAccessLog
	}
	return s.d.Traffic.Visits(ctx, ref)
}

func (s *Server) serviceStatsStream(w http.ResponseWriter, r *http.Request) {
	list, ok := s.containers(w, r)
	if !ok {
		return
	}
	release, ok := s.acquire(w)
	if !ok {
		return
	}
	defer release()
	sse := newSSE(w)
	defer sse.keepAlive(r.Context(), apitypes.SSEKeepAlive)()
	send := func(st docker.Stats) error { return sse.send("stats", statsOf(st)) }
	if len(list) > 1 {
		s.endStream(sse, r, s.sumStats(r.Context(), list, send))
		return
	}
	s.endStream(sse, r, s.d.Docker.Stats(r.Context(), list[0].id, send))
}

// endStream closes an SSE stream: "end" on a clean finish, "error" when the engine stream broke. Nothing is sent when the
// client itself went away.
func (s *Server) endStream(sse *sseWriter, r *http.Request, err error) {
	if r.Context().Err() != nil {
		return
	}
	if err != nil && !errors.Is(err, docker.ErrStop) {
		s.log.Error("stream failed", "path", r.URL.Path, "err", err)
		_ = sse.send("error", map[string]string{"error": "stream interrupted"})
		return
	}
	_ = sse.send("end", struct{}{})
}

// ---- history

func (s *Server) serviceStats(w http.ResponseWriter, r *http.Request) {
	_, span, step, ok := rangeArg(w, r)
	if !ok {
		return
	}
	c, cancel := reqCtx(r)
	defer cancel()
	in, ok := s.serviceOf(w, r, c)
	if !ok {
		return
	}
	points, err := s.d.Store.ServiceStatsHistory(c, in.Ref, s.now().Add(-span), step)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	out := apitypes.StatsHistory{Ref: in.Ref, StepSeconds: int64(step.Seconds()), Points: make([]apitypes.StatsPoint, 0, len(points))}
	for _, p := range points {
		out.Points = append(out.Points, apitypes.StatsPoint{Time: p.Time.UTC(), CPUPercent: p.CPUPercent, CPUMax: p.CPUMax, MemUsage: p.MemUsage, MemMax: p.MemMax, MemLimit: p.MemLimit})
	}
	writeJSON(w, r, http.StatusOK, out)
}

func (s *Server) serviceAvailability(w http.ResponseWriter, r *http.Request) {
	_, span, _, ok := rangeArg(w, r)
	if !ok {
		return
	}
	c, cancel := reqCtx(r)
	defer cancel()
	in, ok := s.serviceOf(w, r, c)
	if !ok {
		return
	}
	now := s.now()
	a, err := s.d.Store.ServiceAvailability(c, in.Ref, now.Add(-span), now)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, r, http.StatusOK, a)
}

// ---- actions

func (s *Server) serviceAction(w http.ResponseWriter, r *http.Request) {
	ref, ok := refOf(w, r)
	if !ok {
		return
	}
	var q apitypes.ActionRequest
	if !decode(w, r, &q, true) {
		return
	}
	c, cancel := contextWithTimeout(r, actionTimeout)
	defer cancel()
	var err error
	switch q.Action {
	case apitypes.ActionStart:
		err = s.d.Engine.StartService(c, ref)
	case apitypes.ActionStop:
		err = s.d.Engine.StopService(c, ref)
	case apitypes.ActionRestart:
		err = s.d.Engine.RestartService(c, ref)
	default:
		writeError(w, apitypes.CodeInvalid, "action must be start, stop or restart")
		return
	}
	if err != nil {
		s.fail(w, r, err)
		return
	}
	noteAuditAction(r, "service."+string(q.Action))
	v, err := s.viewOf(c, ref)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, r, http.StatusOK, v)
}

// actionTimeout bounds a start, stop or restart: a stop waits for the service's stop_timeout.
const actionTimeout = 2 * time.Minute
