package api

import (
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/notify"
	"github.com/0x2u/keelson/agent/internal/sitecheck"
)

func (s *Server) siteRoutes(h map[string]http.HandlerFunc) {
	h["POST /v2/sites/visit"] = s.visitSites
	h["POST /v2/notifications/site"] = s.reportSite
}

// visitSites is POST /v2/sites/visit: a site is seen from the internet only by another machine than its own.
func (s *Server) visitSites(w http.ResponseWriter, r *http.Request) {
	if s.d.Sites == nil {
		unavailable(w, "the check of sites")
		return
	}
	var q apitypes.SiteVisitRequest
	if !decode(w, r, &q, true) {
		return
	}
	if len(q.Hosts) == 0 || len(q.Hosts) > apitypes.MaxSiteVisits {
		writeError(w, apitypes.CodeInvalid, "hosts names 1 to "+strconv.Itoa(apitypes.MaxSiteVisits)+" sites")
		return
	}
	for _, host := range q.Hosts {
		if !sitecheck.ValidHost(host) {
			writeError(w, apitypes.CodeInvalid, "hosts are full host names in lowercase, without a port or a wildcard")
			return
		}
	}
	writeJSON(w, r, http.StatusOK, apitypes.SiteVisits{Sites: s.d.Sites.Check(r.Context(), q.Hosts)})
}

// siteReasons says why visitors do not get the site. An outcome that is absent is no reason to raise an alarm.
var siteReasons = map[apitypes.SiteOutcome]string{
	apitypes.SiteError:          "It answers with an error",
	apitypes.SiteNoName:         "Its name leads to no address: look at its DNS record",
	apitypes.SiteUnresolved:     "Its name cannot be resolved: look at its DNS provider",
	apitypes.SiteBadCertificate: "Browsers refuse its certificate, or it has none",
	apitypes.SiteUnreachable:    "Nothing answers at its address: look at the DNS record, the firewall and the proxy",
	apitypes.SitePrivate:        "Its name leads to a private address: look at its DNS record",
}

// reportSite is POST /v2/notifications/site. What is sent is written here, not by the caller.
func (s *Server) reportSite(w http.ResponseWriter, r *http.Request) {
	if s.d.Notifier == nil {
		unavailable(w, "the notifier")
		return
	}
	var q apitypes.SiteReport
	if !decode(w, r, &q, true) {
		return
	}
	if !sitecheck.ValidHost(q.Host) {
		writeError(w, apitypes.CodeInvalid, "host is the full host name of a site")
		return
	}
	name := strings.TrimSpace(q.Server)
	if name == "" || utf8.RuneCountInString(name) > maxServerName || strings.ContainsFunc(name, unicode.IsControl) {
		writeError(w, apitypes.CodeInvalid, "server is the name of the server of the site, at most "+strconv.Itoa(maxServerName)+" characters")
		return
	}
	now := s.now()
	if q.Since.IsZero() || q.Since.After(now.Add(time.Minute)) {
		writeError(w, apitypes.CodeInvalid, "since is when the site was first found so")
		return
	}
	e := notify.Event{Server: name, Time: now}
	if q.Service != nil {
		if !q.Service.Valid() {
			writeError(w, apitypes.CodeInvalid, "service is a project, a service and an environment")
			return
		}
		e.Ref = *q.Service
	}
	lasted := model.FormatDuration(max(now.Sub(q.Since).Round(time.Minute), time.Minute))
	switch q.State {
	case apitypes.SiteStateDown:
		why, ok := siteReasons[q.Outcome]
		if !ok {
			writeError(w, apitypes.CodeInvalid, "outcome is why the site cannot be visited")
			return
		}
		if q.Outcome == apitypes.SiteError && q.Status >= 500 && q.Status <= 599 {
			why += fmt.Sprintf(" (HTTP %d)", q.Status)
		}
		e.Type, e.Severity, e.Title = notify.EventSiteUnreachable, notify.SeverityCritical, q.Host+" does not work for visitors"
		e.Message = fmt.Sprintf("%s. Seen from outside its server since %s UTC (%s).", why, q.Since.UTC().Format("2006-01-02 15:04"), lasted)
	case apitypes.SiteStateRecovered:
		e.Type, e.Severity, e.Title = notify.EventSiteRecovered, notify.SeverityInfo, q.Host+" works again"
		e.Message = fmt.Sprintf("Visitors could not reach it for %s.", lasted)
	default:
		writeError(w, apitypes.CodeInvalid, "state is unreachable or recovered")
		return
	}
	noteAudit(r, q.Host+": "+string(q.State))
	writeJSON(w, r, http.StatusOK, apitypes.ServerReportResult{Channels: s.d.Notifier.Tell(e)})
}
