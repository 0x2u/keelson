package apitypes

import "time"

// Rollout is how a container deployment puts its new version into service, as it happens: the container that served and
// the new one, where the visitors go, the health checks of the new container, the canary steps, the drain and the soak,
// and every transition with its time. The agent writes it at each transition while the deployment runs (and its progress
// every couple of seconds), so that a reader follows the roll out live; a deployment that never reached its activation,
// or that ran before the agent recorded roll outs, has none.
type Rollout struct {
	Strategy RolloutStrategy `json:"strategy"`
	Order    RolloutOrder    `json:"order"`
	// Routed is true when a route of the environment sends visitors to the service: the traffic is the proxy's. Without
	// one the traffic says which container is the service's.
	Routed bool `json:"routed"`
	// Previous is the container that served when the roll out began; absent when nothing did.
	Previous *RolloutSlot `json:"previous,omitempty"`
	// New is the container of the version deployed.
	New     RolloutSlot    `json:"new"`
	Traffic RolloutTraffic `json:"traffic"`
	// Health is how the new container proved fit to serve; absent until it started.
	Health *RolloutHealth `json:"health,omitempty"`
	// Canary are the steps of the canary, in order, planned from the start; empty without one (or with nothing serving
	// before, when there are no visitors to share).
	Canary []RolloutWatch `json:"canary"`
	// Drain is the wait between the switch and the release of the previous container; absent when there is none.
	Drain *RolloutPeriod `json:"drain,omitempty"`
	// Soak is the watch of the new version once it takes all the traffic; absent when there is none.
	Soak *RolloutWatch `json:"soak,omitempty"`
	// Transitions are what happened, oldest first.
	Transitions []RolloutTransition `json:"transitions"`
}

// RolloutStrategy is how a new version replaces the old one.
type RolloutStrategy string

// The strategies of a container.
const (
	// RolloutSwitch: blue/green, the new container beside the old one behind the proxy, which switches once it is fit.
	RolloutSwitch RolloutStrategy = "switch"
	// RolloutReplace: in place, without the proxy's canary, drain and soak.
	RolloutReplace RolloutStrategy = "replace"
)

// RolloutOrder says whether the new container starts before the previous one stops.
type RolloutOrder string

// The orders of a roll out.
const (
	// RolloutStartFirst: both run for a while; a switch always starts first.
	RolloutStartFirst RolloutOrder = "start_first"
	// RolloutStopFirst: the previous container stops before the new one starts, so nothing serves in between.
	RolloutStopFirst RolloutOrder = "stop_first"
)

// RolloutSlot is one of the two containers of a roll out.
type RolloutSlot struct {
	Container string `json:"container"`
	Version   string `json:"version"`
	// HostPort is where it listens on the host; absent while it is not known or for a container that publishes no port.
	HostPort int `json:"host_port,omitempty"`
	// Replicas is how many containers the version runs, Container being the first; absent for one.
	Replicas int              `json:"replicas,omitempty"`
	State    RolloutSlotState `json:"state"`
	// Since is when it reached its state.
	Since time.Time `json:"since"`
}

// RolloutSlotState is where a container of a roll out is.
type RolloutSlotState string

// The states of a container of a roll out.
const (
	// SlotPending: not created yet.
	SlotPending RolloutSlotState = "pending"
	// SlotStarting: created and started, its health checks running.
	SlotStarting RolloutSlotState = "starting"
	// SlotHealthy: its health checks passed; it gets no visitor yet.
	SlotHealthy RolloutSlotState = "healthy"
	// SlotServing: it gets visitors (all of them, or its share during a canary).
	SlotServing RolloutSlotState = "serving"
	// SlotDraining: the traffic left it; it finishes the requests under way.
	SlotDraining RolloutSlotState = "draining"
	// SlotStandby: the previous container, running without visitors, kept until the new version is final so the
	// traffic can go back to it.
	SlotStandby RolloutSlotState = "standby"
	// SlotStopped: stopped (and removed, unless a replacement in place keeps it to go back to).
	SlotStopped RolloutSlotState = "stopped"
	// SlotFailed: it did not become or stay fit to serve.
	SlotFailed RolloutSlotState = "failed"
)

// RolloutTraffic is where the visitors go.
type RolloutTraffic struct {
	To RolloutTrafficTarget `json:"to"`
	// Percent is the share of the visitors the new version gets: 0 on the previous one, the step's during a canary, 100 on
	// the new one.
	Percent int `json:"percent"`
	// Since is when it last moved.
	Since time.Time `json:"since"`
}

// RolloutTrafficTarget says which container the visitors go to.
type RolloutTrafficTarget string

// Where the visitors go.
const (
	TrafficPrevious RolloutTrafficTarget = "previous"
	TrafficNew      RolloutTrafficTarget = "new"
	// TrafficSplit: a canary step shares them, Percent to the new version.
	TrafficSplit RolloutTrafficTarget = "split"
	// TrafficNone: no container serves (a replacement in place between the stop and the start, or a first deployment).
	TrafficNone RolloutTrafficTarget = "none"
)

// RolloutStatus is where a part of a roll out is.
type RolloutStatus string

// The statuses of a check, a watch or a drain.
const (
	RolloutPending RolloutStatus = "pending"
	RolloutRunning RolloutStatus = "running"
	// RolloutPassed: over, and fine (a drain that ran its time).
	RolloutPassed RolloutStatus = "passed"
	RolloutFailed RolloutStatus = "failed"
)

// RolloutPeriod is a timed part of a roll out: a drain, a canary step, a soak.
type RolloutPeriod struct {
	Status          RolloutStatus `json:"status"`
	DurationSeconds float64       `json:"duration_seconds"`
	StartedAt       *time.Time    `json:"started_at,omitempty"`
	FinishedAt      *time.Time    `json:"finished_at,omitempty"`
}

// RolloutHealth is how the new container proved fit to serve before any visitor reached it: the container itself (running,
// the image's HEALTHCHECK, stable_after), then the probe of the file when there is one. Every check has to pass, in order.
type RolloutHealth struct {
	Status RolloutStatus `json:"status"`
	// TimeoutSeconds is how long each check may take before the new container is given up.
	TimeoutSeconds float64        `json:"timeout_seconds"`
	StartedAt      time.Time      `json:"started_at"`
	FinishedAt     *time.Time     `json:"finished_at,omitempty"`
	Checks         []RolloutCheck `json:"checks"`
}

// RolloutCheck is one thing a roll out looks at, again and again: the container, a probe, a page.
type RolloutCheck struct {
	// Name is what is looked at: "container", the probe ("http://127.0.0.1:3001/health", "tcp 127.0.0.1:3001", a command),
	// a page of the soak ("/health"), or "visitors": what the proxy answered them since they get the new version.
	Name   string        `json:"name"`
	Status RolloutStatus `json:"status"`
	// Attempts counts the looks.
	Attempts int `json:"attempts"`
	// Last is what the last look found, in words.
	Last string     `json:"last,omitempty"`
	At   *time.Time `json:"at,omitempty"`
}

// RolloutWatch is a canary step or the soak: the new version watched, with its share of the visitors, for a while. Each
// round looks at the container and requests the health page and the verify pages.
type RolloutWatch struct {
	RolloutPeriod
	// Percent is the share of the visitors the new version has meanwhile.
	Percent int `json:"percent"`
	// Rounds counts the rounds that passed.
	Rounds int `json:"rounds"`
	// Checks are the container, the pages, then the visitors when the access log is read, with what the last round found.
	Checks []RolloutCheck `json:"checks"`
	// Error is why the watch failed.
	Error string `json:"error,omitempty"`
}

// RolloutTransition is one thing that happened in a roll out.
type RolloutTransition struct {
	At    time.Time    `json:"at"`
	Event RolloutEvent `json:"event"`
	// Percent is the share of a canary step.
	Percent int `json:"percent,omitempty"`
	// Detail is the cause of a failure.
	Detail string `json:"detail,omitempty"`
}

// RolloutEvent names a transition of a roll out.
type RolloutEvent string

// The transitions of a roll out.
const (
	RolloutNewStarted RolloutEvent = "new_started"
	RolloutNewHealthy RolloutEvent = "new_healthy"
	// RolloutNewFailed: the new version is not fit to serve; Detail says why.
	RolloutNewFailed RolloutEvent = "new_failed"
	// RolloutNewRemoved: the failed new container was removed.
	RolloutNewRemoved RolloutEvent = "new_removed"
	// RolloutTrafficSplit: a canary step gives the new version Percent of the visitors.
	RolloutTrafficSplit RolloutEvent = "traffic_split"
	// RolloutTrafficNew: every visitor goes to the new version.
	RolloutTrafficNew RolloutEvent = "traffic_new"
	// RolloutTrafficPrevious: every visitor goes back to the previous version.
	RolloutTrafficPrevious RolloutEvent = "traffic_previous"
	// RolloutTrafficNone: nothing serves until the new container is up.
	RolloutTrafficNone  RolloutEvent = "traffic_none"
	RolloutDrainStarted RolloutEvent = "drain_started"
	RolloutDrainEnded   RolloutEvent = "drain_ended"
	RolloutSoakStarted  RolloutEvent = "soak_started"
	RolloutSoakPassed   RolloutEvent = "soak_passed"
	RolloutSoakFailed   RolloutEvent = "soak_failed"
	RolloutPrevStopped  RolloutEvent = "previous_stopped"
	// RolloutBackFailed: the previous version could not be put back; Detail says why.
	RolloutBackFailed RolloutEvent = "rollback_failed"
)
