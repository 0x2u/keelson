package api

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"sync"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/deploy"
	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
	"github.com/0x2u/keelson/agent/internal/traffic"
)

// A service with several replicas is read as one: its log is the lines of all of them in the order they were written, its
// usage their sum. `?replica=` reads one alone.

// running is one container of a service. replica is its name when the service has several, "" for the only one.
type running struct{ id, replica string }

// containersOf finds the containers that serve a service (see containerOf for one that runs a single one).
func (s *Server) containersOf(ctx context.Context, ref model.Ref) ([]running, error) {
	if s.d.Docker == nil {
		return nil, errors.New("docker is not wired")
	}
	st, err := s.d.Store.GetServiceState(ctx, ref)
	if err != nil && !errors.Is(err, store.ErrNotFound) {
		return nil, err
	}
	if len(st.Others) > 0 {
		var out []running
		for _, r := range st.Replicas() {
			det, err := s.d.Docker.Inspect(ctx, r.Container)
			if docker.IsNotFound(err) {
				continue
			}
			if err != nil {
				return nil, err
			}
			out = append(out, running{id: det.ID, replica: r.Container})
		}
		if len(out) == 0 {
			return nil, errNoContainer
		}
		return out, nil
	}
	id, err := s.containerOf(ctx, ref)
	if err != nil {
		return nil, err
	}
	return []running{{id: id}}, nil
}

// containers resolves what a stream reads, answering the failure itself.
func (s *Server) containers(w http.ResponseWriter, r *http.Request) ([]running, bool) {
	if s.d.Docker == nil {
		unavailable(w, "the container engine")
		return nil, false
	}
	c, cancel := reqCtx(r)
	defer cancel()
	in, ok := s.serviceOf(w, r, c)
	if !ok {
		return nil, false
	}
	list, err := s.containersOf(c, in.Ref)
	switch {
	case errors.Is(err, errNoContainer):
		writeError(w, apitypes.CodeConflict, err.Error())
		return nil, false
	case err != nil:
		s.fail(w, r, err)
		return nil, false
	}
	if name := r.URL.Query().Get("replica"); name != "" {
		i := slices.IndexFunc(list, func(x running) bool { return x.replica == name })
		if i < 0 {
			writeError(w, apitypes.CodeNotFound, "the service has no such replica")
			return nil, false
		}
		return list[i : i+1], true
	}
	return list, true
}

// line is a line of the log of one replica.
type line struct {
	docker.LogLine
	replica string
}

func (l line) view() apitypes.LogLine {
	return apitypes.LogLine{Time: l.Time.UTC(), Stream: apitypes.LogStream(l.Stream), Line: l.Line, Replica: l.replica}
}

// sinceArg is a time as the engine reads it.
func sinceArg(t time.Time) string {
	return fmt.Sprintf("%d.%09d", t.Unix(), t.Nanosecond())
}

// visitLine is a visit as a line of the log.
func visitLine(v traffic.Visit) line {
	text := fmt.Sprintf("%d %s %s%s %.0fms %s %q", v.Status, v.Method, v.Host, v.Path, v.DurationMs, v.IP, v.UserAgent)
	return line{LogLine: docker.LogLine{Time: v.Time, Stream: string(apitypes.LogVisit), Line: text}}
}

// followAll follows the logs of several containers, with the visits of the service when they are given: first the last tail
// lines of them all, in the order they were written, then what each writes, as it comes. It ends when every container has
// stopped, or send fails; visits alone have no end.
func (s *Server) followAll(ctx context.Context, list []running, visits *traffic.Visits, opt docker.LogOptions, tail int, keep func(docker.LogLine) bool, send func(line) error) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	began := s.now()
	past := make([][]line, len(list))
	last := make([]time.Time, len(list))
	first := opt
	first.Follow = false
	err := together(list, func(i int, c running) error {
		last[i] = began.Add(-time.Nanosecond)
		return s.d.Docker.Logs(ctx, c.id, first, func(l docker.LogLine) error {
			past[i] = append(past[i], line{l, c.replica})
			last[i] = l.Time
			return nil
		})
	})
	if err != nil {
		return err
	}
	if visits != nil {
		seen, err := visits.Tail(tail)
		if err != nil {
			return err
		}
		lines := make([]line, len(seen))
		for i, v := range seen {
			lines[i] = visitLine(v)
		}
		past = append(past, lines)
	}
	merged := slices.Concat(past...)
	merged = slices.DeleteFunc(merged, func(l line) bool { return !keep(l.LogLine) })
	slices.SortStableFunc(merged, func(a, b line) int { return a.Time.Compare(b.Time) })
	for _, l := range merged[max(0, len(merged)-tail):] {
		if err := send(l); err != nil {
			return err
		}
	}
	followed := make(chan error, 1)
	if visits == nil {
		followed <- nil
	} else {
		go func() {
			err := visits.Follow(ctx, func(v traffic.Visit) error {
				if l := visitLine(v); keep(l.LogLine) {
					return send(l)
				}
				return nil
			})
			if err != nil {
				cancel()
			}
			followed <- err
		}()
		if len(list) == 0 {
			return <-followed
		}
	}
	err = together(list, func(i int, c running) error {
		// The engine gives the lines from that moment on, the last one read included: it is dropped here.
		live := docker.LogOptions{Follow: true, Since: sinceArg(last[i])}
		return s.d.Docker.Logs(ctx, c.id, live, func(l docker.LogLine) error {
			if !l.Time.After(last[i]) || !keep(l) {
				return nil
			}
			if err := send(line{l, c.replica}); err != nil {
				cancel()
				return err
			}
			return nil
		})
	})
	cancel()
	if failed := <-followed; failed != nil {
		return failed
	}
	return err
}

// together runs do for every container at once and returns the first error, once all have ended.
func together(list []running, do func(i int, c running) error) error {
	var wg sync.WaitGroup
	errs := make([]error, len(list))
	for i, c := range list {
		wg.Add(1)
		go func() {
			defer wg.Done()
			errs[i] = do(i, c)
		}()
	}
	wg.Wait()
	for _, err := range errs {
		if err != nil && !errors.Is(err, docker.ErrStop) {
			return err
		}
	}
	return nil
}

// sumStats follows the usage of several containers and sends their sum each time every one that still runs has given a new
// sample.
func (s *Server) sumStats(ctx context.Context, list []running, send func(docker.Stats) error) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	ceiling := s.memoryOfHost()
	var mu sync.Mutex
	latest := make(map[int]docker.Stats, len(list))
	fresh := map[int]bool{}
	live := len(list)
	flush := func() error { // the caller holds mu
		if len(fresh) == 0 || len(fresh) < live {
			return nil
		}
		clear(fresh)
		return send(sumOf(latest, ceiling))
	}
	return together(list, func(i int, c running) error {
		err := s.d.Docker.Stats(ctx, c.id, func(st docker.Stats) error {
			mu.Lock()
			defer mu.Unlock()
			latest[i], fresh[i] = st, true
			err := flush()
			if err != nil {
				cancel()
			}
			return err
		})
		mu.Lock()
		defer mu.Unlock()
		live--
		delete(latest, i)
		delete(fresh, i)
		if ferr := flush(); err == nil {
			err = ferr
		}
		return err
	})
}

// memoryOfHost is what bounds the memory of all the replicas together; 0 when it cannot be read.
func (s *Server) memoryOfHost() uint64 {
	if h := s.host(); h.Memory != nil {
		return h.Memory.Total
	}
	return 0
}

// sumOf adds up the samples of several containers. The memory of a container without a limit is the host's, which a sum
// never goes beyond.
func sumOf(samples map[int]docker.Stats, ceiling uint64) docker.Stats {
	var out docker.Stats
	for _, st := range samples {
		if st.Time.After(out.Time) {
			out.Time = st.Time
		}
		out.CPUPercent += st.CPUPercent
		out.MemUsage += st.MemUsage
		out.MemLimit += st.MemLimit
		out.NetRx += st.NetRx
		out.NetTx += st.NetTx
		out.PIDs += st.PIDs
	}
	if ceiling > 0 {
		out.MemLimit = min(out.MemLimit, ceiling)
	}
	if out.MemLimit > 0 {
		out.MemPercent = float64(out.MemUsage) / float64(out.MemLimit) * 100
	}
	return out
}

// replicasOf is what the API says of the replicas: nil for a service that has, and wants, one container.
func replicasOf(wanted int, have []deploy.Replica) *apitypes.ReplicasView {
	if wanted <= 1 && len(have) <= 1 {
		return nil
	}
	out := &apitypes.ReplicasView{Wanted: wanted, Items: make([]apitypes.ReplicaView, 0, len(have))}
	for _, r := range have {
		out.Items = append(out.Items, apitypes.ReplicaView{Container: r.Container, State: apitypes.ReplicaState(r.State), ExitCode: r.ExitCode})
	}
	return out
}
