package model

// GateManual is the one gate there is: somebody has to approve.
const GateManual = "manual"

// MaxApprovals is the most people a gate can ask for.
const MaxApprovals = 10

// Approvals is what lets a gated deployment go: how many people must approve, and whether the one who asked for it may be
// one of them.
type Approvals struct {
	Needed int
	Self   bool
}

// ApprovalsOf is the gate of a service in its environment, false when there is none. The stricter of the two holds: a
// service cannot loosen what its environment asks for, nor the other way round.
func ApprovalsOf(c *Common, env *Env) (Approvals, bool) {
	a, gated := Approvals{Needed: 1, Self: true}, false
	add := func(gate string, n *int, self *bool) {
		if gate != GateManual {
			return
		}
		gated = true
		if n != nil {
			a.Needed = max(a.Needed, *n)
		}
		if self != nil && !*self {
			a.Self = false
		}
	}
	add(c.Gate, c.Approvals, c.SelfApproval)
	add(env.Gate, env.Approvals, env.SelfApproval)
	return a, gated
}
