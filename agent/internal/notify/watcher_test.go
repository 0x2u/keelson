package notify

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

// svc is a service of the shop project in production.
func svc(name string) model.Ref { return model.Of("shop", name, model.EnvProduction) }

type fakeSource struct {
	states []ServiceState
	err    error
}

func (f *fakeSource) Observe(context.Context) ([]ServiceState, error) { return f.states, f.err }

type recorder struct{ events []Event }

func (r *recorder) emit(e Event) { r.events = append(r.events, e) }

func (r *recorder) types() string {
	var out []string
	for _, e := range r.events {
		out = append(out, e.Type+":"+e.Ref.Service)
	}
	return strings.Join(out, ",")
}

func newWatcher(src Source, threshold int) (*Watcher, *recorder, *time.Time) {
	rec := &recorder{}
	w := NewWatcher(src, rec.emit, time.Second, threshold, quiet)
	clock := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	w.now = func() time.Time { return clock }
	return w, rec, &clock
}

var (
	up        = ServiceState{Ref: svc("web"), Present: true, Running: true, Health: "healthy"}
	exited    = ServiceState{Ref: svc("web"), Present: true, Running: false, ExitCode: 137}
	unhealthy = ServiceState{Ref: svc("web"), Present: true, Running: true, Health: "unhealthy"}
)

func check(t *testing.T, w *Watcher, src *fakeSource, s ...ServiceState) {
	t.Helper()
	src.states = s
	if err := w.Check(context.Background()); err != nil {
		t.Fatal(err)
	}
}

func TestAnAppIsDownOnlyAfterSeveralBadObservationsAndAnnouncedOnce(t *testing.T) {
	src := &fakeSource{}
	w, rec, _ := newWatcher(src, 3)
	check(t, w, src, up)
	check(t, w, src, exited)
	check(t, w, src, exited)
	if len(rec.events) != 0 {
		t.Fatalf("two bad observations are not enough: %s", rec.types())
	}
	check(t, w, src, exited)
	check(t, w, src, exited)
	check(t, w, src, exited)
	if rec.types() != "service.down:web" {
		t.Errorf("down must be announced once, got %s", rec.types())
	}
	e := rec.events[0]
	if e.Severity != SeverityCritical || !strings.Contains(e.Message, "exit code 137") {
		t.Errorf("unexpected event: %+v", e)
	}
}

func TestARecoveryIsAnnouncedWithTheOutageDuration(t *testing.T) {
	src := &fakeSource{}
	w, rec, clock := newWatcher(src, 1)
	check(t, w, src, up)
	check(t, w, src, unhealthy)
	*clock = clock.Add(95 * time.Second)
	check(t, w, src, up)
	if rec.types() != "service.down:web,service.recovered:web" {
		t.Fatalf("got %s", rec.types())
	}
	if !strings.Contains(rec.events[1].Message, "1m35s") {
		t.Errorf("recovery should say how long it was down: %q", rec.events[1].Message)
	}
	check(t, w, src, up)
	if len(rec.events) != 2 {
		t.Error("staying healthy must not repeat the recovery")
	}
}

func TestABlipShorterThanTheThresholdNeverAlerts(t *testing.T) {
	src := &fakeSource{}
	w, rec, _ := newWatcher(src, 3)
	check(t, w, src, up)
	check(t, w, src, exited)
	check(t, w, src, exited)
	check(t, w, src, up) // back before the third bad observation
	check(t, w, src, exited)
	check(t, w, src, exited)
	if len(rec.events) != 0 {
		t.Errorf("the counter must restart after a good observation: %s", rec.types())
	}
}

func TestADeploymentInProgressIsNotAnOutage(t *testing.T) {
	src := &fakeSource{}
	w, rec, _ := newWatcher(src, 1)
	check(t, w, src, up)
	busy := exited
	busy.Busy = true
	for range 5 {
		check(t, w, src, busy) // an in-place deployment stops the container on purpose
	}
	if len(rec.events) != 0 {
		t.Errorf("a busy app gets no verdict: %s", rec.types())
	}
	check(t, w, src, up)
	if len(rec.events) != 0 {
		t.Error("and no recovery either, since it never counted as down")
	}
}

func TestAContainerThatIsStillStartingGetsNoVerdict(t *testing.T) {
	src := &fakeSource{}
	w, rec, _ := newWatcher(src, 1)
	check(t, w, src, up)
	starting := ServiceState{Ref: svc("web"), Present: true, Running: true, Health: "starting"}
	check(t, w, src, starting)
	if len(rec.events) != 0 {
		t.Errorf("a health check that has not answered yet is not a failure: %s", rec.types())
	}
}

func TestAnAppThatWasNeverDeployedIsIgnoredButAVanishedOneIsNot(t *testing.T) {
	src := &fakeSource{}
	w, rec, _ := newWatcher(src, 1)
	for range 3 {
		check(t, w, src, ServiceState{Ref: svc("web")}) // configured, never deployed
	}
	if len(rec.events) != 0 {
		t.Fatalf("an app with no container yet is not down: %s", rec.types())
	}
	check(t, w, src, up)
	check(t, w, src, ServiceState{Ref: svc("web")}) // its container disappeared
	if rec.types() != "service.down:web" || !strings.Contains(rec.events[0].Message, "gone") {
		t.Errorf("got %s", rec.types())
	}
}

func TestRestartingContainersAndAppsAreTrackedIndependently(t *testing.T) {
	src := &fakeSource{}
	w, rec, _ := newWatcher(src, 1)
	api := ServiceState{Ref: svc("api"), Present: true, Running: true}
	check(t, w, src, up, api)
	check(t, w, src, ServiceState{Ref: svc("web"), Present: true, Running: true, Restarting: true}, api)
	if rec.types() != "service.down:web" || !strings.Contains(rec.events[0].Message, "restarting") {
		t.Errorf("got %s", rec.types())
	}
	check(t, w, src, up, ServiceState{Ref: svc("api"), Present: true, Running: false})
	if rec.types() != "service.down:web,service.recovered:web,service.down:api" {
		t.Errorf("got %s", rec.types())
	}
}

func TestObservationErrorsAreReturnedAndChangeNothing(t *testing.T) {
	src := &fakeSource{err: errors.New("docker unreachable")}
	w, rec, _ := newWatcher(src, 1)
	if err := w.Check(context.Background()); err == nil {
		t.Error("want the error")
	}
	if len(rec.events) != 0 {
		t.Error("not knowing is not the same as being down")
	}
}

func TestEventTypesAreTheConfiguredNames(t *testing.T) {
	src := &fakeSource{}
	w, rec, _ := newWatcher(src, 1)
	check(t, w, src, up)
	check(t, w, src, exited)
	check(t, w, src, up)
	if rec.events[0].Ref != svc("web") || rec.events[1].Ref != svc("web") {
		t.Errorf("an event names the service it is about: %+v", rec.events)
	}
	if rec.events[0].Type != EventServiceDown || rec.events[1].Type != EventServiceRecovered {
		t.Errorf("types must match the names users put in `events`: %s", rec.types())
	}
}

func TestAServiceShortOfReplicasIsSaidOnceAndIsNoOutage(t *testing.T) {
	few := up
	few.Short = "Only 2 of its 3 replicas serve"
	src := &fakeSource{}
	w, rec, clock := newWatcher(src, 2)
	w.SetCooldown(5 * time.Minute)
	sink := &fakeAvailability{}
	w.record = sink
	check(t, w, src, up)
	check(t, w, src, few)
	if len(rec.events) != 0 {
		t.Fatalf("one look is not enough: %s", rec.types())
	}
	check(t, w, src, few)
	check(t, w, src, few)
	if rec.types() != "service.degraded:web" || rec.events[0].Severity != SeverityWarning || !strings.Contains(rec.events[0].Message, "2 of its 3") {
		t.Fatalf("%s %+v", rec.types(), rec.events)
	}
	check(t, w, src, up)
	if rec.types() != "service.degraded:web,service.recovered:web" {
		t.Fatalf("%s", rec.types())
	}
	check(t, w, src, few)
	check(t, w, src, few)
	if len(rec.events) != 2 {
		t.Errorf("a replica that flaps is said once per cooldown: %s", rec.types())
	}
	*clock = clock.Add(6 * time.Minute)
	check(t, w, src, few)
	if len(rec.events) != 3 {
		t.Errorf("still short once the cooldown is over: %s", rec.types())
	}
	if strings.Contains(sink.log(), "down") {
		t.Errorf("a service that serves was recorded as down: %s", sink.log())
	}
	// Then the last ones die: one message for the outage, one for its end, none for the replicas it says the same of.
	check(t, w, src, exited)
	check(t, w, src, exited)
	check(t, w, src, up)
	check(t, w, src, up)
	if got := rec.types(); !strings.HasSuffix(got, "service.degraded:web,service.down:web,service.recovered:web") {
		t.Errorf("%s", got)
	}
}
