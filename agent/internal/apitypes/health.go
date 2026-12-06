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
	// HostCheckUnknown: the agent cannot tell (a file it may not read, a tool this machine does not have). Detail says what.
	HostCheckUnknown HostCheckStatus = "unknown"
)

// HostCheck is one thing looked at on the machine.
type HostCheck struct {
	// ID is stable: disk, memory, reboot, updates, auto-updates, ssh-root, ssh-password, firewall.
	ID string `json:"id"`
	// Title is what it is, in a few words.
	Title  string          `json:"title"`
	Status HostCheckStatus `json:"status"`
	// Detail says what was found, in a sentence.
	Detail string `json:"detail"`
	// Fix is what to do about it, when there is something to do.
	Fix string `json:"fix,omitempty"`
}

// HostHealth is GET /v2/system/health: what the agent can see of the machine's own condition, apart from the services on it.
// It reads and changes nothing. The agent runs as an unprivileged account, so a check that needs root (the rules of a
// firewall other than the ufw switch, the sshd settings of a file it may not open) answers unknown, not ok.
type HostHealth struct {
	// CheckedAt is when the answer was worked out: it is kept for a few minutes, since looking for operating system updates is slow.
	CheckedAt time.Time   `json:"checked_at"`
	Checks    []HostCheck `json:"checks"`
}
