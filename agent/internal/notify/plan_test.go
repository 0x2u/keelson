package notify

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

// fakeConns is the connections of a server: both halves of each, by "<type>/<name>".
type fakeConns map[string][2]map[string]string

func (f fakeConns) Fields(name string) (map[string]string, map[string]string, bool) {
	c, ok := f[name]
	return c[0], c[1], ok
}

var connections = fakeConns{
	"telegram/ops":  {{"chat_id": "-1001"}, {"token": " 123:abc\n"}},
	"telegram/shop": {{"chat_id": "-1002", "api_url": "https://tg.example.com"}, {"token": "456:def"}},
	"webhook/pager": {{"url": "https://hooks.example.com/x"}, {"secret": "hook-secret\n"}},
	"slack/alerts":  {{"app_id": "A1"}, {"token": "xoxb-1"}},
	"heartbeat/hc":  {{"url": "https://hc.example.com/uuid", "every": "2m"}, nil},
}

const serverHead = "schema: 2\nkind: server\nserver: node-a\n"

// loadConfig parses a server file and project files into a configuration.
func loadConfig(t *testing.T, server string, projects ...string) *model.Config {
	t.Helper()
	srv, issues := model.ParseServer([]byte(serverHead+server), "server.yaml")
	if srv == nil {
		t.Fatalf("server: %v", issues)
	}
	cfg := &model.Config{Server: srv}
	for _, p := range projects {
		ps, issues := model.ParseProjects([]byte("schema: 2\n"+p), "p.yaml")
		if ps == nil {
			t.Fatalf("project: %v", issues)
		}
		cfg.Projects = append(cfg.Projects, ps...)
	}
	return cfg
}

func connectionBlock(conns fakeConns, names ...string) string {
	var b strings.Builder
	b.WriteString("connections:\n")
	for _, n := range names {
		typ, _, _ := model.SplitConnection(n)
		def := conns[n][0]
		fields := []string{"type: " + typ}
		for k, v := range def {
			fields = append(fields, fmt.Sprintf("%s: %q", k, v))
		}
		fmt.Fprintf(&b, "  %s: {%s}\n", n, strings.Join(fields, ", "))
	}
	return b.String()
}

func names(ss []Sender) string {
	var out []string
	for _, s := range ss {
		out = append(out, s.Name())
	}
	return strings.Join(out, ",")
}

const shopProject = "project: shop\nservices:\n  web: {kind: container, image: nginx}\n"

func TestTheChannelsAreTheConnectionsOfTheServerAndTheirSecretsAreTrimmed(t *testing.T) {
	cfg := loadConfig(t, connectionBlock(connections, "telegram/ops", "webhook/pager", "slack/alerts", "heartbeat/hc")+
		"notifications: {name: vps-1, channels: [telegram/ops, webhook/pager, slack/alerts, heartbeat/hc]}\n")
	p, err := buildPlan(cfg, connections)
	if err != nil {
		t.Fatal(err)
	}
	if got := names(p.senders); got != "telegram/ops,webhook/pager,slack/alerts" {
		t.Errorf("senders: %s", got)
	}
	if p.server != "vps-1" || !p.enabled {
		t.Errorf("%+v", p)
	}
	tg, wh, sl := p.senders[0].(*Telegram), p.senders[1].(*Webhook), p.senders[2].(*Slack)
	if tg.token != "123:abc" || tg.chatID != "-1001" || tg.api != DefaultTelegramAPI {
		t.Errorf("telegram: %+v", tg)
	}
	if wh.secret != "hook-secret" || wh.url != "https://hooks.example.com/x" {
		t.Errorf("webhook: %+v", wh)
	}
	if sl.channel != "alerts" || sl.token != "xoxb-1" {
		t.Errorf("a slack connection posts to the channel it is named after: %+v", sl)
	}
	if len(p.beats) != 1 || p.beats[0].url != "https://hc.example.com/uuid" || p.beats[0].every != 2*time.Minute {
		t.Errorf("a heartbeat is pinged, it does not receive events: %+v", p.beats)
	}
	if p.disk != model.DefaultDiskPercent || p.memory != model.DefaultMemoryPercent || p.certWarn != model.DefaultCertWarnDays || p.cooldown != model.DefaultCooldown {
		t.Errorf("thresholds default: %+v", p)
	}
}

func TestTheServerNameFallsBackOnTheServerThenTheHostname(t *testing.T) {
	cfg := loadConfig(t, connectionBlock(connections, "telegram/ops")+"notifications: {channels: [telegram/ops]}\n")
	if p, err := buildPlan(cfg, connections); err != nil || p.server != "node-a" {
		t.Errorf("%v %+v", err, p)
	}
	if p, err := buildPlan(&model.Config{Server: &model.Server{Notifications: &model.ServerNotifications{}}}, connections); err != nil || p.server != hostname() {
		t.Errorf("%v %+v", err, p)
	}
}

func TestWithoutANotificationsSectionNothingIsSelected(t *testing.T) {
	for name, cfg := range map[string]*model.Config{
		"no section": loadConfig(t, ""),
		"no server":  {},
		"nil":        nil,
	} {
		p, err := buildPlan(cfg, connections)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if _, ok := p.route(Event{Type: EventServiceDown}); ok || p.disk == 0 {
			t.Errorf("%s: disabled, thresholds still defaulted: %+v", name, p)
		}
	}
}

func TestAChannelThatCannotBeBuiltIsRefusedWithItsReasonAndNeverItsSecret(t *testing.T) {
	for name, tc := range map[string]struct {
		conns   fakeConns
		channel string
		decl    string
		want    string
	}{
		"not defined":        {connections, "telegram/nope", "telegram/nope: {type: telegram, chat_id: \"1\"}", "not defined"},
		"no chat":            {fakeConns{"telegram/x": {{}, {"token": "T"}}}, "telegram/x", "telegram/x: {type: telegram}", `"chat_id" is not set`},
		"bad url":            {fakeConns{"webhook/x": {{"url": "ftp://SECRETHOST/TOKEN"}, nil}}, "webhook/x", "webhook/x: {type: webhook, url: \"https://x.example.com\"}", "not an http(s) address"},
		"heartbeat too fast": {fakeConns{"heartbeat/x": {{"url": "https://x.example.com", "every": "5s"}, nil}}, "heartbeat/x", "heartbeat/x: {type: heartbeat, url: \"https://x.example.com\"}", "at least"},
		"smtp has no sender": {fakeConns{"smtp/x": {{"host": "smtp.example.com"}, {"password": "p"}}}, "smtp/x", "smtp/x: {type: smtp, host: smtp.example.com}", "no recipient"},
		"not a channel type": {fakeConns{"s3/x": {nil, nil}}, "s3/x", "s3/x: {type: s3, bucket: b, access_key_id: k}", "cannot be a notification channel"},
	} {
		t.Run(name, func(t *testing.T) {
			cfg := &model.Config{Server: &model.Server{Notifications: &model.ServerNotifications{Channels: []string{tc.channel}}}}
			_, err := buildPlan(cfg, tc.conns)
			if err == nil || !strings.Contains(err.Error(), tc.want) || !strings.Contains(err.Error(), tc.channel) {
				t.Fatalf("want an error naming %s and saying %q, got %v", tc.channel, tc.want, err)
			}
			for _, secret := range []string{"SECRETHOST", "TOKEN"} {
				if strings.Contains(err.Error(), secret) {
					t.Errorf("the error quotes a secret: %v", err)
				}
			}
		})
	}
}

// The file is written first and the secret pushed after: a connection with no secret yet skips its channel, and says so,
// instead of refusing the whole configuration.
func TestAChannelWhoseSecretIsNotPushedYetIsSkippedAndReported(t *testing.T) {
	cfg := &model.Config{Server: &model.Server{Notifications: &model.ServerNotifications{Channels: []string{"telegram/x"}}}}
	p, err := buildPlan(cfg, fakeConns{"telegram/x": {{"chat_id": "1"}, {}}})
	if err != nil {
		t.Fatal(err)
	}
	if len(p.senders) != 0 || len(p.unarmed) != 1 || p.unarmed[0] != "telegram/x" {
		t.Errorf("senders %v, unarmed %v", p.senders, p.unarmed)
	}
}

func TestEveryBrokenChannelIsReportedTogether(t *testing.T) {
	cfg := &model.Config{Server: &model.Server{Notifications: &model.ServerNotifications{Channels: []string{"telegram/ops", "telegram/nope", "smtp/x"}}}}
	_, err := buildPlan(cfg, connections)
	if err == nil || !strings.Contains(err.Error(), "telegram/nope") || !strings.Contains(err.Error(), "smtp/x") || strings.Contains(err.Error(), "telegram/ops") {
		t.Errorf("%v", err)
	}
}

const projectOverrides = `
project: shop
services:
  web: {kind: container, image: nginx}
notifications: {channels: [telegram/shop], events: [deployment.succeeded]}
---
schema: 2
project: blog
services:
  web: {kind: container, image: nginx}
notifications: {channels: [telegram/nope]}
---
schema: 2
project: mute
services:
  web: {kind: container, image: nginx}
notifications: {channels: []}
---
schema: 2
project: plain
services:
  web: {kind: container, image: nginx}
`

func TestAProjectOverridesTheChannelsAndTheEventsOfTheServerForItsOwnEvents(t *testing.T) {
	cfg := loadConfig(t, connectionBlock(connections, "telegram/ops", "telegram/shop")+"notifications: {channels: [telegram/ops]}\n", projectOverrides)
	// telegram/nope is not defined on the server: the validation warns, the project's alerts fall back to the server's.
	p, err := buildPlan(cfg, connections)
	if err != nil {
		t.Fatal(err)
	}
	of := func(project string) Event {
		return Event{Type: EventDeploymentFailed, Ref: model.Of(project, "web", "production")}
	}

	if s, ok := p.route(of("plain")); !ok || names(s) != "telegram/ops" {
		t.Errorf("a project without an override uses the server's: %v %v", names(s), ok)
	}
	if s, ok := p.route(Event{Type: EventDeploymentFailed}); !ok || names(s) != "telegram/ops" {
		t.Errorf("an event about the server uses the server's: %v %v", names(s), ok)
	}
	if _, ok := p.route(of("shop")); ok {
		t.Error("shop names its own events: deployment.failed is not one of them")
	}
	e := of("shop")
	e.Type = EventDeploymentSucceeded
	if s, ok := p.route(e); !ok || names(s) != "telegram/shop" {
		t.Errorf("shop's events go to shop's channel: %v %v", names(s), ok)
	}
	if s, ok := p.route(of("blog")); !ok || names(s) != "telegram/ops" {
		t.Errorf("a project whose channels do not exist here falls back to the server's: %v %v", names(s), ok)
	}
	if s, ok := p.route(of("mute")); !ok || len(s) != 0 {
		t.Errorf("`channels: []` selects the events and sends them nowhere: %v %v", names(s), ok)
	}
	if got := names(p.all()); got != "telegram/ops,telegram/shop" {
		t.Errorf("a test reaches every channel in force once: %s", got)
	}
}

func TestAProjectCannotUseAHeartbeatAsAChannel(t *testing.T) {
	cfg := loadConfig(t, connectionBlock(connections, "telegram/ops", "heartbeat/hc")+"notifications: {channels: [telegram/ops]}\n",
		shopProject+"notifications: {channels: [heartbeat/hc]}\n")
	if _, err := buildPlan(cfg, connections); err == nil || !strings.Contains(err.Error(), "heartbeat") || !strings.Contains(err.Error(), "shop") {
		t.Errorf("%v", err)
	}
}

func TestThresholdsAndCooldownComeFromTheServer(t *testing.T) {
	cfg := loadConfig(t, connectionBlock(connections, "telegram/ops")+"notifications:\n  channels: [telegram/ops]\n  thresholds: {disk_percent: 70, memory_percent: 80, cert_warn_days: 30}\n  cooldown: 1m\n")
	p, err := buildPlan(cfg, connections)
	if err != nil || p.disk != 70 || p.memory != 80 || p.certWarn != 30 || p.cooldown != time.Minute {
		t.Errorf("%v %+v", err, p)
	}
}

func TestThePlanKeyChangesWithAnythingTheNotificationsDependOn(t *testing.T) {
	cfg := loadConfig(t, connectionBlock(connections, "telegram/ops", "webhook/pager")+"notifications: {channels: [telegram/ops]}\n")
	key := func(c *model.Config, conns fakeConns) string {
		t.Helper()
		p, err := buildPlan(c, conns)
		if err != nil {
			t.Fatal(err)
		}
		return p.key
	}
	base := key(cfg, connections)
	if key(cfg, connections) != base {
		t.Error("the key is stable")
	}
	rotated := fakeConns{}
	for k, v := range connections {
		rotated[k] = v
	}
	rotated["telegram/ops"] = [2]map[string]string{{"chat_id": "-1001"}, {"token": "999:new"}}
	if key(cfg, rotated) == base {
		t.Error("a rotated secret is a new plan")
	}
	cfg.Server.Notifications.Events = []string{EventServiceDown}
	if key(cfg, connections) == base {
		t.Error("other events are a new plan")
	}
	other := loadConfig(t, connectionBlock(connections, "telegram/ops", "webhook/pager")+"notifications: {channels: [telegram/ops]}\n", shopProject)
	if key(other, connections) != base {
		t.Error("a project that says nothing about notifications changes nothing")
	}
}

// --- the service ---------------------------------------------------------------------------------------------------

func TestAReloadWithAnUnchangedConfigurationDoesNothingAndAChangedOneReplacesTheChannels(t *testing.T) {
	cfg := loadConfig(t, connectionBlock(connections, "webhook/pager")+"notifications: {channels: [webhook/pager], events: [service.down]}\n")
	h := newChannels(t, cfg, connections)
	if got := h.svc.Channels(); len(got) != 1 || got[0] != "webhook/pager" {
		t.Fatalf("channels: %v", got)
	}
	apply, err := h.svc.Prepare(cfg, connections)
	if err != nil {
		t.Fatal(err)
	}
	before := h.svc.n.plan.Load()
	apply()
	if h.svc.n.plan.Load() != before {
		t.Error("the same configuration keeps the plan in force")
	}

	cfg.Server.Notifications.Channels = nil
	if err := h.svc.Reload(cfg, connections); err != nil {
		t.Fatal(err)
	}
	if got := h.svc.Channels(); len(got) != 0 {
		t.Errorf("the channel left the configuration: %v", got)
	}
	if err := h.svc.Reload(cfg, fakeConns{}); err != nil {
		t.Errorf("a connection nobody uses may be missing: %v", err)
	}
	cfg.Server.Notifications.Channels = []string{"webhook/pager"}
	before = h.svc.n.plan.Load()
	if err := h.svc.Reload(cfg, fakeConns{}); err == nil {
		t.Error("a channel whose connection is gone is refused")
	}
	if h.svc.n.plan.Load() != before {
		t.Error("a refused reload changes nothing")
	}
}
