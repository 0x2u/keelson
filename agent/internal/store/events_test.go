package store

import (
	"slices"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

func TestServerEventsAreReadFromACursor(t *testing.T) {
	s := open(t)
	if seq, err := s.LastEventSeq(ctx); err != nil || seq != 0 {
		t.Fatalf("an empty stream: %d %v", seq, err)
	}
	var seqs []int64
	for i, e := range []ServerEvent{
		{Type: "deployment.started", Ref: web, DeploymentID: "d1", Data: []byte(`{"version":"r:1"}`)},
		{Type: "service.down", Ref: api},
		{Type: "server.disk_low", Data: []byte(`{"free":12}`)},
		{Type: "deployment.finished", Ref: web, DeploymentID: "d1"},
	} {
		e.Time = t0.Add(time.Duration(i) * time.Second)
		seq, err := s.AddServerEvent(ctx, e)
		if err != nil {
			t.Fatal(err)
		}
		seqs = append(seqs, seq)
	}
	if !slices.IsSorted(seqs) || seqs[0] >= seqs[1] {
		t.Fatalf("seq grows: %v", seqs)
	}

	all, err := s.EventsAfter(ctx, 0, 0)
	if err != nil || len(all) != 4 || all[0].Type != "deployment.started" || all[3].Type != "deployment.finished" {
		t.Fatalf("%+v %v", all, err)
	}
	if all[0].Ref != web || all[0].DeploymentID != "d1" || string(all[0].Data) != `{"version":"r:1"}` || !all[0].Time.Equal(t0) {
		t.Errorf("an event reads back as written: %+v", all[0])
	}
	if all[2].Ref != (model.Ref{}) || all[1].Data != nil {
		t.Errorf("an event of the server has no reference, one without data none: %+v %+v", all[2], all[1])
	}

	rest, _ := s.EventsAfter(ctx, seqs[1], 10)
	if len(rest) != 2 || rest[0].Seq != seqs[2] {
		t.Errorf("resuming after seq %d gets exactly what was missed: %+v", seqs[1], rest)
	}
	if page, _ := s.EventsAfter(ctx, 0, 2); len(page) != 2 || page[1].Seq != seqs[1] {
		t.Errorf("limit: %+v", page)
	}
	if none, _ := s.EventsAfter(ctx, seqs[3], 10); len(none) != 0 {
		t.Errorf("a client up to date gets nothing: %+v", none)
	}
	if last, _ := s.LastEventSeq(ctx); last != seqs[3] {
		t.Errorf("last seq %d, want %d", last, seqs[3])
	}
	if _, err := s.AddServerEvent(ctx, ServerEvent{}); err == nil {
		t.Error("an event has a type")
	}
	if _, err := s.AddServerEvent(ctx, ServerEvent{Type: "x", Data: []byte("{")}); err == nil {
		t.Error("data is JSON")
	}
}

func TestASeqIsNeverReusedAfterPruning(t *testing.T) {
	s := open(t)
	var last int64
	for i := range 3 {
		last, _ = s.AddServerEvent(ctx, ServerEvent{Type: "x", Time: t0.Add(time.Duration(i) * time.Second)})
	}
	res, err := s.Prune(ctx, RetentionPolicy{ServerEvents: time.Minute}, t0.Add(time.Hour))
	if err != nil || res.ServerEvents != 3 {
		t.Fatalf("%+v %v", res, err)
	}
	if seq, _ := s.LastEventSeq(ctx); seq != last {
		t.Errorf("a client that saw seq %d must not meet a new event numbered below it: last %d", last, seq)
	}
	next, _ := s.AddServerEvent(ctx, ServerEvent{Type: "y", Time: t0.Add(2 * time.Hour)})
	if next <= last {
		t.Errorf("the next seq %d follows %d", next, last)
	}
}
