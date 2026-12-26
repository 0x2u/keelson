package api

import (
	"context"
	"encoding/json"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/deploy"
	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/store"
)

// replicaDocker is an engine whose containers each have a log of their own.
type replicaDocker struct {
	*fakeDocker
	gone map[string]bool
	past map[string][]docker.LogLine
	// live is what each container writes after its past, once followed.
	live map[string][]docker.LogLine

	mu    sync.Mutex
	since map[string]string
}

func (f *replicaDocker) Inspect(ctx context.Context, id string) (*docker.Detail, error) {
	if f.gone[id] {
		return nil, &docker.Error{Status: 404, Message: "no such container"}
	}
	return f.fakeDocker.Inspect(ctx, id)
}

func (f *replicaDocker) Logs(_ context.Context, id string, opt docker.LogOptions, fn func(docker.LogLine) error) error {
	lines := f.past[id]
	if opt.Follow {
		f.mu.Lock()
		f.since[id] = opt.Since
		f.mu.Unlock()
		// The engine answers from the moment asked, which the last line read has.
		lines = append(append([]docker.LogLine{}, lines[len(lines)-1:]...), f.live[id]...)
	}
	for _, l := range lines {
		if err := fn(l); err != nil {
			return err
		}
	}
	return nil
}

func (f *replicaDocker) Stats(_ context.Context, id string, fn func(docker.Stats) error) error {
	err := fn(docker.Stats{Time: time.Now(), CPUPercent: 50, MemUsage: 100, MemLimit: 1000, NetRx: 1, PIDs: 2})
	time.Sleep(300 * time.Millisecond) // it runs on while the others give theirs
	return err
}

func replicaRig(t *testing.T) (*rig, *replicaDocker) {
	t.Helper()
	at := func(s int) time.Time { return time.Date(2026, 10, 20, 10, 0, s, 0, time.UTC) }
	out := func(s int, text string) docker.LogLine {
		return docker.LogLine{Time: at(s), Stream: "stdout", Line: text}
	}
	dk := &replicaDocker{fakeDocker: &fakeDocker{}, gone: map[string]bool{}, since: map[string]string{},
		past: map[string][]docker.LogLine{"w": {out(1, "one"), out(4, "four")}, "w-2": {out(2, "two"), out(3, "three")}, "w-3": {out(5, "five")}},
		live: map[string][]docker.LogLine{"w-2": {out(6, "six")}},
	}
	r := newRig(t, func(r *rig) { r.deps.Docker = dk })
	st := store.ServiceState{Ref: webRef, Kind: "container", Version: "x:1", Container: "w", HostPort: 4001,
		Others: []store.Replica{{Container: "w-2", HostPort: 4002}, {Container: "w-3", HostPort: 4003}}}
	if err := r.st.SetServiceState(context.Background(), st, time.Now()); err != nil {
		t.Fatal(err)
	}
	return r, dk
}

func webPath(rest string) string { return "/v2/services/" + url.PathEscape(webRef.String()) + rest }

func TestTheLogOfAServiceWithReplicasIsThatOfAllOfThemInOrder(t *testing.T) {
	r, dk := replicaRig(t)
	read := func(path string) (texts, from []string) {
		t.Helper()
		body := string(r.get(path).body)
		for _, l := range strings.Split(body, "\n") {
			if data, ok := strings.CutPrefix(l, "data: "); ok && strings.Contains(data, `"line"`) {
				var got apitypes.LogLine
				if err := json.Unmarshal([]byte(data), &got); err != nil {
					t.Fatal(err)
				}
				texts, from = append(texts, got.Line), append(from, got.Replica)
			}
		}
		return texts, from
	}
	texts, from := read(webPath("/logs?tail=4"))
	if strings.Join(texts, " ") != "two three four five six" || strings.Join(from, " ") != "w-2 w-2 w w-3 w-2" {
		t.Errorf("the last four lines of all, then the new ones, each once: %v from %v", texts, from)
	}
	if dk.since["w"] != "1792490404.000000000" {
		t.Errorf("a log is followed from its last line, got %q", dk.since["w"])
	}
	if texts, _ := read(webPath("/logs?replica=w-3")); strings.Join(texts, " ") != "five" && strings.Join(texts, " ") != "five five" {
		t.Errorf("one replica alone: %v", texts)
	}
	if a := r.get(webPath("/logs?replica=nope")); a.status != 404 {
		t.Errorf("an unknown replica: %d", a.status)
	}
	dk.gone["w-2"] = true
	if texts, _ := read(webPath("/logs")); strings.Contains(strings.Join(texts, " "), "two") {
		t.Errorf("a replica that is gone: %v", texts)
	}
}

func TestASearchReadsTheLogsOfEveryReplica(t *testing.T) {
	r, _ := replicaRig(t)
	var got apitypes.LogSearch
	r.get(webPath("/logs/search?limit=3")).decode(t, &got)
	var texts []string
	for _, l := range got.Lines {
		texts = append(texts, l.Replica+":"+l.Line)
	}
	if strings.Join(texts, " ") != "w-3:five w:four w-2:three" || !got.More || got.Logs != 3 || got.Of != 3 {
		t.Errorf("%v, %+v", texts, got)
	}
}

func TestTheLiveUsageOfAServiceWithReplicasIsTheirSum(t *testing.T) {
	r, _ := replicaRig(t)
	body := string(r.get(webPath("/stats/stream")).body)
	if !strings.Contains(body, `"cpu_percent":150`) || !strings.Contains(body, `"mem_usage":300`) || !strings.Contains(body, `"pids":6`) {
		t.Errorf("%s", body)
	}
	if body := string(r.get(webPath("/stats/stream?replica=w-2")).body); !strings.Contains(body, `"cpu_percent":50`) {
		t.Errorf("one replica: %s", body)
	}
}

func TestSumOfNeverGivesMoreMemoryThanTheHostHas(t *testing.T) {
	sum := sumOf(map[int]docker.Stats{0: {MemUsage: 2, MemLimit: 8}, 1: {MemUsage: 2, MemLimit: 8}}, 8)
	if sum.MemLimit != 8 || sum.MemPercent != 50 {
		t.Errorf("%+v", sum)
	}
}

func TestReplicasAreOnlyShownForAServiceThatHasOrWantsSeveral(t *testing.T) {
	one := []deploy.Replica{{Container: "w", State: deploy.ReplicaServing}}
	if replicasOf(1, nil) != nil || replicasOf(1, one) != nil {
		t.Error("a service with one container has no replicas to show")
	}
	if v := replicasOf(3, nil); v == nil || v.Wanted != 3 || v.Items == nil {
		t.Errorf("wanted, not deployed yet: %+v", v)
	}
	if v := replicasOf(1, append(one, deploy.Replica{Container: "w-2", State: deploy.ReplicaStopped, ExitCode: 1})); v == nil || len(v.Items) != 2 || v.Items[1].ExitCode != 1 {
		t.Errorf("still running two: %+v", v)
	}
}
