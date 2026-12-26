package notify

import (
	"context"
	"testing"
)

func TestTellNamesTheChannelsOnlyWhenTheEventIsSent(t *testing.T) {
	for name, c := range map[string]struct {
		events  map[string]bool
		senders []Sender
		want    int
	}{
		"selected":   {map[string]bool{EventServerUnreachable: true}, []Sender{nopSender{}}, 1},
		"left out":   {map[string]bool{EventDiskHigh: true}, []Sender{nopSender{}}, 0},
		"no channel": {map[string]bool{EventServerUnreachable: true}, nil, 0},
	} {
		s := NewService(context.Background(), nil, nil)
		s.n.plan.Store(&plan{enabled: true, events: c.events, senders: c.senders})
		if got := s.Tell(Event{Type: EventServerUnreachable, Server: "helios"}); got == nil || len(got) != c.want {
			t.Errorf("%s: %v", name, got)
		}
		s.Close(0)
	}
}

type nopSender struct{}

func (nopSender) Name() string                      { return "telegram/ops" }
func (nopSender) Send(context.Context, Event) error { return nil }
