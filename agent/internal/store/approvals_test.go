package store

import (
	"errors"
	"testing"
	"time"
)

func TestAnApprovalReleasesAGatedDeploymentOnce(t *testing.T) {
	s := open(t)
	must(t, s.CreateDeployment(ctx, newDep("d", web, t0)))
	if _, err := s.GetApproval(ctx, "d"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("a deployment with no gate has no approval: %v", err)
	}
	must(t, s.RequestApproval(ctx, "d", t0.Add(time.Second)))

	d, _ := s.GetDeployment(ctx, "d")
	if d.Status != StatusPending || d.WaitingFor != WaitApproval {
		t.Fatalf("a gated deployment waits: %+v", d)
	}
	if err := s.StartDeployment(ctx, "d", t0); !errors.Is(err, ErrInvalidTransition) {
		t.Errorf("nothing starts behind its gate: %v", err)
	}
	if err := s.RequestApproval(ctx, "d", t0); err == nil {
		t.Error("a deployment is gated once")
	}
	waiting, _ := s.ListDeployments(ctx, DeploymentFilter{WaitingFor: WaitApproval}, "", 10)
	if len(waiting.Items) != 1 {
		t.Errorf("the gate is listed: %+v", waiting.Items)
	}

	decided := t0.Add(time.Minute)
	must(t, s.Decide(ctx, "d", DecisionApproved, "ana", decided))
	a, err := s.GetApproval(ctx, "d")
	if err != nil || a.Decision != DecisionApproved || a.DecidedBy != "ana" || a.DecidedAt == nil || !a.DecidedAt.Equal(decided) || !a.RequestedAt.Equal(t0.Add(time.Second)) {
		t.Errorf("%+v %v", a, err)
	}
	d, _ = s.GetDeployment(ctx, "d")
	if d.Status != StatusPending || d.WaitingFor != "" {
		t.Errorf("an approved deployment is released, not started: %+v", d)
	}
	must(t, s.StartDeployment(ctx, "d", decided))

	if err := s.Decide(ctx, "d", DecisionRejected, "bob", decided); !errors.Is(err, ErrAlreadyDecided) {
		t.Errorf("an approval is decided once: %v", err)
	}
	if d, _ = s.GetDeployment(ctx, "d"); d.Status != StatusRunning {
		t.Errorf("the refused decision changed nothing: %+v", d)
	}
}

func TestARejectionCancelsTheDeployment(t *testing.T) {
	s := open(t)
	must(t, s.CreateDeployment(ctx, newDep("d", web, t0)))
	must(t, s.PlanSteps(ctx, "d", []string{StepBuild, StepActivate}))
	must(t, s.RequestApproval(ctx, "d", t0))
	must(t, s.Decide(ctx, "d", DecisionRejected, "bob", t0.Add(time.Minute)))

	d, _ := s.GetDeployment(ctx, "d")
	if d.Status != StatusCancelled || d.Error != "rejected by bob" || d.WaitingFor != "" || d.FinishedAt == nil || d.StartedAt != nil {
		t.Errorf("%+v", d)
	}
	if len(d.Steps) != 2 || d.Steps[0].Status != StepSkipped {
		t.Errorf("a rejected deployment skips what it planned: %+v", d.Steps)
	}
}

func TestDecideRefusesWhatItCannotDecide(t *testing.T) {
	s := open(t)
	must(t, s.CreateDeployment(ctx, newDep("d", web, t0)))
	if err := s.Decide(ctx, "d", DecisionApproved, "ana", t0); !errors.Is(err, ErrNotFound) {
		t.Errorf("nobody asked for an approval: %v", err)
	}
	if err := s.Decide(ctx, "nope", DecisionApproved, "ana", t0); !errors.Is(err, ErrNotFound) {
		t.Errorf("%v", err)
	}
	must(t, s.RequestApproval(ctx, "d", t0))
	if err := s.Decide(ctx, "d", "maybe", "ana", t0); err == nil {
		t.Error("a decision is approved or rejected")
	}
	if a, _ := s.GetApproval(ctx, "d"); a.Decision != "" {
		t.Errorf("the refused decision is not recorded: %+v", a)
	}

	must(t, s.CreateDeployment(ctx, newDep("run", web, t0)))
	must(t, s.StartDeployment(ctx, "run", t0))
	if err := s.RequestApproval(ctx, "run", t0); !errors.Is(err, ErrInvalidTransition) {
		t.Errorf("only a pending deployment can be gated: %v", err)
	}
	if err := s.RequestApproval(ctx, "nope", t0); !errors.Is(err, ErrNotFound) {
		t.Errorf("%v", err)
	}
}

func TestNobodyDecidesOnADeploymentThatIsNoLongerWaiting(t *testing.T) {
	s := open(t)
	must(t, s.CreateDeployment(ctx, newDep("d", web, t0)))
	must(t, s.RequestApproval(ctx, "d", t0))
	must(t, s.Finish(ctx, "d", StatusCancelled, "cancelled by ana", "", t0.Add(time.Second)))
	for _, decision := range []string{DecisionApproved, DecisionRejected} {
		if err := s.Decide(ctx, "d", decision, "bob", t0.Add(time.Minute)); !errors.Is(err, ErrInvalidTransition) {
			t.Errorf("%s: %v", decision, err)
		}
	}
	if a, _ := s.GetApproval(ctx, "d"); a.Decision != "" || a.DecidedAt != nil {
		t.Errorf("a refused decision is not recorded: %+v", a)
	}
	if d, _ := s.GetDeployment(ctx, "d"); d.Status != StatusCancelled || d.Error != "cancelled by ana" {
		t.Errorf("%+v", d)
	}
}
