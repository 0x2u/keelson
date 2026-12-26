package apitypes

import "time"

// HostCheckStatus is how one look at the machine came out.
type HostCheckStatus string

// The statuses of a host check.
const (
	// HostCheckOK: nothing to do.
	HostCheckOK HostCheckStatus = "ok"
	// HostCheckWarn: worth doing soon.
	HostCheckWarn HostCheckStatus = "warn"
	// HostCheckCritical: do it now.
	HostCheckCritical HostCheckStatus = "critical"
	// HostCheckInfo: worth knowing, not a problem on its own (the firewall in front makes it harmless, or it is a matter of
	// taste); never raised as something to do.
	HostCheckInfo HostCheckStatus = "info"
	// HostCheckUnknown: the agent cannot tell (a file it may not read, a tool this machine does not have). Detail says what.
	HostCheckUnknown HostCheckStatus = "unknown"
)

// HostCheckCategory groups the checks by what they protect.
type HostCheckCategory string

// The categories of host checks.
const (
	// HostCategoryExposure: what the internet can reach on this machine.
	HostCategoryExposure HostCheckCategory = "exposure"
	// HostCategoryContainers: containers that can take over the machine.
	HostCategoryContainers HostCheckCategory = "containers"
	// HostCategorySystem: the operating system: updates, restarts, SSH, the firewall.
	HostCategorySystem HostCheckCategory = "system"
	// HostCategoryResources: disk and memory.
	HostCategoryResources HostCheckCategory = "resources"
)

// HostCheck is one thing looked at on the machine.
type HostCheck struct {
	// ID is stable: docker-ports, open-services, amplification, open-ports, container-escape, images, server-backup, updates, auto-updates,
	// reboot, ssh, firewall, disk, memory.
	ID       string            `json:"id"`
	Category HostCheckCategory `json:"category"`
	// Title is what it is, in a few words.
	Title  string          `json:"title"`
	Status HostCheckStatus `json:"status"`
	// Detail says what was found, in a sentence.
	Detail string `json:"detail"`
	// Fix is what to do about it, when there is something to do.
	Fix string `json:"fix,omitempty"`
}

// HostHealth is GET /v2/system/health: what the agent can see of the machine's own condition, apart from the services on it:
// first what the internet can reach (ports Docker publishes past the firewall, databases and control ports on a public address,
// services that can be used to amplify an attack), then containers that can take the machine over, then the system and its
// resources. It reads and changes nothing. The agent runs as an unprivileged account, so a check that needs root (the rules of a
// firewall other than the ufw switch, the sshd settings of a file it may not open) answers unknown, not ok.
type HostHealth struct {
	// CheckedAt is when the answer was worked out: it is kept for a few minutes, since looking for operating system updates is slow.
	CheckedAt time.Time   `json:"checked_at"`
	Checks    []HostCheck `json:"checks"`
}
