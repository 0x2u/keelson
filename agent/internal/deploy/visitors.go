package deploy

import (
	"context"
	"fmt"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

// A new version that takes visitors is judged by what they get too, as the proxy's access log says it: a page the checks do
// not know can fail for everybody. There is nothing to set. The bounds are wide, because going back is a strong answer: a
// lone error, a robot trying an old address or a site that always had errors must not undo a good deployment.
const (
	// visitorErrors is the least number of requests answered with a 5xx that counts.
	visitorErrors = 5
	// visitorErrorPercent is the least share of the requests they must be.
	visitorErrorPercent = 10
	// visitorWorse is how many times the share before the deployment they must be.
	visitorWorse = 2
	// visitorsBefore is how far back that share is read.
	visitorsBefore = time.Hour
)

// Visitors is what the access log says of the requests of a service (*traffic.Recorder).
type Visitors interface {
	// Recent returns the requests that began after since, and those answered with a 5xx; ok is false when nothing is known.
	Recent(ref model.Ref, since time.Time) (requests, errors int64, ok bool)
}

// SetVisitors gives the engine what the access log says; without it a new version is judged by its checks alone.
func (e *Engine) SetVisitors(v Visitors) { e.visitors.Store(&v) }

// visitorGate judges a new version by its visitors.
type visitorGate struct {
	from Visitors
	// before is the share of errors, in percent, over the hour before the deployment.
	before float64
}

// newVisitorGate prepares the judgement before the new version gets a visitor. nil when there is none to make: nothing
// serves to go back to, no route, no access log read, or a deployment that itself goes back to an earlier version, which
// nothing should undo.
func (e *Engine) newVisitorGate(ctx context.Context, r *Run) *visitorGate {
	from := e.visitors.Load()
	ro := r.Detail.Rollout
	if from == nil || r.Rollback || !ro.Routed || ro.Previous == nil {
		return nil
	}
	now := e.now()
	if _, _, ok := (*from).Recent(r.Ref, now); !ok {
		return nil
	}
	g := &visitorGate{from: *from}
	buckets, err := e.st.TrafficSeries(ctx, store.TrafficFilter{Ref: &r.Ref}, now.Add(-visitorsBefore), visitorsBefore, false)
	if err != nil {
		r.Log.Warn("could not read the traffic before this deployment, so its visitors do not judge it: %v", err)
		return nil
	}
	var requests, errors int64
	for _, b := range buckets {
		requests += b.Requests
		errors += b.S5xx
	}
	g.before = share(errors, requests)
	return g
}

// round judges the requests since the visitors were last sent to the new version.
func (g *visitorGate) round(r *Run, c *apitypes.RolloutCheck) error {
	requests, errors, ok := g.from.Recent(r.Ref, r.Detail.Rollout.Traffic.Since)
	if !ok {
		return nil // the log went away meanwhile: neither for nor against the version
	}
	text := "no request yet"
	if requests > 0 {
		text = fmt.Sprintf("%d of %d requests answered with a server error", errors, requests)
	}
	if pct := share(errors, requests); errors >= visitorErrors && pct >= visitorErrorPercent && pct >= visitorWorse*g.before {
		err := fmt.Errorf("visitors get errors: %s (%.0f%%, against %.0f%% in the hour before)", text, pct, g.before)
		r.looked(c, apitypes.RolloutFailed, err.Error())
		return err
	}
	r.looked(c, apitypes.RolloutPassed, text)
	return nil
}

func share(errors, requests int64) float64 {
	if requests == 0 {
		return 0
	}
	return float64(errors) / float64(requests) * 100
}
