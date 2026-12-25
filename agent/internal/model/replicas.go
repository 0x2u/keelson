package model

// MaxReplicas is the most copies of a service one server runs.
const MaxReplicas = 20

// How the visitors are shared between the copies of a service (run.balance).
const (
	// BalanceLeastConn sends a request to the copy that has the fewest under way.
	BalanceLeastConn = "least_conn"
	// BalanceRoundRobin sends them to each copy in turn.
	BalanceRoundRobin = "round_robin"
	// BalanceSticky keeps a browser on the copy it was given, by a cookie: for an application that keeps its sessions in
	// memory.
	BalanceSticky = "sticky"
)

// Copies is how many containers run the service side by side.
func (c *Container) Copies() int {
	if c.Replicas == nil {
		return 1
	}
	return *c.Replicas
}

// BalancePolicy is how the visitors are shared between the copies.
func (r *Run) BalancePolicy() string {
	if r == nil || r.Balance == "" {
		return BalanceLeastConn
	}
	return r.Balance
}
