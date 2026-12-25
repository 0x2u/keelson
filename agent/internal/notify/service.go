package notify

import (
	"context"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

// Service is the agent's notifier as the rest of the agent sees it: one stable Emitter, whose channels follow the
// notifications of the configuration. The watchers live as long as the service and judge by the configuration in force
// when they look, so a reload changes channels, events and thresholds without a restart, without losing what is queued
// and without forgetting which service is already down. Without a notifications section, events are dropped.
type Service struct {
	ctx context.Context
	src Source
	log *slog.Logger
	n   *Notifier
	// stop ends everything the service started.
	stop context.CancelFunc

	hooks Hooks
	// retryAfter is the wait before the pending events are sent again, retryGap the pause between two of them; the
	// tests shorten both.
	retryAfter, retryGap time.Duration
	// engineRoot is where the engine keeps its data, as the engine last said: the disk check measures its filesystem.
	engineRoot atomic.Value // string

	mu          sync.Mutex // serialises apply
	cur         *plan
	appWatcher  *Watcher
	started     bool // the watchers run
	announced   bool // agent.started was handled for this process
	beats       []beat
	cancelBeats context.CancelFunc
	cancelRetry context.CancelFunc
}

// Hooks are what the service needs besides the source of service states. Every field is optional: without one, the
// matching part is off.
type Hooks struct {
	// Ledger keeps the history of events and the alert state of jobs; it survives a reconfiguration and a restart.
	Ledger *Ledger
	// Engine asks the container engine whether it answers; without it engine.down and engine.recovered are never sent.
	Engine EngineProbe
	// Host reads memory and disk usage, DataPaths are the agent's own directories to measure (the engine's data
	// directory is added once the engine has said where it is); without Host, disk.high and memory.low are never sent.
	Host      HostReader
	DataPaths []string
	// DiskForecast says when the disk will be full; without it disk.filling is never sent.
	DiskForecast func(ctx context.Context) (*store.DiskForecast, error)
	// Version is shown in the agent.started message.
	Version string
	// Proven is told when a test reached every channel (and there was one), so that the proof outlives the process. It is how
	// "the alert channel works" becomes a fact the agent can show; without it nothing is recorded.
	Proven func(ctx context.Context, at time.Time) error
	// CertNames lists the names whose certificate is watched (the domains the proxy of this server serves), and
	// CertProbe reads the certificate served for one of them; without either, certificate.expiring is never sent.
	CertNames func() []string
	CertProbe CertProbe
	// Traffic reads what each host of the proxy served (from its access log); without it traffic.errors and
	// traffic.recovered are never sent.
	Traffic TrafficReader
}

// SetHooks must be called before the first Reload.
func (s *Service) SetHooks(h Hooks) {
	s.hooks = h
	s.n.SetLedger(h.Ledger)
}

// Ledger is the history of the notifications of this agent; nil when none is kept.
func (s *Service) Ledger() *Ledger { return s.hooks.Ledger }

// Events lists the newest notifications first, with how each delivery ended.
func (s *Service) Events(limit int) []Record { return s.hooks.Ledger.Events(limit) }

// NewService returns a Service with nothing configured and its delivery worker running. src is what the service watcher
// observes. Call Reload with the first configuration.
func NewService(ctx context.Context, src Source, log *slog.Logger) *Service {
	if log == nil {
		log = slog.Default()
	}
	ctx, stop := context.WithCancel(ctx)
	s := &Service{ctx: ctx, stop: stop, src: src, log: log, n: New(log), retryAfter: RetryAfter, retryGap: retryGap}
	s.n.Start()
	return s
}

// Emit implements Emitter.
func (s *Service) Emit(e Event) { s.n.Emit(e) }

// Tell queues an event and names the channels it goes to; none when the configuration does not select it or has no channel for it.
func (s *Service) Tell(e Event) []string {
	senders, ok := s.n.plan.Load().route(e)
	if !ok || len(senders) == 0 {
		return []string{}
	}
	s.n.Emit(e)
	names := make([]string, len(senders))
	for i, c := range senders {
		names[i] = c.Name()
	}
	return names
}

// Prepare builds the notifications of the configuration now, where a connection that is not defined or is badly written
// can still be refused, and returns the function that puts them in force. A configuration that changes nothing the
// notifications use returns a function that does nothing.
func (s *Service) Prepare(cfg *model.Config, conns Connections) (apply func(), err error) {
	p, err := buildPlan(cfg, conns)
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	same := s.cur != nil && s.cur.key == p.key
	s.mu.Unlock()
	if same {
		return func() {}, nil
	}
	return func() { s.apply(p) }, nil
}

// Reload applies the configuration: Prepare, then the function it returns.
func (s *Service) Reload(cfg *model.Config, conns Connections) error {
	apply, err := s.Prepare(cfg, conns)
	if err != nil {
		return err
	}
	apply()
	return nil
}

// ChannelResult is how a test delivery went on one channel. The reason is a kind, never the error: an error may quote a URL
// that carries a token.
type ChannelResult struct {
	// Channel is the kind of channel, the type of its connection: "webhook", "telegram", "slack", "slack_webhook" or "smtp".
	Channel string `json:"channel"`
	// Connection is the connection the channel is made of ("telegram/ops").
	Connection string `json:"connection"`
	OK         bool   `json:"ok"`
	Reason     string `json:"reason,omitempty"`
}

// Test sends a test message to every channel of the notifier in force, once and at the same time, and reports how each one
// went; no channel configured is an empty answer. It is not an event: nothing is queued or recorded in the history. When
// every channel delivered, the proof is recorded.
func (s *Service) Test(ctx context.Context) ([]ChannelResult, error) {
	out := []ChannelResult{}
	all := true
	for _, r := range s.n.Test(ctx) {
		kind, _, _ := strings.Cut(r.Channel, "/")
		c := ChannelResult{Channel: kind, Connection: r.Channel, OK: r.Err == nil}
		if r.Err != nil {
			all = false
			c.Reason = Reason(r.Err)
			s.log.Warn("notification test not delivered", "channel", r.Channel, "reason", c.Reason, "err", r.Err)
		}
		out = append(out, c)
	}
	if all && len(out) > 0 && s.hooks.Proven != nil {
		if err := s.hooks.Proven(ctx, time.Now()); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// Unarmed names the channels skipped because their connection has no secret yet.
func (s *Service) Unarmed() []string { return s.n.Unarmed() }

// Channels names the channels in force.
func (s *Service) Channels() []string { return s.n.Channels() }

// Close stops the watchers and the heartbeats and flushes the queued events.
func (s *Service) Close(timeout time.Duration) {
	s.stop()
	s.n.Close(timeout)
}

// apply puts a plan in force: the notifier's, and what depends on it. The first call starts the watchers.
func (s *Service) apply(p *plan) {
	s.mu.Lock()
	defer s.mu.Unlock()
	channelsChanged := s.cur == nil || s.cur.key != p.key
	s.cur = p
	s.n.plan.Store(p)

	if !s.started {
		s.started = true
		s.startWatchers()
	}
	s.appWatcher.SetCooldown(p.cooldown)
	s.applyHeartbeats(p)
	if channelsChanged && len(p.all()) > 0 {
		if s.cancelRetry != nil {
			s.cancelRetry()
		}
		var ctx context.Context
		ctx, s.cancelRetry = context.WithCancel(s.ctx)
		go s.retryPending(ctx)
	}
	if p.enabled {
		s.announceStart()
	} else {
		s.log.Info("notifications disabled")
	}
	if len(p.unarmed) > 0 {
		s.log.Warn("notification channels skipped: their connection has no secret yet", "channels", p.unarmed)
	}
	s.log.Info("notifications in force", "channels", s.n.Channels(), "heartbeats", len(p.beats))
}

// startWatchers runs the checks that raise events. They run whatever the events chosen: an event that is not selected is
// refused when it is emitted, and a watcher keeps what it knows (which service is down, which certificate was warned)
// across a reload.
func (s *Service) startWatchers() {
	s.appWatcher = NewWatcher(s.src, s.n.Emit, WatchEvery, WatchThreshold, s.log)
	go s.appWatcher.Run(s.ctx)
	if s.hooks.Engine != nil {
		w := NewEngineWatcher(s.hooks.Engine, s.n.Emit, engineThreshold, func(root string) { s.engineRoot.Store(root) }, s.log)
		go w.Run(s.ctx)
	}
	if s.hooks.Host != nil {
		paths := func() []string {
			out := slices.Clone(s.hooks.DataPaths)
			if root, _ := s.engineRoot.Load().(string); root != "" {
				out = append(out, root)
			}
			return out
		}
		thresholds := func() (int, int) {
			p := s.n.plan.Load()
			return p.disk, p.memory
		}
		m := NewHostMonitor(s.hooks.Host, paths, s.n.Emit, thresholds, s.log)
		m.forecast = s.hooks.DiskForecast
		go m.Run(s.ctx)
	}
	if s.hooks.CertNames != nil && s.hooks.CertProbe != nil {
		warn := func() int { return s.n.plan.Load().certWarn }
		go NewCertWatcher(s.hooks.CertNames, s.hooks.CertProbe, warn, s.n.Emit, s.log).Run(s.ctx)
	}
	if s.hooks.Traffic != nil {
		thresholds := func() (int, int, time.Duration) {
			p := s.n.plan.Load()
			return p.trafficPercent, p.trafficMinimum, p.cooldown
		}
		go NewTrafficMonitor(s.hooks.Traffic, s.n.Emit, thresholds, s.log).Run(s.ctx)
	}
}

// applyHeartbeats pings the heartbeat connections of the plan, and only restarts the pings when they changed: a restart
// pings at once, and a reload that leaves them alone must not.
func (s *Service) applyHeartbeats(p *plan) {
	if slices.Equal(s.beats, p.beats) {
		return
	}
	if s.cancelBeats != nil {
		s.cancelBeats()
		s.cancelBeats = nil
	}
	s.beats = p.beats
	if len(p.beats) == 0 {
		return
	}
	var ctx context.Context
	ctx, s.cancelBeats = context.WithCancel(s.ctx)
	for _, b := range p.beats {
		go RunHeartbeat(ctx, b.url, b.every, s.log)
	}
}

// Retry of what never got through. An agent that was restarted, or whose webhook was down, or that had no channel at
// all when a job failed, has events in its history that nobody ever saw; when channels are in force again they are
// sent once more, oldest first.
const (
	// RetryAfter is the wait before the pending events are tried, so that a restart does not send a burst before the
	// agent has settled (Service.retryAfter).
	RetryAfter = 30 * time.Second
	// RetryMaxAge is how old an event may be and still be worth sending: past that it is history, not news.
	RetryMaxAge = 24 * time.Hour
	// RetryLimit is how many times one event is tried again before it is left in the history as failed.
	RetryLimit = 3
	// retryGap is the pause between two retried events, so that a backlog does not hit a rate limit.
	retryGap = 2 * time.Second
)

// retryPending sends again what never reached a channel. It skips what the configuration in force does not select:
// an event turned off since it was raised is not news either.
func (s *Service) retryPending(ctx context.Context) {
	if s.hooks.Ledger == nil {
		return
	}
	select {
	case <-ctx.Done():
		return
	case <-time.After(s.retryAfter):
	}
	pending := s.hooks.Ledger.Pending(time.Now(), RetryMaxAge, RetryLimit)
	sent := 0
	for _, r := range pending {
		if ctx.Err() != nil {
			return
		}
		if !s.n.Selects(r.Event) {
			continue
		}
		if s.n.Resend(ctx, r) {
			sent++
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(s.retryGap):
		}
	}
	if len(pending) > 0 {
		s.log.Info("notifications that had not got through were sent again", "tried", len(pending), "delivered", sent)
	}
}

// announceStart sends agent.started once per process, so a crash loop or a reboot shows. A restart loop sends one a
// minute at most: the others are kept in the history as suppressed.
func (s *Service) announceStart() {
	if s.announced {
		return
	}
	s.announced = true
	e := Event{Type: EventAgentStarted, Severity: SeverityInfo, Time: time.Now(), Title: "The agent started", Message: "keelson-agent " + s.hooks.Version + " is running. Services keep their containers: this says the agent itself (re)started."}
	if last, ok := s.hooks.Ledger.Last(EventAgentStarted); ok && e.Time.Sub(last.Time) < time.Minute {
		if s.n.Selects(e) {
			s.hooks.Ledger.Add(Record{Event: e, Status: StatusSuppressed})
		}
		return
	}
	s.n.Emit(e)
}
