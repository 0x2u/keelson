package apitypes

import "time"

// ImageScans is GET /v2/system/images.
type ImageScans struct {
	// Enabled says the server file has platform.image_scan; without it there is nothing else to say.
	Enabled bool `json:"enabled"`
	// EverySeconds is how often an image is scanned again.
	EverySeconds int64 `json:"every_seconds"`
	// Scanner is the program that scans, with its version.
	Scanner string `json:"scanner"`
	// DatabaseAt is when the database of vulnerabilities in use was made; absent before the first one.
	DatabaseAt *time.Time `json:"database_at,omitempty"`
	// Problem is why no image can be scanned at the moment (no room, no way to the registry); it is tried again every hour.
	Problem string `json:"problem,omitempty"`
	// Items are the images of the running containers, by name.
	Items []ImageScan `json:"items"`
}

// ImageScan is one image that runs here, and how many known vulnerabilities its last scan found.
type ImageScan struct {
	// ID is the image's digest without its "sha256:".
	ID     string      `json:"id"`
	Image  string      `json:"image"`
	UsedBy []ImageUser `json:"used_by"`
	// ScannedAt is the last scan that worked; absent when none has yet, and then the counts say nothing.
	ScannedAt *time.Time `json:"scanned_at,omitempty"`
	// Error is why the last scan did not work; the counts are then those of the one before.
	Error string `json:"error,omitempty"`
	// OS is the distribution the image is made from.
	OS string `json:"os,omitempty"`
	// Found counts the vulnerabilities, Fixable those a newer version of the package fixes.
	Found   SeverityCounts `json:"found"`
	Fixable SeverityCounts `json:"fixable"`
	// AcceptedFixable counts those of Fixable that every service running the image accepts (run.vulnerabilities.ignore).
	AcceptedFixable SeverityCounts `json:"accepted_fixable"`
}

// ImageUser is a container that runs an image, and the service it serves when it is one of a project.
type ImageUser struct {
	Container string `json:"container"`
	Project   string `json:"project,omitempty"`
	Service   string `json:"service,omitempty"`
	Env       string `json:"env,omitempty"`
}

// SeverityCounts are numbers of vulnerabilities by severity.
type SeverityCounts struct {
	Critical int `json:"critical"`
	High     int `json:"high"`
	Medium   int `json:"medium"`
	Low      int `json:"low"`
	Unknown  int `json:"unknown"`
}

// VulnerabilitySeverity is how bad a vulnerability is, as the image's distribution or the NVD rates it.
type VulnerabilitySeverity string

// The severities.
const (
	VulnerabilityCritical VulnerabilitySeverity = "critical"
	VulnerabilityHigh     VulnerabilitySeverity = "high"
	VulnerabilityMedium   VulnerabilitySeverity = "medium"
	VulnerabilityLow      VulnerabilitySeverity = "low"
	VulnerabilityUnknown  VulnerabilitySeverity = "unknown"
)

// ImageVulnerabilities is GET /v2/system/images/{id}.
type ImageVulnerabilities struct {
	Image ImageScan       `json:"image"`
	Items []Vulnerability `json:"items"`
	// Truncated says the image has more than are listed: the least severe are left out, the counts have them.
	Truncated bool `json:"truncated"`
}

// Vulnerability is one known vulnerability of one package of an image.
type Vulnerability struct {
	// ID is its public name, such as CVE-2026-1234.
	ID       string                `json:"id"`
	Severity VulnerabilitySeverity `json:"severity"`
	Package  string                `json:"package"`
	// Installed is the version in the image, Fixed the first one without the vulnerability; absent while there is none.
	Installed string `json:"installed"`
	Fixed     string `json:"fixed,omitempty"`
	Title     string `json:"title,omitempty"`
	// Path is the file of the image the package is in; absent for a package of its distribution.
	Path string `json:"path,omitempty"`
	// URL is a page about it.
	URL string `json:"url,omitempty"`
	// Accepted says every service running the image accepts it; Acceptances are those that do.
	Accepted    bool                      `json:"accepted,omitempty"`
	Acceptances []VulnerabilityAcceptance `json:"acceptances,omitempty"`
}

// VulnerabilityAcceptance is a service that accepts a vulnerability of its image in its project's file, and why.
type VulnerabilityAcceptance struct {
	Project string `json:"project"`
	Service string `json:"service"`
	Env     string `json:"env"`
	Reason  string `json:"reason"`
	// Until is the last day it is accepted, as 2027-03-01; absent when it has no end.
	Until string `json:"until,omitempty"`
}
