package api

import (
	"context"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/notify"
)

type fakeSites struct{}

func (fakeSites) Check(_ context.Context, hosts []string) []apitypes.SiteVisit {
	out := make([]apitypes.SiteVisit, len(hosts))
	for i, h := range hosts {
		out[i] = apitypes.SiteVisit{Host: h, Outcome: apitypes.SiteUp, Status: 200, DurationMs: 12}
	}
	return out
}

func TestSitesAreVisitedByNameOnly(t *testing.T) {
	r := newRig(t)
	var out apitypes.SiteVisits
	r.sign("POST", "/v2/sites/visit", apitypes.SiteVisitRequest{Hosts: []string{"a.example.com", "b.example.com"}}).decode(t, &out)
	if len(out.Sites) != 2 || out.Sites[1].Host != "b.example.com" {
		t.Errorf("%+v", out)
	}
	for name, hosts := range map[string][]string{
		"none": {}, "an address": {"10.0.0.1"}, "a port": {"a.example.com:22"}, "a wildcard": {"*.example.com"},
		"too many": slices.Repeat([]string{"a.example.com"}, apitypes.MaxSiteVisits+1),
	} {
		if a := r.sign("POST", "/v2/sites/visit", apitypes.SiteVisitRequest{Hosts: hosts}); a.status != 400 {
			t.Errorf("%s: %d", name, a.status)
		}
	}
}

func TestASiteThatVisitorsCannotReachIsTold(t *testing.T) {
	r := newRig(t)
	ref := model.Of("shop", "web", "production")
	down := apitypes.SiteReport{Host: "shop.example.com", Service: &ref, Server: "atlas", State: apitypes.SiteStateDown, Since: time.Now().Add(-4 * time.Minute), Outcome: apitypes.SiteError, Status: 502}
	var out apitypes.ServerReportResult
	r.sign("POST", "/v2/notifications/site", down).decode(t, &out)
	up := down
	up.State, up.Outcome, up.Status = apitypes.SiteStateRecovered, apitypes.SiteUp, 200
	r.sign("POST", "/v2/notifications/site", up)
	if len(out.Channels) != 1 || len(r.notes.told) != 2 {
		t.Fatalf("%+v %+v", out, r.notes.told)
	}
	first, second := r.notes.told[0], r.notes.told[1]
	if first.Type != notify.EventSiteUnreachable || first.Severity != notify.SeverityCritical || first.Ref != ref || first.Server != "atlas" ||
		!strings.Contains(first.Title, "shop.example.com") || !strings.Contains(first.Message, "HTTP 502") || !strings.Contains(first.Message, "(4m)") {
		t.Errorf("%+v", first)
	}
	if second.Type != notify.EventSiteRecovered || second.Severity != notify.SeverityInfo {
		t.Errorf("%+v", second)
	}
	for name, change := range map[string]func(*apitypes.SiteReport){
		"a host of lines":    func(q *apitypes.SiteReport) { q.Host = "a.example.com\nb" },
		"a server of lines":  func(q *apitypes.SiteReport) { q.Server = "a\nb" },
		"no server":          func(q *apitypes.SiteReport) { q.Server = "" },
		"no service name":    func(q *apitypes.SiteReport) { q.Service = &model.Ref{Project: "shop"} },
		"no time":            func(q *apitypes.SiteReport) { q.Since = time.Time{} },
		"the future":         func(q *apitypes.SiteReport) { q.Since = time.Now().Add(time.Hour) },
		"down, and it is up": func(q *apitypes.SiteReport) { q.Outcome = apitypes.SiteUp },
		"a state of its own": func(q *apitypes.SiteReport) { q.State = "sleepy" },
		"an unknown outcome": func(q *apitypes.SiteReport) { q.Outcome = "gone" },
	} {
		bad := down
		change(&bad)
		if a := r.sign("POST", "/v2/notifications/site", bad); a.status != 400 {
			t.Errorf("%s: %d", name, a.status)
		}
	}
	if len(r.notes.told) != 2 {
		t.Error("a refused report was sent")
	}
}
