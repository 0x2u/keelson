package apitypes

import (
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

// MaxSiteVisits is how many sites one request may name.
const MaxSiteVisits = 20

// SiteOutcome is how a visit of a site from the internet ended.
type SiteOutcome string

// The outcomes of a visit.
const (
	// SiteUp: the site answered, with anything but a 5xx (a redirect, a password asked and a missing page are answers).
	SiteUp SiteOutcome = "up"
	// SiteError: it answered with a 5xx.
	SiteError SiteOutcome = "error"
	// SiteNoName: the name leads to no address.
	SiteNoName SiteOutcome = "no_name"
	// SiteUnresolved: no resolver could say where the name leads. It may be the resolver of the server that visits.
	SiteUnresolved SiteOutcome = "unresolved"
	// SiteBadCertificate: a browser would refuse the certificate, or there is none for the name.
	SiteBadCertificate SiteOutcome = "bad_certificate"
	// SiteUnreachable: nothing answered in time at the address.
	SiteUnreachable SiteOutcome = "unreachable"
	// SitePrivate: the name leads to a private address, which is not visited.
	SitePrivate SiteOutcome = "private"
)

// SiteVisitRequest is the body of POST /v2/sites/visit: the sites, by host name, to visit over HTTPS from this server.
type SiteVisitRequest struct {
	// Hosts are full host names, 20 at most: no address, no port, no wildcard.
	Hosts []string `json:"hosts"`
}

// SiteVisit is how one visit went.
type SiteVisit struct {
	Host    string      `json:"host"`
	Outcome SiteOutcome `json:"outcome"`
	// Status is the HTTP status; absent when nothing answered.
	Status int `json:"status,omitempty"`
	// DurationMs is how long the answer took, in milliseconds.
	DurationMs int64 `json:"duration_ms"`
}

// SiteVisits is the answer of POST /v2/sites/visit, in the order of the request.
type SiteVisits struct {
	Sites []SiteVisit `json:"sites"`
}

// SiteReportState is what visitors get of a site.
type SiteReportState string

// The states a site is reported in.
const (
	SiteStateDown      SiteReportState = "unreachable"
	SiteStateRecovered SiteReportState = "recovered"
)

// SiteReport is the body of POST /v2/notifications/site: a site cannot be visited from the internet, or can again. The agent
// sends it on its channels (those of the project, when it is the server of the site) as site.unreachable or site.recovered.
type SiteReport struct {
	Host string `json:"host"`
	// Service is what the site's route sends visitors to; absent when it is no service of this server.
	Service *model.Ref `json:"service,omitempty"`
	// Server is the name of the server of the site.
	Server string          `json:"server"`
	State  SiteReportState `json:"state"`
	// Since is when it was first found so.
	Since time.Time `json:"since"`
	// Outcome is how the last visit ended, and Status its HTTP status when there is one.
	Outcome SiteOutcome `json:"outcome"`
	Status  int         `json:"status,omitempty"`
}
