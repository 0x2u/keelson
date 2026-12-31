package notify

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

var quiet = slog.New(slog.NewTextHandler(io.Discard, nil))

var webRef = model.Of("shop", "web", model.EnvProduction)

func event(typ string) Event {
	return Event{Type: typ, Severity: SeverityWarning, Server: "vps-1", Ref: webRef, Title: "web: deployment failed", Message: "boom", Version: "ghcr.io/o/web:v1"}
}

// testPlan is what a server that sends the events (the defaults when nil) to the senders resolves to.
func testPlan(name string, events []string, senders ...Sender) *plan {
	if events == nil {
		events = model.DefaultEvents()
	}
	return &plan{enabled: true, server: name, events: eventSet(events), senders: senders, projects: map[string]override{},
		disk: model.DefaultDiskPercent, memory: model.DefaultMemoryPercent, certWarn: model.DefaultCertWarnDays, cooldown: model.DefaultCooldown, key: name + strings.Join(events, ",")}
}

// --- the event --------------------------------------------------------------

func TestEventTypesAreTheNamesOfTheModel(t *testing.T) {
	consts := []string{
		EventDeploymentSucceeded, EventDeploymentFailed, EventDeploymentRolledBack, EventDeploymentRollbackFailed, EventDeploymentPendingApproval,
		EventServiceDown, EventServiceDegraded, EventServiceRecovered, EventJobFailed, EventJobRecovered, EventJobMissed,
		EventCertificateExpiring, EventCertificateRenewed, EventProxyDrifted, EventEngineDown, EventEngineRecovered,
		EventDiskHigh, EventDiskRecovered, EventDiskFilling, EventMemoryLow, EventAgentStarted, EventDashboardUnreachable, EventDashboardRecovered,
		EventTrafficErrors, EventTrafficRecovered, EventImageOutdated, EventImageVulnerable, EventServerUnreachable, EventServerRecovered,
		EventServerRestarted, EventServerRestartFailed, EventSiteUnreachable, EventSiteRecovered,
	}
	known := model.KnownEvents()
	if len(consts) != len(known) {
		t.Fatalf("%d constants for %d known events", len(consts), len(known))
	}
	for _, c := range consts {
		if !strings.Contains(" "+strings.Join(known, " ")+" ", " "+c+" ") {
			t.Errorf("%q is not a known event", c)
		}
	}
}

func TestTheWebhookPayloadOfAnEventAboutTheServerHasNoRef(t *testing.T) {
	raw, _ := json.Marshal(payload(Event{Type: EventDiskHigh, Title: "x"}))
	if strings.Contains(string(raw), `"ref"`) {
		t.Errorf("a server event names no service: %s", raw)
	}
	raw, _ = json.Marshal(payload(event(EventDeploymentFailed)))
	var back Event
	if err := json.Unmarshal(raw, &back); err != nil || back.Ref != webRef || back.Version != "ghcr.io/o/web:v1" {
		t.Errorf("a service event carries its reference and reads back: %s (%v)", raw, err)
	}
}

// --- webhook ---------------------------------------------------------------

func TestWebhookPostsSignedJSON(t *testing.T) {
	var got struct {
		header http.Header
		body   []byte
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got.header = r.Header.Clone()
		got.body, _ = io.ReadAll(r.Body)
	}))
	defer srv.Close()

	if err := NewWebhook("webhook/pager", srv.URL+"/hook/secret-path", "s3cret").Send(context.Background(), event(EventDeploymentFailed)); err != nil {
		t.Fatal(err)
	}
	var e Event
	if err := json.Unmarshal(got.body, &e); err != nil || e.Type != "deployment.failed" || e.Ref != webRef || e.Version != "ghcr.io/o/web:v1" {
		t.Errorf("unexpected payload: %s (%v)", got.body, err)
	}
	if got.header.Get("X-Keelson-Event") != "deployment.failed" || got.header.Get("Content-Type") != "application/json" {
		t.Errorf("unexpected headers: %v", got.header)
	}
	if sig := got.header.Get("X-Keelson-Signature"); sig != Signature("s3cret", got.body) || !strings.HasPrefix(sig, "sha256=") {
		t.Errorf("signature %q does not match the body", sig)
	}
}

func TestWebhookWithoutSecretSendsNoSignature(t *testing.T) {
	var sig string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { sig = r.Header.Get("X-Keelson-Signature") }))
	defer srv.Close()
	if err := NewWebhook("webhook/a", srv.URL, "").Send(context.Background(), event("x")); err != nil || sig != "" {
		t.Errorf("err %v, signature %q", err, sig)
	}
}

func TestWebhookErrorsNeverRevealTheSecretURL(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(500) }))
	w := NewWebhook("webhook/pager", srv.URL+"/services/T000/B000/XXXXSECRETXXXX", "")
	if err := w.Send(context.Background(), event("x")); err == nil || !strings.Contains(err.Error(), "500") {
		t.Fatalf("want a status error, got %v", err)
	}
	srv.Close()
	err := w.Send(context.Background(), event("x")) // connection refused: Go puts the URL in this error
	if err == nil || strings.Contains(err.Error(), "XXXXSECRETXXXX") {
		t.Errorf("a transport error must not carry the URL: %v", err)
	}
	if w.Name() != "webhook/pager" {
		t.Errorf("the channel is named after its connection, which appears in logs: %q", w.Name())
	}
}

// --- telegram --------------------------------------------------------------

func TestTelegramSendsHTMLToTheChat(t *testing.T) {
	var path string
	var body map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path = r.URL.Path
		json.NewDecoder(r.Body).Decode(&body)
		io.WriteString(w, `{"ok":true}`)
	}))
	defer srv.Close()

	if err := NewTelegram("telegram/ops", srv.URL+"/", "123:TOKEN", "-1001").Send(context.Background(), event(EventDeploymentFailed)); err != nil {
		t.Fatal(err)
	}
	if path != "/bot123:TOKEN/sendMessage" {
		t.Errorf("unexpected path %q", path)
	}
	if body["chat_id"] != "-1001" || body["parse_mode"] != "HTML" || body["disable_web_page_preview"] != true {
		t.Errorf("unexpected body: %v", body)
	}
	text := body["text"].(string)
	if !strings.Contains(text, "<b>web: deployment failed</b>") || !strings.Contains(text, "<code>shop/web@production</code>") || !strings.Contains(text, "<code>ghcr.io/o/web:v1</code>") {
		t.Errorf("unexpected text: %q", text)
	}
}

func TestTelegramTextEscapesEverythingDynamic(t *testing.T) {
	e := Event{Severity: SeverityCritical, Server: "<s>", Title: "a <b>&</b>", Message: `error: <script>alert("x")</script>`, Version: "r:<tag>"}
	got := Text(e)
	for _, bad := range []string{"<script>", "<s>", "a <b>&</b>", "<tag>"} {
		if strings.Contains(got, bad) {
			t.Errorf("unescaped %q in %q", bad, got)
		}
	}
	if !strings.HasPrefix(got, "🔥") {
		t.Errorf("critical events get the fire icon: %q", got)
	}
	if strings.Contains(Text(Event{Server: "s", Title: "t"}), "<code>") {
		t.Error("an event about the server has no reference to show")
	}
}

func TestTelegramReportsApiErrorsAndHidesTheToken(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(403)
		io.WriteString(w, `{"ok":false,"description":"Forbidden: bot was blocked by the user"}`)
	}))
	tg := NewTelegram("telegram/ops", srv.URL, "123:SECRETTOKEN", "1")
	if err := tg.Send(context.Background(), event("x")); err == nil || !strings.Contains(err.Error(), "bot was blocked") {
		t.Errorf("want Telegram's description, got %v", err)
	}
	srv.Close()
	err := tg.Send(context.Background(), event("x"))
	if err == nil || strings.Contains(err.Error(), "SECRETTOKEN") {
		t.Errorf("the bot token is in the URL: it must never reach an error or a log: %v", err)
	}
}

// --- slack -----------------------------------------------------------------

func TestSlackPostsAMessageToTheChannelNamedAfterTheConnection(t *testing.T) {
	var path, auth string
	var body map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path, auth = r.URL.Path, r.Header.Get("Authorization")
		json.NewDecoder(r.Body).Decode(&body)
		io.WriteString(w, `{"ok":true}`)
	}))
	defer srv.Close()

	if err := NewSlack("slack/alerts", srv.URL+"/", "xoxb-TOKEN", "alerts").Send(context.Background(), event(EventDeploymentFailed)); err != nil {
		t.Fatal(err)
	}
	if path != "/chat.postMessage" || auth != "Bearer xoxb-TOKEN" {
		t.Errorf("path %q, authorization %q", path, auth)
	}
	text, _ := body["text"].(string)
	if body["channel"] != "alerts" || !strings.Contains(text, "*web: deployment failed*") || !strings.Contains(text, "`shop/web@production`") {
		t.Errorf("unexpected body: %v", body)
	}
}

func TestSlackTextEscapesWhatSlackTreatsAsMarkup(t *testing.T) {
	got := SlackText(Event{Severity: SeverityWarning, Server: "<!channel>", Title: "a & b", Message: "<@U123> <https://x|click>"})
	for _, bad := range []string{"<!channel>", "<@U123>", "<https://x|click>"} {
		if strings.Contains(got, bad) {
			t.Errorf("unescaped %q in %q", bad, got)
		}
	}
	if !strings.Contains(got, "a &amp; b") {
		t.Errorf("%q", got)
	}
}

func TestSlackReportsItsRefusalsAndHidesTheToken(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, `{"ok":false,"error":"channel_not_found"}`) // Slack answers 200 whatever happens
	}))
	s := NewSlack("slack/alerts", srv.URL, "xoxb-SECRETTOKEN", "alerts")
	err := s.Send(context.Background(), event("x"))
	if err == nil || !strings.Contains(err.Error(), "channel_not_found") || Reason(err) != "rejected" {
		t.Errorf("want Slack's error code as a rejection, got %v", err)
	}
	srv.Close()
	if err := s.Send(context.Background(), event("x")); err == nil || strings.Contains(err.Error(), "SECRETTOKEN") || Reason(err) != "refused" {
		t.Errorf("an unreachable Slack is refused and never quotes the token: %v", err)
	}
}

// --- notifier --------------------------------------------------------------

type fakeSender struct {
	name  string
	mu    sync.Mutex
	got   []Event
	fails int // how many calls fail before one succeeds
	calls int
}

func (f *fakeSender) Name() string { return f.name }
func (f *fakeSender) Send(_ context.Context, e Event) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls++
	if f.calls <= f.fails {
		return errors.New("channel down")
	}
	f.got = append(f.got, e)
	return nil
}
func (f *fakeSender) delivered() []Event {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]Event(nil), f.got...)
}

// newNotifier returns a notifier that sends the events (the defaults when nil) to the senders, without waiting between tries.
func newNotifier(name string, events []string, senders ...Sender) *Notifier {
	n := New(quiet)
	n.plan.Store(testPlan(name, events, senders...))
	n.backoff = func(int) time.Duration { return 0 }
	n.sleep = func(context.Context, time.Duration) error { return nil }
	return n
}

func TestEventsAreFilteredAndStampedWithServerAndTime(t *testing.T) {
	s := &fakeSender{name: "s"}
	n := newNotifier("vps-1", nil, s)
	n.Start()
	n.Emit(Event{Type: EventDeploymentSucceeded, Title: "ok"}) // not a default event
	n.Emit(Event{Type: EventDeploymentFailed, Title: "bad"})
	n.Close(time.Second)

	got := s.delivered()
	if len(got) != 1 || got[0].Title != "bad" || got[0].Server != "vps-1" || got[0].Time.IsZero() {
		t.Errorf("unexpected delivery: %+v", got)
	}
}

func TestExplicitEventListReplacesTheDefaults(t *testing.T) {
	s := &fakeSender{name: "s"}
	n := newNotifier("x", []string{EventDeploymentSucceeded}, s)
	n.Start()
	n.Emit(Event{Type: EventDeploymentSucceeded})
	n.Emit(Event{Type: EventServiceDown})
	n.Close(time.Second)
	if got := s.delivered(); len(got) != 1 || got[0].Type != EventDeploymentSucceeded {
		t.Errorf("got %+v", got)
	}
}

func TestNothingIsSentBeforeTheFirstReload(t *testing.T) {
	n := New(quiet)
	var told, ok bool
	n.Emit(Event{Type: EventServiceDown, Done: func(d bool) { told, ok = true, d }})
	if !told || ok || len(n.queue) != 0 {
		t.Errorf("told=%v delivered=%v queued=%d", told, ok, len(n.queue))
	}
}

func TestFailingChannelIsRetriedThenGivenUpWithoutBlockingOthers(t *testing.T) {
	flaky := &fakeSender{name: "flaky", fails: 2}
	dead := &fakeSender{name: "dead", fails: 100}
	good := &fakeSender{name: "good"}
	n := newNotifier("x", nil, flaky, dead, good)
	n.Start()
	n.Emit(Event{Type: EventServiceDown})
	n.Close(time.Second)

	if len(flaky.delivered()) != 1 || flaky.calls != 3 {
		t.Errorf("a channel that recovers on the third try must deliver: calls=%d", flaky.calls)
	}
	if dead.calls != attempts || len(dead.delivered()) != 0 {
		t.Errorf("a dead channel gets %d attempts then is dropped: calls=%d", attempts, dead.calls)
	}
	if len(good.delivered()) != 1 {
		t.Error("one dead channel must not stop the others")
	}
}

func TestEmitNeverBlocksAndDropsTheOldestWhenTheQueueIsFull(t *testing.T) {
	n := newNotifier("x", nil, &fakeSender{name: "s"})
	// The worker is not started: nothing drains the queue.
	done := make(chan struct{})
	go func() {
		for i := range queueSize + 10 {
			n.Emit(Event{Type: EventServiceDown, Title: string(rune('A' + i%26)), Message: strings.Repeat("x", i)})
		}
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("Emit blocked on a full queue")
	}
	if len(n.queue) != queueSize {
		t.Errorf("queue holds %d, want %d", len(n.queue), queueSize)
	}
	oldest := <-n.queue
	if len(oldest.Message) != 10 {
		t.Errorf("the 10 oldest events must have been dropped, first kept has index %d", len(oldest.Message))
	}
}

func TestCloseDeliversWhatIsStillQueued(t *testing.T) {
	s := &fakeSender{name: "s"}
	n := newNotifier("x", nil, s)
	for range 5 {
		n.Emit(Event{Type: EventServiceDown})
	}
	n.Start()
	n.Close(2 * time.Second)
	if got := len(s.delivered()); got != 5 {
		t.Errorf("delivered %d of 5 queued events at close", got)
	}
}

func TestAReloadDoesNotLoseNorReRouteWhatIsQueued(t *testing.T) {
	before, after := &fakeSender{name: "before"}, &fakeSender{name: "after"}
	n := newNotifier("x", nil, before)
	n.Emit(Event{Type: EventServiceDown, Title: "queued under the old channels"})
	n.plan.Store(testPlan("x", nil, after))
	n.Emit(Event{Type: EventServiceDown, Title: "queued under the new ones"})
	n.Start()
	n.Close(time.Second)
	if got := before.delivered(); len(got) != 1 || got[0].Title != "queued under the old channels" {
		t.Errorf("an event keeps the channels it was queued for: %+v", got)
	}
	if got := after.delivered(); len(got) != 1 || got[0].Title != "queued under the new ones" {
		t.Errorf("%+v", got)
	}
}

func TestTestBypassesTheFilterAndReportsEachChannel(t *testing.T) {
	ok := &fakeSender{name: "ok"}
	ko := &fakeSender{name: "ko", fails: 100}
	n := newNotifier("vps", []string{EventServiceDown}, ok, ko)
	res := n.Test(context.Background())
	if len(res) != 2 || res[0].Err != nil || res[1].Err == nil {
		t.Fatalf("unexpected results: %+v", res)
	}
	if got := ok.delivered(); len(got) != 1 || got[0].Type != EventTest || got[0].Server != "vps" {
		t.Errorf("the test event must reach the channel: %+v", got)
	}
	if ko.calls != 1 {
		t.Errorf("a test does not retry, calls=%d", ko.calls)
	}
}

// --- heartbeat -------------------------------------------------------------

func TestHeartbeatPingsAtOnceThenPeriodicallyAndStops(t *testing.T) {
	var pings atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { pings.Add(1) }))
	defer srv.Close()

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { RunHeartbeat(ctx, srv.URL, 20*time.Millisecond, quiet); close(done) }()

	deadline := time.Now().Add(2 * time.Second)
	for pings.Load() < 3 && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if pings.Load() < 3 {
		t.Fatalf("expected repeated pings, got %d", pings.Load())
	}
	cancel()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("the heartbeat must stop with its context")
	}
}

func TestHeartbeatSurvivesAnUnreachableServer(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(500) }))
	url := srv.URL
	srv.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 150*time.Millisecond)
	defer cancel()
	RunHeartbeat(ctx, url, 30*time.Millisecond, quiet) // must return when ctx ends, not panic or hang
}
