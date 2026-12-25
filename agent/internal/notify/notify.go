// Package notify tells an operator that something needs attention: a failed
// deployment, a service that went down or came back, a missing heartbeat. It
// runs inside the agent, so it keeps working when the dashboard is off.
//
// Channels are connections of the server (telegram/ops, webhook/pager...) named in server.notifications.channels; a
// project may name its own in its notifications section, which then carry the events of that project.
//
// Delivery never blocks the agent: events go through a bounded queue to a
// background worker that retries with backoff. If a channel stays down, the
// event is logged and dropped rather than piled up.
package notify

import (
	"context"
	"log/slog"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

// Severity orders how much an event matters.
const (
	SeverityInfo     = "info"
	SeverityWarning  = "warning"
	SeverityCritical = "critical"
)

// EventTest is the type of the message a channel test sends. It bypasses the event filter: its whole purpose is to
// prove a channel works.
const EventTest = "test"

// Event is one thing worth telling the operator.
type Event struct {
	Type     string `json:"type"`
	Severity string `json:"severity"`
	Server   string `json:"server"`
	// Ref is the service the event is about; the zero Ref for what concerns the server (a disk, the engine, the agent).
	Ref     model.Ref `json:"ref"`
	Time    time.Time `json:"time"`
	Title   string    `json:"title"`
	Message string    `json:"message,omitempty"`

	DeploymentID string `json:"deployment_id,omitempty"`
	// Version is what the event is about when it is a version: an image reference, a build identifier.
	Version string `json:"version,omitempty"`
	// URL is the page of the dashboard about what happened, when the configuration says where the dashboard is.
	URL string `json:"url,omitempty"`

	// Done, when set, is called once when the event is out of the agent's hands: with true when at least one
	// channel got it, false when none did, it was not selected, or it was dropped. It runs on the delivery
	// goroutine (or on the caller's when the event is refused at once) and must not block. It is not sent.
	Done func(delivered bool) `json:"-"`
}

// subject is the service of the event as text, "" for an event about the server.
func (e Event) subject() string {
	if e.Ref == (model.Ref{}) {
		return ""
	}
	return e.Ref.String()
}

// Sender delivers an event to one channel.
type Sender interface {
	// Name is the connection the channel is made of ("telegram/ops"): it is what logs and the history call the
	// channel, and it never carries a secret.
	Name() string
	Send(ctx context.Context, e Event) error
}

// Emitter is what the rest of the agent uses to report events.
type Emitter interface {
	Emit(e Event)
}

const (
	queueSize      = 64
	sendTimeout    = 10 * time.Second
	attempts       = 3
	drainTimeout   = 10 * time.Second
	defaultBackoff = time.Second
)

// queued is an event with the channels it was selected for when it was emitted: a reload of the configuration does not
// change where an event that is already waiting goes.
type queued struct {
	Event
	senders []Sender
}

// Notifier filters events and delivers them to its channels in the background. It lives as long as the agent: Reload
// replaces what it is made of, and what is queued is neither lost nor re-routed.
type Notifier struct {
	log *slog.Logger
	// plan is what is in force; nil until the first Reload, when nothing is selected.
	plan atomic.Pointer[plan]
	// ledger keeps the history of what was sent; nil (in tests, and for a standalone test of the channels) records nothing.
	ledger atomic.Pointer[Ledger]

	queue     chan queued
	stop      chan struct{}
	done      chan struct{}
	once      sync.Once
	startOnce sync.Once

	// backoff is the wait before retry n; sleep is replaceable in tests.
	backoff func(retry int) time.Duration
	sleep   func(ctx context.Context, d time.Duration) error
}

// New returns a Notifier with nothing configured: every event is refused until Reload has been given a configuration.
func New(log *slog.Logger) *Notifier {
	if log == nil {
		log = slog.Default()
	}
	return &Notifier{
		log:     log,
		queue:   make(chan queued, queueSize),
		stop:    make(chan struct{}),
		done:    make(chan struct{}),
		backoff: func(retry int) time.Duration { return defaultBackoff << (2 * retry) }, // 1s, 4s
		sleep:   sleepCtx,
	}
}

// Reload replaces the channels, the events and the thresholds with those of the configuration. The channels are built
// now, so that a connection that is not defined or is badly written is refused here and not at the first incident (one that
// only lacks its secret is skipped and listed by Unarmed: the secret is pushed after the file); on
// an error nothing changes. Events already queued still go out, through the channels they were queued for.
func (n *Notifier) Reload(cfg *model.Config, conns Connections) error {
	p, err := buildPlan(cfg, conns)
	if err != nil {
		return err
	}
	n.plan.Store(p)
	return nil
}

// Unarmed names the channels the configuration in force lists whose connection has no secret yet: they send nothing until
// the secret is pushed, which reloads the notifications.
func (n *Notifier) Unarmed() []string {
	p := n.plan.Load()
	if p == nil {
		return nil
	}
	return slices.Clone(p.unarmed)
}

// SetLedger gives the notifier the history it records into.
func (n *Notifier) SetLedger(l *Ledger) { n.ledger.Store(l) }

// Channels returns the names of the channels in force: the server's, then those of the projects that name their own.
func (n *Notifier) Channels() []string {
	var out []string
	for _, s := range n.plan.Load().all() {
		out = append(out, s.Name())
	}
	return out
}

// Selects reports whether the configuration in force sends this event.
func (n *Notifier) Selects(e Event) bool {
	_, ok := n.plan.Load().route(e)
	return ok
}

// Emit queues an event for delivery. It never blocks: with a full queue the
// oldest event is dropped, since the newest tells the most about now.
func (n *Notifier) Emit(e Event) {
	p := n.plan.Load()
	senders, ok := p.route(e)
	if !ok {
		// Not selected: nothing is sent and nothing is recorded, but the sender is told it did not get through.
		if e.Done != nil {
			e.Done(false)
		}
		return
	}
	if e.Server == "" {
		e.Server = p.server
	}
	if e.URL == "" {
		e.URL = p.link(e)
	}
	if e.Time.IsZero() {
		e.Time = time.Now().UTC()
	}
	q := queued{Event: e, senders: senders}
	for {
		select {
		case n.queue <- q:
			return
		default:
		}
		select {
		case dropped := <-n.queue:
			n.log.Warn("notification queue full: dropping the oldest event", "type", dropped.Type, "ref", dropped.subject())
			n.record(dropped.Event, StatusDropped, nil)
		default:
		}
	}
}

// Start launches the delivery worker. Calling it again does nothing.
func (n *Notifier) Start() {
	n.startOnce.Do(func() { go n.run() })
}

// Close stops accepting work, delivers what is queued (within the timeout) and
// returns. Call it after anything that can still emit has finished.
func (n *Notifier) Close(timeout time.Duration) {
	n.once.Do(func() { close(n.stop) })
	select {
	case <-n.done:
	case <-time.After(timeout):
		n.log.Warn("notifications still being delivered at exit")
	}
}

func (n *Notifier) run() {
	defer close(n.done)
	for {
		select {
		case q := <-n.queue:
			n.deliver(context.Background(), q)
		case <-n.stop:
			ctx, cancel := context.WithTimeout(context.Background(), drainTimeout)
			defer cancel()
			for {
				select {
				case q := <-n.queue:
					n.deliver(ctx, q)
				default:
					return
				}
			}
		}
	}
}

// deliver sends one event to every channel it was selected for and records how it went. A failing channel does not
// hold back the others. The event counts as delivered when at least one channel got it: another channel being down
// must not make the sender of the alert believe nobody was told.
func (n *Notifier) deliver(ctx context.Context, q queued) {
	status, failed := n.send(ctx, q.Event, q.senders)
	n.record(q.Event, status, failed)
}

// send delivers one event to the senders and reports how it went for the history.
func (n *Notifier) send(ctx context.Context, e Event, senders []Sender) (status string, failed []string) {
	var wg sync.WaitGroup
	var mu sync.Mutex
	for _, s := range senders {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if err := n.sendWithRetry(ctx, s, e); err != nil {
				n.log.Error("notification not delivered", "channel", s.Name(), "type", e.Type, "ref", e.subject(), "err", err)
				mu.Lock()
				failed = append(failed, s.Name())
				mu.Unlock()
			}
		}()
	}
	wg.Wait()
	slices.Sort(failed)
	status = StatusDelivered
	switch {
	case len(senders) == 0:
		status = StatusNoChannel
	case len(failed) == len(senders):
		status = StatusFailed
	case len(failed) > 0:
		status = StatusPartial
	}
	return status, failed
}

// Resend tries an event of the history that never reached anyone, through the channels in force now. The record is
// updated where it is, so the history keeps one line per event with how the last attempt went and how many were made,
// instead of a copy per attempt. It reports whether the event got through this time; an event the configuration no
// longer selects is left alone.
func (n *Notifier) Resend(ctx context.Context, r Record) bool {
	e := r.Event
	e.Done = nil
	senders, ok := n.plan.Load().route(e)
	if !ok {
		return false
	}
	status, failed := n.send(ctx, e, senders)
	n.ledger.Load().Update(r.Seq, status, failed)
	return Record{Status: status}.Delivered()
}

// record puts the outcome of an event in the history and tells whoever asked to know.
func (n *Notifier) record(e Event, status string, failed []string) {
	r := Record{Event: e, Status: status, FailedChannels: failed}
	if e.Type != EventTest {
		n.ledger.Load().Add(r)
	}
	if e.Done != nil {
		e.Done(r.Delivered())
	}
}

func (n *Notifier) sendWithRetry(ctx context.Context, s Sender, e Event) error {
	var err error
	for try := range attempts {
		sendCtx, cancel := context.WithTimeout(ctx, sendTimeout)
		err = s.Send(sendCtx, e)
		cancel()
		if err == nil {
			return nil
		}
		// A refusal that asking again will not change is not asked again.
		if try == attempts-1 || permanent(err) {
			break
		}
		n.log.Warn("notification failed, will retry", "channel", s.Name(), "attempt", try+1, "err", err)
		if serr := n.sleep(ctx, n.backoff(try)); serr != nil {
			break
		}
	}
	return err
}

// Result is the outcome of a test delivery on one channel.
type Result struct {
	// Channel is the connection the channel is made of ("telegram/ops").
	Channel string
	Err     error
}

// Test sends a test event to every channel at once and reports each outcome,
// without retries: it answers "does this channel work right now".
func (n *Notifier) Test(ctx context.Context) []Result {
	p := n.plan.Load()
	e := testEvent(p.serverName())
	e.URL = p.link(e)
	senders := p.all()
	results := make([]Result, len(senders))
	var wg sync.WaitGroup
	for i, s := range senders {
		wg.Add(1)
		go func() {
			defer wg.Done()
			sendCtx, cancel := context.WithTimeout(ctx, sendTimeout)
			defer cancel()
			results[i] = Result{Channel: s.Name(), Err: s.Send(sendCtx, e)}
		}()
	}
	wg.Wait()
	return results
}

// testEvent is the message a test of a channel sends.
func testEvent(server string) Event {
	return Event{
		Type: EventTest, Severity: SeverityInfo, Server: server, Time: time.Now().UTC(),
		Title: "Test notification from keelson-agent", Message: "If you can read this, this channel works.",
	}
}

func sleepCtx(ctx context.Context, d time.Duration) error {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return nil
	}
}
