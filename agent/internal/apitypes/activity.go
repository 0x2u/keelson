package apitypes

import (
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

// Severity is how serious a notification is.
type Severity string

// The severities of a notification.
const (
	SeverityInfo     Severity = "info"
	SeverityWarning  Severity = "warning"
	SeverityCritical Severity = "critical"
)

// NotificationStatus is how the delivery of a notification ended.
type NotificationStatus string

// The outcomes of delivering a notification.
const (
	// NotificationDelivered: every channel got it.
	NotificationDelivered NotificationStatus = "delivered"
	// NotificationPartial: some channels got it and others did not (FailedChannels).
	NotificationPartial NotificationStatus = "partial"
	// NotificationFailed: no channel got it, after the retries.
	NotificationFailed NotificationStatus = "failed"
	// NotificationDropped: the queue was full and the notification was thrown away before it was tried.
	NotificationDropped NotificationStatus = "dropped"
	// NotificationNoChannel: it is selected and no channel is configured for it.
	NotificationNoChannel NotificationStatus = "no_channel"
	// NotificationSuppressed: the agent decided not to send it (a restart loop sends one agent.started a minute).
	NotificationSuppressed NotificationStatus = "suppressed"
)

// NotificationRecord is one notification the agent raised, with how its delivery ended: GET /v2/notifications/history,
// newest first.
type NotificationRecord struct {
	// Type is an event of model.KnownEvents().
	Type     string   `json:"type"`
	Severity Severity `json:"severity"`
	Server   string   `json:"server"`
	// Ref is what it is about: all empty for the server, only Project set for a project.
	model.Ref
	Time         time.Time          `json:"time"`
	Title        string             `json:"title"`
	Message      string             `json:"message,omitempty"`
	DeploymentID string             `json:"deployment_id,omitempty"`
	Version      string             `json:"version,omitempty"`
	Status       NotificationStatus `json:"status"`
	// FailedChannels are the connections that failed, by name ("telegram/ops").
	FailedChannels []string `json:"failed_channels"`
}

// ChannelResult is the outcome of a test notification on one channel.
type ChannelResult struct {
	// Channel is the connection, "<type>/<name>".
	Channel string `json:"channel"`
	OK      bool   `json:"ok"`
	// Reason is set when OK is false.
	Reason ProbeFailure `json:"reason,omitempty"`
}

// TestResult is the answer of POST /v2/notifications/test: a test message sent on every channel.
type TestResult struct {
	Channels []ChannelResult `json:"channels"`
}

// ServerReportState is what the dashboard sees of a server.
type ServerReportState string

// The states a server is reported in.
const (
	ServerUnreachable ServerReportState = "unreachable"
	ServerRecovered   ServerReportState = "recovered"
)

// ServerReport is the body of POST /v2/notifications/server: another server stopped answering the dashboard, or answers
// again. The agent sends it on its own channels as server.unreachable or server.recovered.
type ServerReport struct {
	// Server is the name of that server.
	Server string            `json:"server"`
	State  ServerReportState `json:"state"`
	// Since is when it stopped answering.
	Since time.Time `json:"since"`
}

// ServerReportResult is the answer: the channels ("telegram/ops") the message goes to. None when this server's notifications
// leave the event out or have no channel: the caller asks another server.
type ServerReportResult struct {
	Channels []string `json:"channels"`
}

// AuditQuery is the query of GET /v2/audit, newest first.
type AuditQuery struct {
	PageQuery
	// Project keeps the requests about one project: the audit path carries the reference.
	Project string `json:"project,omitempty"`
	// Actor keeps the requests of one caller.
	Actor string `json:"actor,omitempty"`
	// Since keeps the entries at or after this time.
	Since *time.Time `json:"since,omitempty"`
}

// DeliveryQuery is the query of GET /v2/delivery: the delivery performance of the server, of a project or of one service.
// Empty fields cover everything; Service needs Project.
type DeliveryQuery struct {
	Project string `json:"project,omitempty"`
	Service string `json:"service,omitempty"`
	Env     string `json:"env,omitempty"`
	// Days is the window, 30 at most; 30 when absent.
	Days int `json:"days,omitempty"`
}
