package model

import "testing"

func TestTheStricterGateHolds(t *testing.T) {
	two, no, yes := 2, false, true
	for _, c := range []struct {
		name  string
		c     Common
		env   Env
		want  Approvals
		gated bool
	}{
		{"none", Common{}, Env{}, Approvals{Needed: 1, Self: true}, false},
		{"the environment's", Common{}, Env{Gate: "manual", Approvals: &two}, Approvals{Needed: 2, Self: true}, true},
		{"the service's", Common{Gate: "manual", SelfApproval: &no}, Env{}, Approvals{Needed: 1, Self: false}, true},
		{"a service does not loosen its environment's", Common{Gate: "manual", SelfApproval: &yes}, Env{Gate: "manual", Approvals: &two, SelfApproval: &no}, Approvals{Needed: 2, Self: false}, true},
	} {
		if got, gated := ApprovalsOf(&c.c, &c.env); got != c.want || gated != c.gated {
			t.Errorf("%s: %+v %v", c.name, got, gated)
		}
	}
}
