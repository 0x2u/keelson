package notify

// The types of events, as an operator names them in `events` (model.KnownEvents lists the same names).
const (
	EventDeploymentSucceeded       = "deployment.succeeded"
	EventDeploymentFailed          = "deployment.failed"
	EventDeploymentRolledBack      = "deployment.rolled_back"
	EventDeploymentRollbackFailed  = "deployment.rollback_failed"
	EventDeploymentPendingApproval = "deployment.pending_approval"
	EventServiceDown               = "service.down"
	EventServiceRecovered          = "service.recovered"
	EventJobFailed                 = "job.failed"
	EventJobRecovered              = "job.recovered"
	EventJobMissed                 = "job.missed"
	EventCertificateExpiring       = "certificate.expiring"
	EventCertificateRenewed        = "certificate.renewed"
	EventProxyDrifted              = "proxy.drifted"
	EventEngineDown                = "engine.down"
	EventEngineRecovered           = "engine.recovered"
	EventDiskHigh                  = "disk.high"
	EventDiskRecovered             = "disk.recovered"
	EventMemoryLow                 = "memory.low"
	EventAgentStarted              = "agent.started"
	EventDashboardUnreachable      = "dashboard.unreachable"
	EventDashboardRecovered        = "dashboard.recovered"
	EventTrafficErrors             = "traffic.errors"
	EventTrafficRecovered          = "traffic.recovered"
	EventImageOutdated             = "image.outdated"
)
