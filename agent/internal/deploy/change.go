package deploy

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/0x2u/keelson/agent/internal/build"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/steps"
	"github.com/0x2u/keelson/agent/internal/store"
)

// Triggers recorded on the deployments a change starts.
const (
	TriggerPush     = "push"
	TriggerTag      = "tag"
	TriggerWorkflow = "workflow"
)

// Change is something that happened to the code of a project, as the forge or the dashboard reports it: a push of a branch,
// a tag, a workflow that succeeded. It is what the `on` triggers of the files are matched against.
type Change struct {
	// Project is the project it concerns; when empty the project whose source repository is Repo.
	Project string
	// Repo is "owner/name" on the provider.
	Repo string
	// Branch is the branch pushed, or the branch the workflow ran for. Tag is the tag pushed. SHA is the commit.
	Branch string
	Tag    string
	SHA    string
	// Paths are the files the change touched, "/" separated and relative to the repository; empty when not known, in
	// which case the `paths` filters of the triggers cannot tell and let the change through.
	Paths []string
	// Workflow is the name of the CI workflow that succeeded, for a change that is one.
	Workflow string
	Actor    string
	// CommittedAt is when the code was committed, for the lead time.
	CommittedAt *time.Time
	// Source says where the code is downloaded from when a service builds it. Its token lives in memory only.
	Source build.Source
}

// ChangeResult is what a change did to one service that could have been touched.
type ChangeResult struct {
	Ref model.Ref `json:"service"`
	// DeploymentID is the deployment started, "" when none was. Pending says it waits for an approval.
	DeploymentID string `json:"deployment_id,omitempty"`
	Pending      bool   `json:"pending,omitempty"`
	// Skipped says why no deployment was started: the triggers do not match, or the service is stopped. Error says why
	// one that matched could not start.
	Skipped string `json:"skipped,omitempty"`
	Error   string `json:"error,omitempty"`
	// Done closes when the deployment ended.
	Done <-chan struct{} `json:"-"`
}

// DeployChange starts a deployment for every service of this server whose triggers the change matches, all with the
// same change id (the commit) so that they are one change to whoever looks, in the order of the service references. A
// service with a manual gate waits for its approval. Services the change does not concern are listed with the reason, so
// that "why was nothing deployed" has an answer. Environments generated for pull requests are not touched: they are made
// by PutPreview.
func (e *Engine) DeployChange(ctx context.Context, ch Change) ([]ChangeResult, error) {
	if e.stopping.Load() {
		return nil, ErrShuttingDown
	}
	cfg := e.config()
	var p *model.Project
	for _, candidate := range cfg.Projects {
		if (ch.Project != "" && candidate.Name == ch.Project) ||
			(ch.Project == "" && ch.Repo != "" && candidate.Source != nil && candidate.Source.Repo == ch.Repo) {
			p = candidate
			break
		}
	}
	if p == nil {
		return nil, fmt.Errorf("%w: no project for the change (project %q, repository %q)", ErrUnknownService, ch.Project, ch.Repo)
	}
	changeID := ch.SHA
	if changeID == "" {
		changeID = store.NewID()
	}
	trigger := TriggerPush
	switch {
	case ch.Workflow != "":
		trigger = TriggerWorkflow
	case ch.Tag != "":
		trigger = TriggerTag
	}

	var out []ChangeResult
	for _, in := range cfg.Instances() {
		if in.Project != p {
			continue
		}
		inst := Instance{Instance: in, Server: cfg.Server}
		res := ChangeResult{Ref: in.Ref}
		if why := matchChange(inst, ch); why != "" {
			res.Skipped = why
			out = append(out, res)
			continue
		}
		if !inst.Enabled() {
			res.Skipped = "the service is stopped (enabled: false)"
			out = append(out, res)
			continue
		}
		req := changeRequest(inst, ch)
		req.Trigger, req.ChangeID = trigger, changeID
		id, done, err := e.Deploy(ctx, in.Ref, req)
		if err != nil {
			res.Error = err.Error()
			out = append(out, res)
			continue
		}
		_, gated := model.ApprovalsOf(inst.Common(), inst.Env)
		res.DeploymentID, res.Done, res.Pending = id, done, gated
		out = append(out, res)
	}
	return out, nil
}

// changeRequest says what the deployment of a service asks for: the commit to build for a service that builds, the tag
// the change names or the commit for a container whose image CI built (tagged with it), the commit for the other kinds.
func changeRequest(in Instance, ch Change) Request {
	req := Request{SHA: ch.SHA, Source: ch.Source, Actor: ch.Actor, Branch: ch.Branch, CommittedAt: ch.CommittedAt}
	ct := in.Container()
	if ct == nil || ct.Build != nil {
		return req
	}
	req.SHA = ""
	req.Tag = ch.Tag
	if req.Tag == "" {
		req.Tag = ch.SHA
	}
	return req
}

// effectiveTriggers are the triggers of a service: those of its environment when it has any (they override the
// service's), else its own.
func effectiveTriggers(in Instance) *model.Triggers {
	if in.Env.On != nil {
		return in.Env.On
	}
	return in.Common().On
}

// matchChange says why the change does not concern the service, "" when it does.
func matchChange(in Instance, ch Change) string {
	on := effectiveTriggers(in)
	if on == nil {
		return "the service has no deployment trigger"
	}
	switch {
	case ch.Workflow != "":
		if on.Workflow != ch.Workflow {
			return fmt.Sprintf("the service does not deploy on the workflow %q", ch.Workflow)
		}
		return branchMatches(in, on, ch.Branch, false)
	case ch.Tag != "":
		if on.Tag == "" {
			return "the service does not deploy on tags"
		}
		if !steps.GlobMatch(on.Tag, ch.Tag) {
			return fmt.Sprintf("the tag %s does not match %q", ch.Tag, on.Tag)
		}
		return ""
	}
	if on.Push == nil {
		return "the service does not deploy on pushes"
	}
	if why := branchMatches(in, on, ch.Branch, true); why != "" {
		return why
	}
	if len(on.Push.Paths) > 0 && len(ch.Paths) > 0 {
		hit := slices.ContainsFunc(ch.Paths, func(file string) bool {
			return slices.ContainsFunc(on.Push.Paths, func(glob string) bool { return steps.GlobMatch(glob, file) })
		})
		if !hit {
			return "no changed file matches the paths " + strings.Join(on.Push.Paths, ", ")
		}
	}
	return ""
}

// branchMatches checks the branch of a push or of a workflow against the trigger: the branches it lists, or, when it
// lists none, the branch the project's source names. A change that names no branch, or a project that names none, is not
// filtered.
func branchMatches(in Instance, on *model.Triggers, branch string, push bool) string {
	var allowed []string
	if push && on.Push != nil {
		allowed = on.Push.Branches
	}
	if len(allowed) == 0 && in.Project.Source != nil && in.Project.Source.Branch != "" {
		allowed = []string{in.Project.Source.Branch}
	}
	if branch == "" || len(allowed) == 0 {
		return ""
	}
	if !slices.ContainsFunc(allowed, func(glob string) bool { return steps.GlobMatch(glob, branch) }) {
		return fmt.Sprintf("the branch %s is not one of %s", branch, strings.Join(allowed, ", "))
	}
	return ""
}
