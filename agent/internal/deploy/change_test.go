package deploy

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"

	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

const changeSHA = "0123456789abcdef0123456789abcdef01234567"

// changeDoc is a project whose services each deploy on something else, with a staging environment whose own triggers
// override theirs.
const changeDoc = `schema: 2
project: shop
source: {provider: github, repo: o/shop, branch: main}
environments:
  production: {server: node-a}
  staging:
    server: node-a
    on: {push: {branches: [develop]}}
services:
  web:
    kind: container
    image: ghcr.io/x/web
    on: {push: {paths: ["web/**"]}}
    run: {strategy: replace, health: {none: true, stable_after: 0s, timeout: 5s, interval: 1ms}}
  api:
    kind: container
    image: ghcr.io/x/api
    on: {push: {paths: ["api/**", "shared/*.go"]}}
    run: {strategy: replace, health: {none: true, stable_after: 0s, timeout: 5s, interval: 1ms}}
  docs:
    kind: container
    image: ghcr.io/x/docs
    on: {tag: "v*"}
    run: {strategy: replace, health: {none: true, stable_after: 0s, timeout: 5s, interval: 1ms}}
  ci:
    kind: container
    image: ghcr.io/x/ci
    on: {workflow: ci.yml}
    run: {strategy: replace, health: {none: true, stable_after: 0s, timeout: 5s, interval: 1ms}}
  manual:
    kind: container
    image: ghcr.io/x/manual
    gate: manual
    on: {push: {}}
    run: {strategy: replace, health: {none: true, stable_after: 0s, timeout: 5s, interval: 1ms}}
  idle:
    kind: container
    image: ghcr.io/x/idle
    run: {strategy: replace, health: {none: true, stable_after: 0s, timeout: 5s, interval: 1ms}}
`

func resultFor(t *testing.T, results []ChangeResult, ref model.Ref) ChangeResult {
	t.Helper()
	for _, res := range results {
		if res.Ref == ref {
			return res
		}
	}
	t.Fatalf("no result for %s in %+v", ref, results)
	return ChangeResult{}
}

// startedOf lists the references a change started a deployment for.
func startedOf(results []ChangeResult) []string {
	var out []string
	for _, res := range results {
		if res.DeploymentID != "" {
			out = append(out, res.Ref.String())
		}
	}
	return out
}

func (r *rig) settle(results []ChangeResult) {
	r.t.Helper()
	for _, res := range results {
		if res.DeploymentID != "" && !res.Pending {
			r.await(res.DeploymentID)
		}
	}
}

func TestAPushDeploysTheServicesItTouchesAndSaysWhyNotTheOthers(t *testing.T) {
	r := newRig(t, changeDoc)
	results, err := r.e.DeployChange(context.Background(), Change{
		Repo: "o/shop", Branch: "main", SHA: changeSHA, Paths: []string{"web/app.go", "README.md"}, Actor: "ci",
	})
	if err != nil {
		t.Fatal(err)
	}
	r.settle(results)

	var started []string
	for _, res := range results {
		if res.Ref.Env == "production" && res.DeploymentID != "" {
			started = append(started, res.Ref.Service)
		}
	}
	if strings.Join(started, ",") != "manual,web" {
		t.Fatalf("started in production: %v (alphabetical order, the manual one waits for approval)", started)
	}
	web := resultFor(t, results, webRef)
	dep := r.get(web.DeploymentID)
	wantStatus(t, dep, store.StatusSucceeded)
	if dep.Trigger != TriggerPush || dep.ChangeID != changeSHA || dep.Branch != "main" || dep.Actor != "ci" || dep.Version != "ghcr.io/x/web:"+changeSHA {
		t.Errorf("deployment: trigger %q change %q branch %q actor %q version %q", dep.Trigger, dep.ChangeID, dep.Branch, dep.Actor, dep.Version)
	}
	manual := resultFor(t, results, model.Of("shop", "manual", "production"))
	if !manual.Pending {
		t.Error("a service with a manual gate must wait for its approval")
	}
	if d := r.get(manual.DeploymentID); d.Status != store.StatusPending || d.WaitingFor != store.WaitApproval || d.ChangeID != changeSHA {
		t.Errorf("the gated deployment: %s waiting for %q, change %q", d.Status, d.WaitingFor, d.ChangeID)
	}
	if grouped, _ := r.st.ChangeDeployments(context.Background(), changeSHA); len(grouped) != 2 {
		t.Errorf("%d deployments share the change id, want 2", len(grouped))
	}

	for service, want := range map[string]string{
		"api":  "no changed file matches",
		"docs": "does not deploy on pushes",
		"ci":   "does not deploy on pushes",
		"idle": "no deployment trigger",
	} {
		if got := resultFor(t, results, model.Of("shop", service, "production")).Skipped; !strings.Contains(got, want) {
			t.Errorf("%s skipped with %q, want %q", service, got, want)
		}
	}
	if got := resultFor(t, results, stagingRef).Skipped; !strings.Contains(got, "main is not one of develop") {
		t.Errorf("staging skipped with %q: its environment's triggers override the services'", got)
	}
}

func TestAPushOfAnotherBranchGoesToTheEnvironmentThatWantsIt(t *testing.T) {
	r := newRig(t, changeDoc)
	results, err := r.e.DeployChange(context.Background(), Change{Project: "shop", Branch: "develop", SHA: changeSHA})
	if err != nil {
		t.Fatal(err)
	}
	if got := resultFor(t, results, webRef).Skipped; !strings.Contains(got, "develop is not one of main") {
		t.Errorf("production skipped with %q", got)
	}
	var staging []string
	for _, res := range results {
		if res.Ref.Env == "staging" && res.DeploymentID != "" {
			staging = append(staging, res.Ref.Service)
		}
	}
	// The environment's trigger is a push to develop: it replaces those of the services, which are all deployed on it.
	if got := strings.Join(staging, ","); got != "api,ci,docs,idle,manual,web" {
		t.Errorf("staging started %v", staging)
	}
	r.settle(results)
}

func TestChangesWithoutKnownFilesPassThePathFilters(t *testing.T) {
	r := newRig(t, changeDoc)
	results, err := r.e.DeployChange(context.Background(), Change{Project: "shop", Branch: "main", SHA: changeSHA})
	if err != nil {
		t.Fatal(err)
	}
	r.settle(results)
	if got := startedOf(results); !slices.Contains(got, "shop/web@production") || !slices.Contains(got, "shop/api@production") {
		t.Errorf("started %v: when the files are not known, the paths cannot say no", got)
	}
}

func TestPathGlobsStandForDirectories(t *testing.T) {
	in := Instance{Instance: model.Instance{
		Project: &model.Project{Source: &model.Source{Branch: "main"}},
		Env:     &model.Env{},
		Service: &model.Service{Spec: &model.Container{Common: model.Common{On: &model.Triggers{Push: &model.PushTrigger{Paths: []string{"server/**", "*.md"}}}}}},
	}}
	for file, want := range map[string]bool{
		"server/a/b.go": true, "server": false, "README.md": true, "docs/README.md": false, "client/x.go": false,
	} {
		got := matchChange(in, Change{Branch: "main", Paths: []string{file}}) == ""
		if got != want {
			t.Errorf("%s: matches %v, want %v", file, got, want)
		}
	}
}

func TestATagDeploysTheServicesThatWatchTags(t *testing.T) {
	r := newRig(t, changeDoc)
	results, err := r.e.DeployChange(context.Background(), Change{Project: "shop", Tag: "v1.2.0", SHA: changeSHA})
	if err != nil {
		t.Fatal(err)
	}
	r.settle(results)
	if got := startedOf(results); len(got) != 1 || got[0] != "shop/docs@production" {
		t.Fatalf("started %v", got)
	}
	dep := r.get(resultFor(t, results, model.Of("shop", "docs", "production")).DeploymentID)
	wantStatus(t, dep, store.StatusSucceeded)
	if dep.Trigger != TriggerTag || dep.Version != "ghcr.io/x/docs:v1.2.0" {
		t.Errorf("trigger %q version %q: the image CI tagged with the release", dep.Trigger, dep.Version)
	}
	if got := resultFor(t, results, webRef).Skipped; !strings.Contains(got, "does not deploy on tags") {
		t.Errorf("web skipped with %q", got)
	}

	other, err := r.e.DeployChange(context.Background(), Change{Project: "shop", Tag: "nightly"})
	if err != nil {
		t.Fatal(err)
	}
	if got := startedOf(other); len(got) != 0 {
		t.Errorf("a tag that does not match started %v", got)
	}
	if got := resultFor(t, other, model.Of("shop", "docs", "production")).Skipped; !strings.Contains(got, `does not match "v*"`) {
		t.Errorf("docs skipped with %q", got)
	}
}

func TestAWorkflowDeploysTheServicesThatWaitForIt(t *testing.T) {
	r := newRig(t, changeDoc)
	results, err := r.e.DeployChange(context.Background(), Change{Project: "shop", Branch: "main", Workflow: "ci.yml", SHA: changeSHA})
	if err != nil {
		t.Fatal(err)
	}
	r.settle(results)
	if got := startedOf(results); len(got) != 1 || got[0] != "shop/ci@production" {
		t.Fatalf("started %v", got)
	}
	if dep := r.get(resultFor(t, results, model.Of("shop", "ci", "production")).DeploymentID); dep.Trigger != TriggerWorkflow {
		t.Errorf("trigger %q", dep.Trigger)
	}
	other, _ := r.e.DeployChange(context.Background(), Change{Project: "shop", Branch: "main", Workflow: "lint.yml"})
	if got := startedOf(other); len(got) != 0 {
		t.Errorf("another workflow started %v", got)
	}
}

func TestAChangeOfAProjectNobodyKnowsIsAnError(t *testing.T) {
	r := newRig(t, changeDoc)
	if _, err := r.e.DeployChange(context.Background(), Change{Repo: "o/other", Branch: "main"}); !errors.Is(err, ErrUnknownService) {
		t.Errorf("error %v", err)
	}
}

func TestAChangeLeavesAStoppedServiceAlone(t *testing.T) {
	r := newRig(t, strings.Replace(changeDoc, "  web:\n    kind: container\n", "  web:\n    kind: container\n    enabled: false\n", 1))
	results, err := r.e.DeployChange(context.Background(), Change{Project: "shop", Branch: "main", SHA: changeSHA, Paths: []string{"web/a.go"}})
	if err != nil {
		t.Fatal(err)
	}
	r.settle(results)
	if got := resultFor(t, results, webRef); got.DeploymentID != "" || !strings.Contains(got.Skipped, "stopped") {
		t.Errorf("web: %+v", got)
	}
}

func TestAChangeIsRefusedWhileTheAgentShutsDown(t *testing.T) {
	r := newRig(t, changeDoc)
	r.e.BeginShutdown()
	if _, err := r.e.DeployChange(context.Background(), Change{Project: "shop", Branch: "main"}); !errors.Is(err, ErrShuttingDown) {
		t.Errorf("error %v", err)
	}
}
