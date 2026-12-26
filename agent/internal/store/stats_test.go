package store

import (
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

func sample(at time.Duration, ref model.Ref, container string, cpu float64, mem uint64) StatSample {
	return StatSample{Time: t0.Add(at), Ref: ref, Container: container, CPUPercent: cpu, MemUsage: mem, MemLimit: 1000}
}

var pg = model.Ref{Project: "shop", Service: "db", Env: "production"}

func TestStatsHistoryFollowsTheServiceAcrossContainersAndSumsTheSwitchOverlap(t *testing.T) {
	st := open(t)
	// web-a serves, then a deployment starts web-b: for one cycle both run, then only web-b. "db" is another service.
	must(t, st.AddStats(ctx, []StatSample{sample(0, web, "web-a", 10, 100), sample(0, pg, "db", 5, 50)}))
	must(t, st.AddStats(ctx, []StatSample{sample(30*time.Second, web, "web-a", 10, 100), sample(30*time.Second, web, "web-b", 20, 200)}))
	must(t, st.AddStats(ctx, []StatSample{sample(60*time.Second, web, "web-b", 30, 300)}))
	// The same service in another environment is not the same history.
	must(t, st.AddStats(ctx, []StatSample{sample(60*time.Second, webS, "web-s", 99, 999)}))

	// Asked by the newest container, the history is the service's, from before this container existed.
	pts, err := st.StatsHistory(ctx, "web-b", t0, 30*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	if len(pts) != 3 {
		t.Fatalf("want 3 points, got %+v", pts)
	}
	if pts[0].CPUPercent != 10 || pts[1].CPUPercent != 30 || pts[1].MemUsage != 300 || pts[2].CPUPercent != 30 {
		t.Errorf("the overlap must add both versions up, and db and staging must not leak in: %+v", pts)
	}
	if !pts[0].Time.Equal(t0) || pts[0].MemLimit != 1000 {
		t.Errorf("unexpected first point %+v", pts[0])
	}

	byRef, err := st.ServiceStatsHistory(ctx, web, t0, 30*time.Second)
	if err != nil || len(byRef) != 3 || byRef[1].MemUsage != 300 {
		t.Errorf("asked by reference: %+v %v", byRef, err)
	}
	if none, err := st.ServiceStatsHistory(ctx, api, t0, time.Minute); none != nil || err != nil {
		t.Errorf("a service never sampled has no history: %+v %v", none, err)
	}

	// since cuts the beginning off.
	if pts, _ := st.StatsHistory(ctx, "web-b", t0.Add(45*time.Second), 30*time.Second); len(pts) != 1 || pts[0].CPUPercent != 30 {
		t.Errorf("since: %+v", pts)
	}
	// A container never sampled has no history, and is not an error.
	if pts, err := st.StatsHistory(ctx, "nope", t0, time.Minute); pts != nil || err != nil {
		t.Errorf("unknown container: %+v %v", pts, err)
	}
}

func TestStatsOfAContainerTheAgentDoesNotManageAreItsOwn(t *testing.T) {
	st := open(t)
	must(t, st.AddStats(ctx, []StatSample{
		sample(0, model.Ref{}, "redis", 1, 10), sample(0, model.Ref{}, "nginx", 2, 20), sample(0, web, "web-a", 4, 40),
	}))
	pts, err := st.StatsHistory(ctx, "redis", t0, time.Minute)
	if err != nil || len(pts) != 1 || pts[0].CPUPercent != 1 || pts[0].MemUsage != 10 {
		t.Errorf("an unmanaged container is not summed with the other unmanaged ones: %+v %v", pts, err)
	}
}

func TestStatsHistoryAveragesBucketsButKeepsThePeak(t *testing.T) {
	st := open(t)
	for i, cpu := range []float64{10, 90, 20, 40} { // four 30 s samples: two 1-minute buckets
		must(t, st.AddStats(ctx, []StatSample{sample(time.Duration(i)*30*time.Second, web, "web", cpu, uint64(100*(i+1)))}))
	}
	pts, err := st.StatsHistory(ctx, "web", t0, time.Minute)
	if err != nil || len(pts) != 2 {
		t.Fatalf("%+v %v", pts, err)
	}
	if pts[0].CPUPercent != 50 || pts[0].CPUMax != 90 || pts[0].MemUsage != 150 || pts[0].MemMax != 200 {
		t.Errorf("first bucket: %+v", pts[0])
	}
	if pts[1].CPUPercent != 30 || pts[1].CPUMax != 40 {
		t.Errorf("second bucket: %+v", pts[1])
	}
}

func TestLatestUsageIsTheLastCycleOnlyWhileItIsFresh(t *testing.T) {
	st := open(t)
	if got, err := st.LatestUsage(ctx, t0); got != nil || err != nil {
		t.Errorf("nothing sampled: %+v %v", got, err)
	}
	must(t, st.AddStats(ctx, []StatSample{sample(0, web, "web-a", 10, 100), sample(0, pg, "db", 5, 50)}))
	must(t, st.AddStats(ctx, []StatSample{
		sample(30*time.Second, web, "web-a", 10, 100), sample(30*time.Second, web, "web-b", 20, 200),
		sample(30*time.Second, model.Ref{}, "portainer", 90, 900),
	}))
	got, err := st.LatestUsage(ctx, t0)
	if err != nil || len(got) != 1 {
		t.Fatalf("the services of the last cycle, without a container that is nobody's nor one that stopped: %+v %v", got, err)
	}
	if u := got[0]; u.Ref != web || u.CPUPercent != 30 || u.MemUsage != 300 || u.MemLimit != 1000 {
		t.Errorf("both versions of a switch are added up: %+v", u)
	}
	if got, _ := st.LatestUsage(ctx, t0.Add(time.Minute)); got != nil {
		t.Errorf("a sampling that stopped must not read as a constant usage: %+v", got)
	}
}
