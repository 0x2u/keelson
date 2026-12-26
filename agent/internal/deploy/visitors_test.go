package deploy

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

// fakeVisitors answers what the access log would say, and remembers since when it was asked.
type fakeVisitors struct {
	requests, errors int64
	unread           bool
	since            time.Time
}

func (f *fakeVisitors) Recent(_ model.Ref, since time.Time) (int64, int64, bool) {
	f.since = since
	return f.requests, f.errors, !f.unread
}

// before records what the service answered half an hour ago.
func (r *rig) before(requests, errors int) {
	r.t.Helper()
	row := store.TrafficRow{Minute: time.Now().Add(-30 * time.Minute).Truncate(time.Minute), Host: "shop.example.com", Ref: webRef}
	for i := range requests {
		status := 200
		if i < errors {
			status = 500
		}
		row.Add(status, 1, 1)
	}
	if err := r.st.AddTraffic(context.Background(), []store.TrafficRow{row}, nil, store.TrafficCursor{}); err != nil {
		r.t.Fatal(err)
	}
}

func TestVisitorsJudgeANewVersion(t *testing.T) {
	for name, c := range map[string]struct {
		visitors       fakeVisitors
		before, broken int
		want           string
	}{
		"most get an error":                     {fakeVisitors{requests: 12, errors: 8}, 100, 1, store.StatusRolledBack},
		"a site with no visitor before":         {fakeVisitors{requests: 5, errors: 5}, 0, 0, store.StatusRolledBack},
		"a lone error":                          {fakeVisitors{requests: 4, errors: 4}, 100, 0, store.StatusSucceeded},
		"few among many":                        {fakeVisitors{requests: 1000, errors: 40}, 100, 0, store.StatusSucceeded},
		"no worse than before":                  {fakeVisitors{requests: 100, errors: 40}, 100, 30, store.StatusSucceeded},
		"twice as bad as before":                {fakeVisitors{requests: 100, errors: 60}, 100, 30, store.StatusRolledBack},
		"nobody came":                           {fakeVisitors{}, 100, 0, store.StatusSucceeded},
		"no access log: the checks alone judge": {fakeVisitors{requests: 12, errors: 12, unread: true}, 0, 0, store.StatusSucceeded},
	} {
		t.Run(name, func(t *testing.T) {
			r := newRig(t, shopYAML(shopOpts{}))
			r.serve(webRef, webV1)
			if c.before > 0 {
				r.before(c.before, c.broken)
			}
			r.e.SetVisitors(&c.visitors)
			d := r.deploy(webRef, Request{Tag: "v2"})
			wantStatus(t, d, c.want)
			ro := rolloutOf(t, d)
			last := ro.Soak.Checks[len(ro.Soak.Checks)-1]
			if judged := last.Name == "visitors"; judged == c.visitors.unread {
				t.Errorf("last check %+v", last)
			}
			if c.want == store.StatusRolledBack && (!strings.Contains(ro.Soak.Error, "visitors get errors") || last.Status != apitypes.RolloutFailed || ro.Traffic.To != apitypes.TrafficPrevious) {
				t.Errorf("soak %+v, traffic %+v", ro.Soak, ro.Traffic)
			}
		})
	}
}

// Requests count from the moment the visitors were sent to the new version, not from the start of the soak: the drain
// before it already serves them.
func TestVisitorsCountFromTheSwitch(t *testing.T) {
	r := newRig(t, strings.Replace(shopYAML(shopOpts{}), "drain: 0s", "drain: 20ms", 1))
	r.serve(webRef, webV1)
	v := &fakeVisitors{requests: 9}
	r.e.SetVisitors(v)
	d := r.deploy(webRef, Request{Tag: "v2"})
	wantStatus(t, d, store.StatusSucceeded)
	ro := rolloutOf(t, d)
	if !v.since.Equal(ro.Traffic.Since) || !v.since.Before(*ro.Soak.StartedAt) {
		t.Errorf("asked since %v; switched %v, soak began %v", v.since, ro.Traffic.Since, ro.Soak.StartedAt)
	}
}

// A canary ends at the step whose visitors get errors, before everybody gets the version.
func TestVisitorsEndACanary(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{webRun: "      canary: {steps: [10, 50], hold: 10ms}\n"}))
	r.serve(webRef, webV1)
	r.e.SetVisitors(&fakeVisitors{requests: 40, errors: 6})
	d := r.deploy(webRef, Request{Tag: "v2"})
	wantStatus(t, d, store.StatusRolledBack)
	ro := rolloutOf(t, d)
	if ro.Canary[0].Status != apitypes.RolloutFailed || ro.Canary[1].Status != apitypes.RolloutPending || !strings.Contains(ro.Canary[0].Error, "visitors get errors") {
		t.Errorf("canary %+v", ro.Canary)
	}
}

// Going back to an earlier version, and a first version, are not judged: there is nothing better to put back.
func TestVisitorsDoNotUndoARollback(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{}))
	r.e.SetVisitors(&fakeVisitors{requests: 20, errors: 20})
	wantStatus(t, r.deploy(webRef, Request{Tag: "v1"}), store.StatusSucceeded)
	r.e.SetVisitors(&fakeVisitors{})
	wantStatus(t, r.deploy(webRef, Request{Tag: "v2"}), store.StatusSucceeded)
	r.e.SetVisitors(&fakeVisitors{requests: 20, errors: 20})
	id, _, err := r.e.Rollback(context.Background(), webRef, "me")
	if err != nil {
		t.Fatal(err)
	}
	wantStatus(t, r.await(id), store.StatusSucceeded)
}
