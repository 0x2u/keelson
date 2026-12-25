package deploy

// Services that take the updates of their image by themselves (on.image_update).
//
// The watch of the registries (imagewatch) says what an image name has now; this decides, for each service with a policy,
// whether that is deployed, and deploys it through the path of every deployment. An update is always deployed as
// "repository:tag@sha256:…": the tag says what is followed, the digest which image ran, so that a rebuild of a tag is a
// version of its own and a rollback goes back to the image that served.
//
// What a policy remembers (when it first saw an update, what it does not try again) is kept in a file of the data
// directory: the history it is read from is pruned one day.

import (
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/imagewatch"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/schedule"
	"github.com/0x2u/keelson/agent/internal/store"
)

const (
	// imageUpdateEvery is how often the policies are looked at: an update starts within that time of its window opening.
	imageUpdateEvery = time.Minute
	// imageUpdateActor is who asks for the deployment: the agent, on its own.
	imageUpdateActor = "agent"
	imageLedgerFile  = "image-update-policy.json"
	// imageHistory is how many deployments of a service are read, imageKept how many entries of each kind are remembered.
	imageHistory = 100
	imageKept    = 100
	// imageRetryAfter is when an update that did not get to run is tried again: the registry was down, the image could not
	// be checked, an input was missing. That says nothing about the image.
	imageRetryAfter = 24 * time.Hour
)

// ImageOffers says what the registries have for a followed image name (*imagewatch.Watcher).
type ImageOffers interface {
	Offer(name string) (imagewatch.Offer, bool)
}

// ImagePlan is what the policy of a service does next, or why it does nothing. A service that could have a policy and has
// none has only its Ref.
type ImagePlan struct {
	Ref          model.Ref
	Policy       string
	Status       apitypes.ImagePolicyStatus
	Version      string
	At           time.Time
	DeploymentID string
}

type imageUpdates struct {
	mu     sync.Mutex
	offers ImageOffers
	// ledger is by Ref.String(); nil until the file is read.
	ledger map[string]*imageLedger
	dirty  bool
}

// imageLedger is what is remembered of one service.
type imageLedger struct {
	// Seen is when each update ("repository:tag@digest") was first offered.
	Seen map[string]time.Time `json:"seen,omitempty"`
	// Refused are the images not to deploy again, by digest (by "repository:tag" when the digest is not known).
	Refused map[string]imageRefusal `json:"refused,omitempty"`
}

type imageRefusal struct {
	// Deployment is the one that failed, or the one a person went back with (Held).
	Deployment string    `json:"deployment"`
	Held       bool      `json:"held,omitempty"`
	At         time.Time `json:"at"`
}

// SetImageOffers gives the engine what the registries say; without it no policy takes anything. It is called before the
// engine is used.
func (e *Engine) SetImageOffers(o ImageOffers) { e.images.offers = o }

// imagePolicy is the policy of an instance, nil when it takes no update by itself.
func imagePolicy(in Instance) *model.ImageUpdateTrigger {
	if on := effectiveTriggers(in); on != nil && fromRegistry(in) {
		return on.ImageUpdate
	}
	return nil
}

// fromRegistry says the instance is a container this server runs from an image it does not build.
func fromRegistry(in Instance) bool {
	ct := in.Container()
	return ct != nil && ct.Image != "" && ct.Build == nil && !in.BuildOnly
}

func (e *Engine) instances() []Instance {
	cfg := e.config()
	var out []Instance
	for _, in := range cfg.Instances() {
		out = append(out, Instance{Instance: in, Server: cfg.Server})
	}
	return out
}

// served is what serves a service, as a policy follows it.
type served struct {
	state  store.ServiceState
	detail stateDetail
	repo   string
	tag    string
	digest string
}

// followable says the version is a tag of the image the file names.
func (s served) followable(in Instance) bool {
	repo, _ := repository(in)
	return !s.detail.Built && s.tag != "" && s.repo == repo
}

func (e *Engine) served(ctx context.Context, ref model.Ref) (served, error) {
	st, err := e.st.GetServiceState(ctx, ref)
	if err != nil {
		return served{}, err
	}
	s := served{state: st, tag: imageTag(st.Version)}
	_ = json.Unmarshal(st.Detail, &s.detail)
	var tagOrDigest string
	s.repo, tagOrDigest = splitImage(st.Version)
	s.digest = s.detail.Digest
	if strings.Contains(st.Version, "@") {
		s.digest = tagOrDigest
	}
	return s, nil
}

// servingDigests are the names the registry may give the image that serves: the one recorded, and those the engine knows
// the container's image by.
func (e *Engine) servingDigests(ctx context.Context, s served) []string {
	var out []string
	if s.digest != "" {
		out = append(out, s.digest)
	}
	det, err := e.eng.Inspect(ctx, s.state.Container)
	if err != nil || det.ImageID == "" {
		return out
	}
	refs, err := e.eng.ImageRepoDigests(ctx, det.ImageID)
	if err != nil {
		return out
	}
	for _, r := range refs {
		if _, d, ok := strings.Cut(r, "@"); ok {
			out = append(out, d)
		}
	}
	return out
}

// FollowedImages are the image names the policies of this server follow: the tag that serves, or the file's while nothing
// was deployed.
func (e *Engine) FollowedImages(ctx context.Context) []string {
	var out []string
	for _, in := range e.instances() {
		if imagePolicy(in) == nil {
			continue
		}
		name := ""
		switch s, err := e.served(ctx, in.Ref); {
		case errors.Is(err, store.ErrNotFound):
			if repo, tag := repository(in); tag != "" {
				name = repo + ":" + tag
			}
		case err != nil:
			e.log.Warn("could not read what serves", "service", in.Ref.String(), "err", err)
		case s.followable(in):
			name = s.repo + ":" + s.tag
		}
		if name != "" && !slices.Contains(out, name) {
			out = append(out, name)
		}
	}
	return out
}

// ImagePlans says what each policy does next, and names the services that could have one. One update runs at a time on a
// server: of those that are due, the first is, and the others are queued behind it.
func (e *Engine) ImagePlans(ctx context.Context) ([]ImagePlan, error) {
	u := &e.images
	u.mu.Lock()
	defer u.mu.Unlock()
	u.load(e)
	busy, err := e.updating(ctx)
	if err != nil {
		return nil, err
	}
	var out []ImagePlan
	for _, in := range e.instances() {
		p := imagePolicy(in)
		if p == nil {
			// Turning a policy on writes it on the service, which an environment with triggers of its own does not read.
			if fromRegistry(in) && in.Env.On == nil {
				out = append(out, ImagePlan{Ref: in.Ref})
			}
			continue
		}
		plan, err := e.imagePlan(ctx, in, p)
		if err != nil {
			return nil, err
		}
		if plan.Status == apitypes.PolicyDue {
			if busy {
				plan.Status = apitypes.PolicyQueued
			}
			busy = true
		}
		out = append(out, plan)
	}
	u.save(e)
	return out, nil
}

// updating says a deployment the policies asked for runs or is about to: one that waits for an approval does not.
func (e *Engine) updating(ctx context.Context) (bool, error) {
	for _, status := range []string{store.StatusRunning, store.StatusPending} {
		page, err := e.st.ListDeployments(ctx, store.DeploymentFilter{Trigger: TriggerImageUpdate, Status: status}, "", imageKept)
		if err != nil {
			return false, err
		}
		if slices.ContainsFunc(page.Items, func(d store.Deployment) bool { return d.WaitingFor != store.WaitApproval }) {
			return true, nil
		}
	}
	return false, nil
}

// RunImageUpdates deploys what the policies take, until ctx ends.
func (e *Engine) RunImageUpdates(ctx context.Context) {
	for {
		select {
		case <-ctx.Done():
			return
		case <-time.After(imageUpdateEvery):
		}
		e.updateImages(ctx)
	}
}

// updateImages starts the update that is due, one at most.
func (e *Engine) updateImages(ctx context.Context) {
	plans, err := e.ImagePlans(ctx)
	if err != nil {
		if ctx.Err() == nil {
			e.log.Warn("could not look at the image update policies", "err", err)
		}
		return
	}
	for _, p := range plans {
		if p.Status != apitypes.PolicyDue {
			continue
		}
		in, err := e.instance(ctx, p.Ref)
		if err == nil {
			var id string
			id, _, err = e.start(ctx, in, Request{Version: p.Version, Trigger: TriggerImageUpdate, Actor: imageUpdateActor}, nil, Detail{})
			if err == nil {
				e.auditImageUpdate(p, id)
				return
			}
		}
		e.log.Warn("could not start the update of an image", "service", p.Ref.String(), "version", p.Version, "err", err)
		return
	}
}

func (e *Engine) auditImageUpdate(p ImagePlan, id string) {
	err := e.st.AddAudit(context.Background(), store.AuditEntry{
		At: e.now(), Actor: imageUpdateActor, Method: "AGENT", Path: "/v2/services/" + p.Ref.String() + "/deployments",
		Action: TriggerImageUpdate, Status: http.StatusOK, Detail: p.Version + " (deployment " + id + ", policy " + p.Policy + ")",
	})
	if err != nil {
		e.log.Warn("could not record an image update in the audit log", "service", p.Ref.String(), "err", err)
	}
}

// candidate is an image a policy could take.
type candidate struct{ tag, digest string }

// candidates are what a policy may take of an offer, the one it prefers first, and the tag that is further than it goes
// when there is one. serving are the digests of what runs: without any, a rebuild cannot be told.
func candidates(level string, o imagewatch.Offer, tag string, serving []string) (within []candidate, beyond string) {
	add := func(t, digest string) {
		if t != "" && digest != "" && !slices.ContainsFunc(within, func(c candidate) bool { return c.tag == t }) {
			within = append(within, candidate{t, digest})
		}
	}
	if level == model.UpdateMinor {
		add(o.Minor.Name, o.Minor.Digest)
	}
	if level != model.UpdateDigest {
		add(o.Patch.Name, o.Patch.Digest)
	}
	if len(serving) > 0 && !slices.Contains(serving, o.Digest) {
		add(tag, o.Digest)
	}
	switch {
	case o.Major != "":
		beyond = o.Major
	case level != model.UpdateMinor && o.Minor.Name != "" && (level == model.UpdateDigest || o.Minor.Name != o.Patch.Name):
		beyond = o.Minor.Name
	}
	return within, beyond
}

// imagePlan decides what the policy of one service does. The caller holds e.images.mu.
func (e *Engine) imagePlan(ctx context.Context, in Instance, policy *model.ImageUpdateTrigger) (ImagePlan, error) {
	u := &e.images
	plan := ImagePlan{Ref: in.Ref, Policy: policy.Policy}
	with := func(status apitypes.ImagePolicyStatus) (ImagePlan, error) {
		plan.Status = status
		return plan, nil
	}
	page, err := e.st.ListDeployments(ctx, store.DeploymentFilter{Project: in.Ref.Project, Service: in.Ref.Service, Env: in.Ref.Env}, "", imageHistory)
	if err != nil {
		return plan, err
	}
	h := u.of(in.Ref)
	u.dirty = h.harvest(page.Items) || u.dirty
	s, err := e.served(ctx, in.Ref)
	deployed := err == nil
	if err != nil && !errors.Is(err, store.ErrNotFound) {
		return plan, err
	}

	// What the registry offers is remembered whatever the service does: min_age counts from the first sight.
	var offer imagewatch.Offer
	var within []candidate
	var beyond string
	known := false
	now := e.now().UTC()
	if deployed && s.followable(in) && u.offers != nil {
		if offer, known = u.offers.Offer(s.repo + ":" + s.tag); known {
			within, beyond = candidates(policy.Policy, offer, s.tag, e.servingDigests(ctx, s))
			for _, c := range within {
				version := s.repo + ":" + c.tag + "@" + c.digest
				if _, ok := h.Seen[version]; !ok {
					h.Seen[version], u.dirty = now, true
				}
			}
		}
	}

	switch {
	case !in.Enabled():
		return with(apitypes.PolicyStopped)
	case !deployed:
		return with(apitypes.PolicyNotDeployed)
	case !s.followable(in):
		return with(apitypes.PolicyPinned)
	}
	for _, d := range page.Items {
		switch {
		case store.Final(d.Status):
			continue
		case d.WaitingFor == store.WaitApproval:
			plan.DeploymentID, plan.Version = d.ID, d.Version
			return with(apitypes.PolicyApproval)
		case d.Trigger == TriggerImageUpdate:
			plan.DeploymentID, plan.Version = d.ID, d.Version
			return with(apitypes.PolicyUpdating)
		}
		plan.DeploymentID = d.ID
		return with(apitypes.PolicyBusy)
	}
	if e.busyRef(in.Ref) {
		return with(apitypes.PolicyBusy)
	}
	a, err := e.activator(in)
	if err != nil {
		return plan, err
	}
	sv, err := a.Serving(ctx, in)
	if err != nil {
		return plan, err
	}
	if !sv.Present || !sv.Running || sv.Restarting {
		return with(apitypes.PolicyStopped)
	}
	if !known || offer.CheckedAt.IsZero() || offer.Unlisted {
		return with(apitypes.PolicyUnchecked)
	}

	var window *schedule.Window
	if policy.Window != nil {
		w, err := policy.Window.Parse()
		if err != nil {
			return plan, err
		}
		window = &w
	}
	var minAge time.Duration
	if policy.MinAge != nil {
		minAge = policy.MinAge.Std()
	}
	var later, refused *ImagePlan
	for _, c := range within {
		next := plan
		next.Version = s.repo + ":" + c.tag + "@" + c.digest
		if r, ok := h.refusal(c.digest, s.repo+":"+c.tag); ok {
			next.Status, next.DeploymentID = apitypes.PolicyFailed, r.Deployment
			if r.Held {
				next.Status = apitypes.PolicyHeld
			}
			if refused == nil {
				refused = &next
			}
			continue
		}
		from, status := h.Seen[next.Version].Add(minAge), apitypes.PolicyYoung
		if i := slices.IndexFunc(page.Items, func(d store.Deployment) bool { return d.Version == next.Version }); i >= 0 && neverRan(page.Items[i]) {
			if again := page.Items[i].FinishedAt.Add(imageRetryAfter); again.After(from) {
				from, status, next.DeploymentID = again, apitypes.PolicyRetry, page.Items[i].ID
			}
		}
		notYet := from.After(now)
		if !notYet {
			from, next.DeploymentID = now, ""
		}
		next.At = from
		if window != nil {
			next.At = window.From(from).UTC()
		}
		switch {
		case notYet:
			if next.Status = status; later == nil {
				later = &next
			}
			continue
		case window != nil && !window.Open(now):
			next.Status = apitypes.PolicyScheduled
		default:
			next.Status, next.At = apitypes.PolicyDue, time.Time{}
		}
		return next, nil
	}
	switch {
	case later != nil:
		return *later, nil
	case refused != nil:
		return *refused, nil
	case beyond != "":
		plan.Version = beyond
		return with(apitypes.PolicyBeyond)
	}
	return with(apitypes.PolicyCurrent)
}

func (h *imageLedger) refusal(digest, name string) (imageRefusal, bool) {
	r, ok := h.Refused[digest]
	if !ok {
		r, ok = h.Refused[name]
	}
	return r, ok
}

// harvest reads in the history what must not be deployed again, and reports whether it learnt something. An update that
// failed, was rolled back, was cancelled or rejected is not tried again. What a person went back from (a rollback, a
// deployment of an earlier version) is not taken, nor what was already on offer then: going back is a choice, which only
// a later update undoes.
func (h *imageLedger) harvest(history []store.Deployment) (learnt bool) {
	refuse := func(key string, d store.Deployment, held bool) {
		if _, ok := h.Refused[key]; ok || key == "" {
			return
		}
		at := d.CreatedAt
		if d.FinishedAt != nil {
			at = *d.FinishedAt
		}
		h.Refused[key], learnt = imageRefusal{Deployment: d.ID, Held: held, At: at}, true
	}
	for i, d := range history {
		if neverRan(d) {
			continue
		}
		switch d.Status {
		case store.StatusFailed, store.StatusRolledBack, store.StatusRollbackFailed:
			// One that failed before its image was known says nothing about an image.
			refuse(deploymentDigest(d), d, false)
		case store.StatusCancelled:
			// Only a person's "no" counts, not an update that was superseded or could not be asked about.
			if d.Trigger == TriggerImageUpdate && (strings.HasPrefix(d.Error, "cancelled") || strings.HasPrefix(d.Error, "rejected")) {
				refuse(deploymentDigest(d), d, false)
			}
		case store.StatusSucceeded:
			prev := d.PreviousVersion
			if d.Trigger == TriggerImageUpdate || prev == "" || prev == d.Version || d.FinishedAt == nil ||
				(d.Trigger != TriggerRollback && !imagewatch.Older(imageTag(d.Version), imageTag(prev))) {
				continue
			}
			digest := ""
			if _, after, ok := strings.Cut(prev, "@"); ok {
				digest = after
			} else if j := slices.IndexFunc(history[i+1:], func(o store.Deployment) bool { return o.Status == store.StatusSucceeded && o.Version == prev }); j >= 0 {
				digest = deploymentDigest(history[i+1+j])
			}
			if digest == "" {
				digest, _, _ = strings.Cut(prev, "@")
			}
			refuse(digest, d, true)
			for version, seen := range h.Seen {
				if _, offered, ok := strings.Cut(version, "@"); ok && seen.Before(*d.FinishedAt) {
					refuse(offered, d, true)
				}
			}
		}
	}
	return learnt
}

// neverRan says a deployment ended before its image was run or found wanting: an input of the service was missing, or the
// image could not be fetched or checked.
func neverRan(d store.Deployment) bool {
	if d.FinishedAt == nil {
		return false
	}
	return d.Status == store.StatusBlocked || d.Status == store.StatusFailed && !strings.Contains(d.Error, refusedByGate) &&
		slices.ContainsFunc(d.Steps, func(s store.Step) bool {
			return (s.Name == store.StepBuild || s.Name == store.StepScan) && s.Status == store.StepFailed
		})
}

// deploymentDigest is the digest of the image a deployment ran, "" when it has none: an image built here, or one that was
// never fetched.
func deploymentDigest(d store.Deployment) string {
	if _, digest, ok := strings.Cut(d.Version, "@"); ok {
		return digest
	}
	var detail Detail
	_ = json.Unmarshal(d.Detail, &detail)
	if detail.Built {
		return ""
	}
	return detail.Digest
}

// of is the ledger of a service; the caller holds the lock.
func (u *imageUpdates) of(ref model.Ref) *imageLedger {
	h := u.ledger[ref.String()]
	if h == nil {
		h = &imageLedger{}
		u.ledger[ref.String()] = h
	}
	if h.Seen == nil {
		h.Seen = map[string]time.Time{}
	}
	if h.Refused == nil {
		h.Refused = map[string]imageRefusal{}
	}
	return h
}

// load reads the file once; the caller holds the lock. A file that cannot be read loses the first sights, and the
// refusals the history no longer has.
func (u *imageUpdates) load(e *Engine) {
	if u.ledger != nil {
		return
	}
	u.ledger = map[string]*imageLedger{}
	if e.o.DataDir == "" {
		return
	}
	b, err := os.ReadFile(filepath.Join(e.o.DataDir, imageLedgerFile))
	if err == nil {
		err = json.Unmarshal(b, &u.ledger)
	}
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		e.log.Warn("what the image update policies remembered could not be read", "err", err)
		u.ledger = map[string]*imageLedger{}
	}
}

// save writes what was learnt; the caller holds the lock. It is tried again the next time when it fails.
func (u *imageUpdates) save(e *Engine) {
	if !u.dirty || e.o.DataDir == "" {
		return
	}
	for _, h := range u.ledger {
		if h == nil {
			continue
		}
		trimOldest(h.Seen, func(t time.Time) time.Time { return t })
		trimOldest(h.Refused, func(r imageRefusal) time.Time { return r.At })
	}
	b, err := json.Marshal(u.ledger)
	if err == nil {
		file := filepath.Join(e.o.DataDir, imageLedgerFile)
		if err = os.WriteFile(file+".tmp", b, 0o600); err == nil {
			err = os.Rename(file+".tmp", file)
		}
	}
	if err != nil {
		e.log.Warn("could not record what the image update policies remember", "err", err)
		return
	}
	u.dirty = false
}

// trimOldest keeps the most recent entries of a map.
func trimOldest[V any](m map[string]V, at func(V) time.Time) {
	if len(m) <= imageKept {
		return
	}
	keys := slices.SortedFunc(maps.Keys(m), func(a, b string) int { return at(m[a]).Compare(at(m[b])) })
	for _, k := range keys[:len(keys)-imageKept] {
		delete(m, k)
	}
}
