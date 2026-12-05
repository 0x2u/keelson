package notify

import (
	"context"
	"fmt"
	"log/slog"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

const (
	// TrafficWindow is the span a host's share of errors is judged over.
	TrafficWindow = 5 * time.Minute
	trafficEvery  = time.Minute
	// trafficCriticalPercent is the share of errors from which traffic.errors is critical: most visitors get an error.
	trafficCriticalPercent = 50
)

// TrafficCount is what one host served over the window: its requests and those answered with a 5xx. Ref is the service the
// host's route sends visitors to, zero for none; Host is empty for the requests no route answers for.
type TrafficCount struct {
	Host string
	model.Ref
	Requests, Errors int64
}

// TrafficReader returns, per host, what the proxy served from since on (store.TrafficWindows in production).
type TrafficReader func(ctx context.Context, since time.Time) ([]TrafficCount, error)

// TrafficMonitor raises traffic.errors when a host answers too many requests with a 5xx, and traffic.recovered when it no
// longer does. A host is judged over the last TrafficWindow and only with enough requests; its alert ends below half the
// threshold (or with no 5xx at all, whatever the number of requests), so a share hovering around the threshold does not
// alert every minute. A host that recovered less than the cooldown ago is held back like a flapping service.
type TrafficMonitor struct {
	read TrafficReader
	emit func(Event)
	// thresholds returns the share of errors in percent, the minimum number of requests and the cooldown, asked at every
	// check so that a reload takes effect at once.
	thresholds func() (percent, minRequests int, cooldown time.Duration)
	log        *slog.Logger
	now        func() time.Time

	hosts map[string]*trafficAlert
}

// trafficAlert is what the monitor knows of one host.
type trafficAlert struct {
	ref       model.Ref
	raised    bool
	since     time.Time // when the alert was raised
	lastAlert time.Time // the last traffic.errors sent
}

// NewTrafficMonitor returns a monitor.
func NewTrafficMonitor(read TrafficReader, emit func(Event), thresholds func() (int, int, time.Duration), log *slog.Logger) *TrafficMonitor {
	if log == nil {
		log = slog.Default()
	}
	return &TrafficMonitor{read: read, emit: emit, thresholds: thresholds, log: log, now: time.Now, hosts: map[string]*trafficAlert{}}
}

// Check makes one pass.
func (m *TrafficMonitor) Check(ctx context.Context) {
	now := m.now()
	counts, err := m.read(ctx, now.Add(-TrafficWindow))
	if err != nil {
		if ctx.Err() == nil {
			m.log.Warn("could not read the traffic of the proxy", "err", err)
		}
		return
	}
	percent, minRequests, cooldown := m.thresholds()
	seen := map[string]bool{}
	for _, c := range counts {
		if c.Host == "" {
			continue // the requests no route answers for: scanners and stale names, not an application
		}
		seen[c.Host] = true
		a := m.hosts[c.Host]
		if a == nil {
			a = &trafficAlert{}
			m.hosts[c.Host] = a
		}
		a.ref = c.Ref
		share := 0.0
		if c.Requests > 0 {
			share = float64(c.Errors) / float64(c.Requests) * 100
		}
		switch {
		case !a.raised && c.Requests >= int64(minRequests) && share >= float64(percent):
			if !a.lastAlert.IsZero() && now.Sub(a.lastAlert) < cooldown {
				m.log.Info("traffic.errors held back: the host alerted recently", "host", c.Host, "cooldown", cooldown)
				continue
			}
			a.raised, a.since, a.lastAlert = true, now, now
			severity := SeverityWarning
			if share >= trafficCriticalPercent {
				severity = SeverityCritical
			}
			m.emit(Event{
				Type: EventTrafficErrors, Severity: severity, Ref: c.Ref,
				Title: fmt.Sprintf("%s answers %s of its requests with an error", c.Host, shareText(share)),
				Message: fmt.Sprintf("%d of %d requests in the last %s were answered with a 5xx. Alert threshold: %d%% over at least %d requests.",
					c.Errors, c.Requests, minutes(TrafficWindow), percent, minRequests),
			})
		case a.raised && (c.Errors == 0 || (c.Requests >= int64(minRequests) && share < float64(percent)/2)):
			m.recover(c.Host, a, now, fmt.Sprintf("%s of %d requests in the last %s were answered with a 5xx.", shareText(share), c.Requests, minutes(TrafficWindow)))
		}
	}
	// A raised host that served nothing over the window has no failing request left.
	for host, a := range m.hosts {
		if a.raised && !seen[host] {
			m.recover(host, a, now, fmt.Sprintf("No request in the last %s.", minutes(TrafficWindow)))
		}
	}
}

func (m *TrafficMonitor) recover(host string, a *trafficAlert, now time.Time, message string) {
	a.raised = false
	m.emit(Event{
		Type: EventTrafficRecovered, Severity: SeverityInfo, Ref: a.ref,
		Title:   fmt.Sprintf("%s answers normally again", host),
		Message: fmt.Sprintf("%s The errors lasted %s.", message, now.Sub(a.since).Round(time.Minute)),
	})
}

// Run checks every minute until ctx ends, starting at once.
func (m *TrafficMonitor) Run(ctx context.Context) {
	t := time.NewTicker(trafficEvery)
	defer t.Stop()
	for {
		m.Check(ctx)
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// shareText writes a percentage with a decimal under 10%: "2.5%", "37%".
func shareText(p float64) string {
	if p < 10 {
		return fmt.Sprintf("%.1f%%", p)
	}
	return fmt.Sprintf("%.0f%%", p)
}

func minutes(d time.Duration) string { return fmt.Sprintf("%d minutes", int(d.Minutes())) }
