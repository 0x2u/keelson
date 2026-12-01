package store

import (
	"errors"
	"fmt"
	"reflect"
	"slices"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

// newDep is a container deployment of ref, created at the given instant, not started.
func newDep(id string, ref model.Ref, created time.Time) Deployment {
	return Deployment{ID: id, Ref: ref, Kind: "container", Version: "r:" + id, Trigger: "api", CreatedAt: created}
}

// ran creates a deployment, starts it a second after its creation and finishes it with status a second later.
func ran(t *testing.T, s *Store, d Deployment, status string) {
	t.Helper()
	must(t, s.CreateDeployment(ctx, d))
	must(t, s.StartDeployment(ctx, d.ID, d.CreatedAt.Add(time.Second)))
	if status != StatusRunning {
		must(t, s.Finish(ctx, d.ID, status, "", "", d.CreatedAt.Add(2*time.Second)))
	}
}

func ids(ds []Deployment) []string {
	var out []string
	for _, d := range ds {
		out = append(out, d.ID)
	}
	return out
}

func TestDeploymentLifecycle(t *testing.T) {
	s := open(t)
	created := time.Now().Truncate(time.Millisecond)
	d := newDep("d1", web, created)
	d.Actor, d.ChangeID, d.CommitSHA, d.Branch = "ana", "c1", "0123456789abcdef", "main"
	d.Detail = []byte(`{"image":"r"}`)
	must(t, s.CreateDeployment(ctx, d))

	got, err := s.GetDeployment(ctx, "d1")
	if err != nil || got.Status != StatusPending || got.StartedAt != nil || got.FinishedAt != nil || !got.CreatedAt.Equal(created) {
		t.Fatalf("a new deployment is pending: %+v, %v", got, err)
	}
	if got.Ref != web || got.Kind != "container" || got.Actor != "ana" || got.ChangeID != "c1" || got.CommitSHA != "0123456789abcdef" || got.Branch != "main" || string(got.Detail) != `{"image":"r"}` {
		t.Errorf("what was given is read back: %+v", got)
	}

	start := created.Add(time.Second)
	must(t, s.StartDeployment(ctx, "d1", start))
	must(t, s.SetPreviousVersion(ctx, "d1", "r:v0"))
	got, _ = s.GetDeployment(ctx, "d1")
	if got.Status != StatusRunning || got.StartedAt == nil || !got.StartedAt.Equal(start) {
		t.Errorf("a started deployment runs: %+v", got)
	}

	end := start.Add(time.Second)
	must(t, s.Finish(ctx, "d1", StatusRolledBack, "boom", "r:v0", end))
	got, _ = s.GetDeployment(ctx, "d1")
	if got.Status != StatusRolledBack || got.Error != "boom" || got.PreviousVersion != "r:v0" || got.ServingVersion != "r:v0" || got.FinishedAt == nil || !got.FinishedAt.Equal(end) {
		t.Errorf("unexpected finished deployment: %+v", got)
	}

	if _, err := s.GetDeployment(ctx, "nope"); !errors.Is(err, ErrNotFound) {
		t.Errorf("want ErrNotFound, got %v", err)
	}
	if err := s.StartDeployment(ctx, "nope", end); !errors.Is(err, ErrNotFound) {
		t.Errorf("starting what does not exist: %v", err)
	}
	if err := s.SetPreviousVersion(ctx, "nope", "x"); !errors.Is(err, ErrNotFound) {
		t.Errorf("recording on what does not exist: %v", err)
	}
}

func TestCreateDeploymentRefusesWhatCannotBeRead(t *testing.T) {
	s := open(t)
	for name, mutate := range map[string]func(*Deployment){
		"no id":              func(d *Deployment) { d.ID = "" },
		"no reference":       func(d *Deployment) { d.Ref = model.Ref{} },
		"a bad environment":  func(d *Deployment) { d.Env = "Prod!" },
		"no kind":            func(d *Deployment) { d.Kind = "" },
		"no creation time":   func(d *Deployment) { d.CreatedAt = time.Time{} },
		"an unknown waiting": func(d *Deployment) { d.WaitingFor = "luck" },
		"a detail not JSON":  func(d *Deployment) { d.Detail = []byte(`{`) },
	} {
		d := newDep("d", web, t0)
		mutate(&d)
		if err := s.CreateDeployment(ctx, d); err == nil {
			t.Errorf("%s: want an error", name)
		}
	}
	must(t, s.CreateDeployment(ctx, newDep("d", web, t0)))
	if err := s.CreateDeployment(ctx, newDep("d", api, t0)); err == nil {
		t.Error("an id is used once")
	}
}

func TestOnlyTheAllowedStatusTransitionsHappen(t *testing.T) {
	statuses := []string{StatusPending, StatusRunning, StatusSucceeded, StatusFailed, StatusRolledBack, StatusRollbackFailed, StatusCancelled, StatusBlocked}
	allowed := map[string][]string{
		StatusPending: {StatusRunning, StatusCancelled, StatusBlocked},
		StatusRunning: {StatusSucceeded, StatusFailed, StatusRolledBack, StatusRollbackFailed, StatusCancelled, StatusBlocked},
	}
	s := open(t)
	n := 0
	for _, from := range statuses {
		for _, to := range statuses {
			n++
			d := newDep(fmt.Sprintf("d%d", n), web, t0.Add(time.Duration(n)*time.Second))
			must(t, s.CreateDeployment(ctx, d))
			if from != StatusPending {
				must(t, s.StartDeployment(ctx, d.ID, t0))
			}
			if Final(from) {
				must(t, s.SetStatus(ctx, d.ID, from, t0))
			}
			err := s.SetStatus(ctx, d.ID, to, t0.Add(time.Minute))
			switch ok := slices.Contains(allowed[from], to); {
			case ok && err != nil:
				t.Errorf("%s to %s must be allowed: %v", from, to, err)
			case !ok && !errors.Is(err, ErrInvalidTransition):
				t.Errorf("%s to %s must be refused, got %v", from, to, err)
			}
			got, _ := s.GetDeployment(ctx, d.ID)
			if want := map[bool]string{true: to, false: from}[slices.Contains(allowed[from], to)]; got.Status != want {
				t.Errorf("%s to %s: the status is %s, want %s", from, to, got.Status, want)
			}
		}
	}
}

func TestFinishTakesAFinalStatusOnly(t *testing.T) {
	s := open(t)
	must(t, s.CreateDeployment(ctx, newDep("d", web, t0)))
	must(t, s.StartDeployment(ctx, "d", t0))
	for _, st := range []string{StatusPending, StatusRunning, "bogus"} {
		if err := s.Finish(ctx, "d", st, "", "", t0); !errors.Is(err, ErrInvalidTransition) {
			t.Errorf("finishing as %q: %v", st, err)
		}
	}
	if err := s.Finish(ctx, "d", StatusSucceeded, "", "r", t0); err != nil {
		t.Fatal(err)
	}
	if err := s.Finish(ctx, "d", StatusFailed, "late", "", t0); !errors.Is(err, ErrInvalidTransition) {
		t.Errorf("a finished deployment does not finish again: %v", err)
	}
	if d, _ := s.GetDeployment(ctx, "d"); d.Status != StatusSucceeded || d.Error != "" || d.ServingVersion != "r" {
		t.Errorf("the refused finish changed nothing: %+v", d)
	}
}

func TestACancelledPendingDeploymentNeverStarted(t *testing.T) {
	s := open(t)
	d := newDep("d", web, t0)
	d.WaitingFor = WaitSlot
	must(t, s.CreateDeployment(ctx, d))
	must(t, s.Finish(ctx, "d", StatusCancelled, "superseded by d2", "", t0.Add(time.Minute)))
	got, _ := s.GetDeployment(ctx, "d")
	if got.Status != StatusCancelled || got.StartedAt != nil || got.FinishedAt == nil || got.WaitingFor != "" || got.Error != "superseded by d2" {
		t.Errorf("%+v", got)
	}
}

func TestPendingDeploymentsWaitForASlotThenStart(t *testing.T) {
	s := open(t)
	run := newDep("run", web, t0)
	wait := newDep("wait", web, t0.Add(time.Second))
	wait.WaitingFor = WaitSlot
	must(t, s.CreateDeployment(ctx, run))
	must(t, s.StartDeployment(ctx, "run", t0))
	must(t, s.CreateDeployment(ctx, wait))

	pending, _ := s.Pending(ctx)
	if got := ids(pending); !slices.Equal(got, []string{"wait"}) || pending[0].WaitingFor != WaitSlot {
		t.Fatalf("pending: %v", got)
	}
	must(t, s.SetWaiting(ctx, "wait", ""))
	must(t, s.StartDeployment(ctx, "wait", t0.Add(time.Minute)))
	got, _ := s.GetDeployment(ctx, "wait")
	if got.Status != StatusRunning || got.WaitingFor != "" {
		t.Errorf("a started deployment waits for nothing: %+v", got)
	}
	if err := s.SetWaiting(ctx, "wait", WaitSlot); !errors.Is(err, ErrInvalidTransition) {
		t.Errorf("only a pending deployment waits: %v", err)
	}
	if err := s.SetWaiting(ctx, "nope", WaitSlot); !errors.Is(err, ErrNotFound) {
		t.Errorf("%v", err)
	}
	if err := s.SetWaiting(ctx, "wait", "luck"); err == nil {
		t.Error("an unknown wait is refused")
	}
	if pending, _ := s.Pending(ctx); len(pending) != 0 {
		t.Errorf("nothing waits now: %v", ids(pending))
	}
}

func TestListingFiltersAndOrder(t *testing.T) {
	s := open(t)
	at := func(m int) time.Time { return t0.Add(time.Duration(m) * time.Minute) }
	add := func(id string, ref model.Ref, kind, trigger, change string, status string, m int) {
		d := newDep(id, ref, at(m))
		d.Kind, d.Trigger, d.ChangeID = kind, trigger, change
		ran(t, s, d, status)
	}
	add("a", web, "container", "api", "c1", StatusSucceeded, 1)
	add("b", api, "container", "push", "c1", StatusFailed, 2)
	add("c", webS, "static", "push", "c2", StatusSucceeded, 3)
	add("d", web, "container", "api", "", StatusRolledBack, 4)
	add("e", web, "job", "schedule", "", StatusSucceeded, 5)
	add("live", api, "container", "api", "", StatusRunning, 6)
	must(t, s.CreateDeployment(ctx, func() Deployment { d := newDep("waiting", api, at(7)); d.WaitingFor = WaitApproval; return d }()))

	list := func(f DeploymentFilter) []string {
		t.Helper()
		page, err := s.ListDeployments(ctx, f, "", 100)
		if err != nil {
			t.Fatal(err)
		}
		return ids(page.Items)
	}
	for _, tc := range []struct {
		name string
		f    DeploymentFilter
		want []string
	}{
		{"everything, newest first", DeploymentFilter{}, []string{"waiting", "live", "e", "d", "c", "b", "a"}},
		{"a project", DeploymentFilter{Project: "shop"}, []string{"waiting", "live", "e", "d", "c", "b", "a"}},
		{"another project", DeploymentFilter{Project: "blog"}, []string{}},
		{"a service", DeploymentFilter{Project: "shop", Service: "api"}, []string{"waiting", "live", "b"}},
		{"an environment", DeploymentFilter{Env: "staging"}, []string{"c"}},
		{"a whole reference", DeploymentFilter{Project: "shop", Service: "web", Env: "production"}, []string{"e", "d", "a"}},
		{"a status", DeploymentFilter{Status: StatusSucceeded}, []string{"e", "c", "a"}},
		{"a kind", DeploymentFilter{Kind: "static"}, []string{"c"}},
		{"a trigger", DeploymentFilter{Trigger: "push"}, []string{"c", "b"}},
		{"a change", DeploymentFilter{ChangeID: "c1"}, []string{"b", "a"}},
		{"what waits for an approval", DeploymentFilter{Status: StatusPending, WaitingFor: WaitApproval}, []string{"waiting"}},
		{"since", DeploymentFilter{Since: at(4)}, []string{"waiting", "live", "e", "d"}},
		{"filters add up", DeploymentFilter{Project: "shop", Service: "web", Status: StatusSucceeded, Since: at(2)}, []string{"e", "c"}},
	} {
		if got := list(tc.f); !slices.Equal(got, tc.want) && !(len(got) == 0 && len(tc.want) == 0) {
			t.Errorf("%s: got %v, want %v", tc.name, got, tc.want)
		}
	}

	if empty, _ := s.ListDeployments(ctx, DeploymentFilter{Project: "nope"}, "", 10); empty.Items == nil || empty.Next != "" {
		t.Errorf("an empty page is an empty list, not null: %+v", empty)
	}
	ok, _ := s.Succeeded(ctx, web, 10)
	if got := ids(ok); !slices.Equal(got, []string{"e", "a"}) {
		t.Errorf("Succeeded skips the failed ones and other references: %v", got)
	}
	if ok, _ := s.Succeeded(ctx, web, 1); len(ok) != 1 {
		t.Errorf("Succeeded takes n: %v", ids(ok))
	}
	run, _ := s.Running(ctx)
	if got := ids(run); !slices.Equal(got, []string{"live"}) {
		t.Errorf("Running: %v", got)
	}
}

func TestPaginationVisitsEachDeploymentOnceEvenWithEqualTimestamps(t *testing.T) {
	s := open(t)
	// Nine deployments share one instant, three more are older: the order inside the tie is decided by the id.
	var all []string
	for i := range 9 {
		id := fmt.Sprintf("same-%d", i)
		must(t, s.CreateDeployment(ctx, newDep(id, web, t0)))
		all = append(all, id)
	}
	for i := range 3 {
		id := fmt.Sprintf("old-%d", i)
		must(t, s.CreateDeployment(ctx, newDep(id, web, t0.Add(-time.Hour))))
		all = append(all, id)
	}
	want := slices.Clone(all)
	slices.SortFunc(want, func(a, b string) int {
		// newest first; at the same instant, the greater id first
		ta, tb := 0, 0
		if a[:3] == "old" {
			ta = -1
		}
		if b[:3] == "old" {
			tb = -1
		}
		if ta != tb {
			return tb - ta
		}
		return -compareStrings(a, b)
	})

	var got []string
	cursor := ""
	for pages := 0; ; pages++ {
		if pages > 10 {
			t.Fatal("pagination does not end")
		}
		page, err := s.ListDeployments(ctx, DeploymentFilter{}, cursor, 5)
		if err != nil {
			t.Fatal(err)
		}
		got = append(got, ids(page.Items)...)
		if pages == 0 {
			// A deployment created between two pages, newer than everything, must not shift what is left.
			must(t, s.CreateDeployment(ctx, newDep("zzz-newer", web, t0.Add(time.Hour))))
		}
		if page.Next == "" {
			break
		}
		if len(page.Items) != 5 {
			t.Fatalf("a page with a next holds a full page: %d", len(page.Items))
		}
		cursor = page.Next
	}
	if !slices.Equal(got, want) {
		t.Errorf("each deployment once, in order:\n got %v\nwant %v", got, want)
	}
}

func compareStrings(a, b string) int {
	switch {
	case a < b:
		return -1
	case a > b:
		return 1
	}
	return 0
}

func TestPaginationLimitsAndCursors(t *testing.T) {
	s := open(t)
	for i := range 3 {
		must(t, s.CreateDeployment(ctx, newDep(fmt.Sprintf("d%d", i), web, t0.Add(time.Duration(i)*time.Second))))
	}
	page, _ := s.ListDeployments(ctx, DeploymentFilter{}, "", 3)
	if len(page.Items) != 3 || page.Next != "" {
		t.Errorf("exactly one page has no next: %+v", page)
	}
	page, _ = s.ListDeployments(ctx, DeploymentFilter{}, "", 0)
	if len(page.Items) != 3 {
		t.Errorf("the default size holds them: %d", len(page.Items))
	}
	for _, bad := range []string{"!!", "bm90LWEtY3Vyc29y", "MTIz"} {
		if _, err := s.ListDeployments(ctx, DeploymentFilter{}, bad, 3); !errors.Is(err, ErrBadCursor) {
			t.Errorf("cursor %q: %v", bad, err)
		}
	}
	first, _ := s.ListDeployments(ctx, DeploymentFilter{}, "", 1)
	rest, err := s.ListDeployments(ctx, DeploymentFilter{}, first.Next, 10)
	if err != nil || !slices.Equal(ids(rest.Items), []string{"d1", "d0"}) {
		t.Errorf("after the first page: %v %v", ids(rest.Items), err)
	}
	// A cursor holds a position, not a filter: it works for a narrower filter as well.
	narrow, err := s.ListDeployments(ctx, DeploymentFilter{Project: "shop"}, first.Next, 10)
	if err != nil || len(narrow.Items) != 2 {
		t.Errorf("%+v %v", narrow, err)
	}
}

func TestAChangeGroupsItsDeploymentsInCreationOrder(t *testing.T) {
	s := open(t)
	for i, ref := range []model.Ref{api, web, webS} {
		d := newDep(fmt.Sprintf("d%d", i), ref, t0.Add(time.Duration(i)*time.Second))
		d.ChangeID = "abc"
		must(t, s.CreateDeployment(ctx, d))
	}
	must(t, s.CreateDeployment(ctx, newDep("other", web, t0)))
	got, err := s.ChangeDeployments(ctx, "abc")
	if err != nil || !slices.Equal(ids(got), []string{"d0", "d1", "d2"}) {
		t.Errorf("%v %v", ids(got), err)
	}
	if none, _ := s.ChangeDeployments(ctx, ""); len(none) != 0 {
		t.Errorf("a deployment with no change is not a change: %v", ids(none))
	}
	if none, _ := s.ChangeDeployments(ctx, "nope"); len(none) != 0 {
		t.Errorf("%v", ids(none))
	}
}

func TestStepsRunOneAfterTheOtherAndFinishClosesTheRunningOne(t *testing.T) {
	s := open(t)
	at := func(sec int) time.Time { return t0.Add(time.Duration(sec) * time.Second) }
	for _, id := range []string{"ok", "bad", "other"} {
		must(t, s.CreateDeployment(ctx, newDep(id, web, t0)))
		must(t, s.StartDeployment(ctx, id, t0))
	}
	must(t, s.BeginStep(ctx, "ok", StepBuild, at(0)))
	must(t, s.BeginStep(ctx, "ok", StepActivate, at(2)))
	must(t, s.BeginStep(ctx, "ok", StepVerify, at(5)))
	must(t, s.EndStep(ctx, "ok", StepSkipped, "no soak configured", at(5)))
	must(t, s.BeginStep(ctx, "ok", StepLive, at(5)))
	must(t, s.BeginStep(ctx, "bad", StepBuild, at(1)))
	must(t, s.BeginStep(ctx, "other", StepSource, at(1)))

	d, _ := s.GetDeployment(ctx, "ok")
	want := []Step{
		{Name: StepBuild, Status: StepDone, StartedAt: new(at(0)), FinishedAt: new(at(2))},
		{Name: StepActivate, Status: StepDone, StartedAt: new(at(2)), FinishedAt: new(at(5))},
		{Name: StepVerify, Status: StepSkipped, StartedAt: new(at(5)), FinishedAt: new(at(5)), Detail: "no soak configured"},
		{Name: StepLive, Status: StepRunning, StartedAt: new(at(5))},
	}
	if !reflect.DeepEqual(d.Steps, want) {
		t.Fatalf("steps of a running deployment:\n got %+v\nwant %+v", d.Steps, want)
	}

	must(t, s.Finish(ctx, "ok", StatusSucceeded, "", "r:ok", at(6)))
	must(t, s.Finish(ctx, "bad", StatusRolledBack, "boom", "r:old", at(7)))
	page, _ := s.ListDeployments(ctx, DeploymentFilter{}, "", 10)
	got := map[string]Deployment{}
	for _, d := range page.Items {
		got[d.ID] = d
	}
	if ok := got["ok"]; ok.ServingVersion != "r:ok" || ok.Steps[3].Status != StepDone || !ok.Steps[3].FinishedAt.Equal(at(6)) {
		t.Errorf("a success ends its running step as done: %+v", ok)
	}
	if bad := got["bad"]; bad.ServingVersion != "r:old" || len(bad.Steps) != 1 || bad.Steps[0].Status != StepFailed {
		t.Errorf("a failure ends its running step as failed: %+v", bad)
	}
	if o := got["other"]; len(o.Steps) != 1 || o.Steps[0].Name != StepSource || o.Steps[0].Status != StepRunning {
		t.Errorf("steps stay with their deployment in a listing: %+v", o)
	}
	if err := s.EndStep(ctx, "ok", "great", "", at(9)); err == nil {
		t.Error("a step ends as done, failed or skipped")
	}
	must(t, s.EndStep(ctx, "ok", StepDone, "", at(9))) // nothing running: no error
}

func TestPlannedStepsAreStartedByNameAndTheOnesNeverReachedAreSkipped(t *testing.T) {
	s := open(t)
	must(t, s.CreateDeployment(ctx, newDep("d", web, t0)))
	must(t, s.StartDeployment(ctx, "d", t0))
	must(t, s.PlanSteps(ctx, "d", []string{StepSource, StepBuild, StepBeforeActivate, StepActivate, StepVerify, StepLive}))
	d, _ := s.GetDeployment(ctx, "d")
	if len(d.Steps) != 6 || d.Steps[2].Status != StepPending || d.Steps[2].StartedAt != nil {
		t.Fatalf("the whole rail is drawn: %+v", d.Steps)
	}
	must(t, s.BeginStep(ctx, "d", StepSource, t0.Add(time.Second)))
	must(t, s.BeginStep(ctx, "d", StepBuild, t0.Add(2*time.Second)))
	must(t, s.SkipStep(ctx, "d", StepBeforeActivate, "no hooks", t0.Add(3*time.Second)))
	must(t, s.BeginStep(ctx, "d", StepActivate, t0.Add(4*time.Second)))
	must(t, s.SkipStep(ctx, "d", "after_activate", "no hooks", t0.Add(4*time.Second))) // not planned: added
	must(t, s.Finish(ctx, "d", StatusFailed, "activation failed", "", t0.Add(5*time.Second)))

	d, _ = s.GetDeployment(ctx, "d")
	var got []string
	for _, st := range d.Steps {
		got = append(got, st.Name+":"+st.Status)
	}
	want := []string{"source:done", "build:done", "before_activate:skipped", "activate:failed", "verify:skipped", "live:skipped", "after_activate:skipped"}
	if !slices.Equal(got, want) {
		t.Errorf("\n got %v\nwant %v", got, want)
	}
	if d.Steps[2].Detail != "no hooks" || d.Steps[2].FinishedAt == nil {
		t.Errorf("a planned step that is skipped says why: %+v", d.Steps[2])
	}
	if d.Reached(StepVerify) || !d.Reached(StepActivate) || !d.Reached(StepBuild) || d.Reached(StepBeforeActivate) {
		t.Error("only a step that ran, runs or failed is reached")
	}
}

func TestAnEventRecordsTheStepThatWasRunning(t *testing.T) {
	s := open(t)
	for _, id := range []string{"d", "e"} {
		must(t, s.CreateDeployment(ctx, newDep(id, web, t0)))
	}
	must(t, s.AddEvent(ctx, "d", "info", "before any step", t0))
	must(t, s.BeginStep(ctx, "d", StepBuild, t0))
	must(t, s.BeginStep(ctx, "e", StepVerify, t0))
	must(t, s.AddEvent(ctx, "d", "info", "in build", t0))
	must(t, s.BeginStep(ctx, "d", StepActivate, t0))
	must(t, s.AddEvent(ctx, "d", "info", "in activate", t0))
	must(t, s.StartDeployment(ctx, "d", t0))
	must(t, s.Finish(ctx, "d", StatusFailed, "x", "", t0))
	must(t, s.AddEvent(ctx, "d", "error", "after the end", t0))

	evs, _ := s.Events(ctx, "d", 0)
	var got []string
	for _, e := range evs {
		got = append(got, e.Step)
	}
	if want := []string{"", StepBuild, StepActivate, ""}; !reflect.DeepEqual(got, want) {
		t.Errorf("steps of the events: got %q, want %q (another deployment's step must not leak in)", got, want)
	}
}

func TestEventsAreOrderedAndResumable(t *testing.T) {
	s := open(t)
	must(t, s.CreateDeployment(ctx, newDep("d", web, t0)))
	must(t, s.CreateDeployment(ctx, newDep("e", web, t0)))
	for _, m := range []string{"one", "two", "three"} {
		must(t, s.AddEvent(ctx, "d", "info", m, time.Now()))
	}
	must(t, s.AddEvent(ctx, "e", "info", "other deployment", time.Now()))

	all, _ := s.Events(ctx, "d", 0)
	if len(all) != 3 || all[0].Message != "one" || all[2].Message != "three" {
		t.Fatalf("got %+v", all)
	}
	rest, _ := s.Events(ctx, "d", all[0].Seq)
	if len(rest) != 2 || rest[0].Message != "two" {
		t.Errorf("resuming after seq %d: %+v", all[0].Seq, rest)
	}
	if err := s.AddEvent(ctx, "nope", "info", "x", time.Now()); err == nil {
		t.Error("a line needs a deployment")
	}
}

func TestServingAfterSaysWhatTheRecordKnows(t *testing.T) {
	activated := Deployment{Version: "r:new", Steps: []Step{{Name: StepBuild, Status: StepDone}, {Name: StepActivate, Status: StepRunning}}}
	planned := Deployment{Version: "r:new", Steps: []Step{{Name: StepActivate, Status: StepPending}}}
	withPrev := Deployment{Version: "r:new", PreviousVersion: "r:old"}
	for _, tc := range []struct {
		name   string
		d      Deployment
		status string
		want   string
		known  bool
	}{
		{"a success that activated serves its version", activated, StatusSucceeded, "r:new", true},
		{"a success that never activated runs nowhere here", planned, StatusSucceeded, "", true},
		{"a failed restore leaves nothing known", withPrev, StatusRollbackFailed, "", true},
		{"a rollback serves the previous version", withPrev, StatusRolledBack, "r:old", true},
		{"a failure before activation leaves the previous version", withPrev, StatusFailed, "r:old", true},
		{"a failure after activation with no previous: nothing known", Deployment{Steps: activated.Steps}, StatusFailed, "", true},
		{"a failure before activation with no previous: the caller looks", planned, StatusFailed, "", false},
	} {
		got, known := tc.d.ServingAfter(tc.status)
		if got != tc.want || known != tc.known {
			t.Errorf("%s: got %q, %v", tc.name, got, known)
		}
	}
}

func TestACommitTimeSurvivesTheDeploymentRecord(t *testing.T) {
	s := open(t)
	d := newDep("d", web, t0)
	d.CommittedAt = new(t0.Add(-3 * time.Hour))
	must(t, s.CreateDeployment(ctx, d))
	must(t, s.CreateDeployment(ctx, newDep("plain", web, t0)))
	got, _ := s.GetDeployment(ctx, "d")
	if got.CommittedAt == nil || !got.CommittedAt.Equal(t0.Add(-3*time.Hour)) {
		t.Errorf("the deployment keeps the time of its commit: %+v", got.CommittedAt)
	}
	if plain, _ := s.GetDeployment(ctx, "plain"); plain.CommittedAt != nil {
		t.Errorf("a deployment nobody dated has none: %+v", plain.CommittedAt)
	}
}

func TestSetDetailReplacesTheKindSpecificDocument(t *testing.T) {
	s := open(t)
	must(t, s.CreateDeployment(ctx, newDep("d", web, t0)))
	must(t, s.SetDetail(ctx, "d", []byte(`{"digest":"sha256:abc"}`)))
	if d, _ := s.GetDeployment(ctx, "d"); string(d.Detail) != `{"digest":"sha256:abc"}` {
		t.Errorf("%s", d.Detail)
	}
	must(t, s.SetDetail(ctx, "d", nil))
	if d, _ := s.GetDeployment(ctx, "d"); d.Detail != nil {
		t.Errorf("an empty detail is none: %s", d.Detail)
	}
	if err := s.SetDetail(ctx, "d", []byte(`nope`)); err == nil {
		t.Error("a detail is JSON")
	}
	if err := s.SetDetail(ctx, "nope", nil); !errors.Is(err, ErrNotFound) {
		t.Errorf("%v", err)
	}
}
