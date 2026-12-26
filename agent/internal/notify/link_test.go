package notify

import (
	"strings"
	"testing"

	"github.com/0x2u/keelson/agent/internal/model"
)

func TestAMessageLinksToThePageOfWhatItIsAbout(t *testing.T) {
	cfg := loadConfig(t, connectionBlock(connections, "telegram/ops")+"notifications: {channels: [telegram/ops], dashboard_url: \"https://keelson.example.com/ops/\"}\n")
	p, err := buildPlan(cfg, connections)
	if err != nil {
		t.Fatal(err)
	}
	const base = "https://keelson.example.com/ops"
	web := model.Ref{Project: "shop", Service: "web", Env: "production"}
	for _, c := range []struct {
		event Event
		want  string
	}{
		{Event{Ref: web, DeploymentID: "d-1"}, base + "/deployments/d-1"},
		{Event{Ref: web}, base + "/projects/shop/services/web?env=production"},
		{Event{Ref: model.Ref{Project: "shop"}}, base + "/projects/shop"},
		{Event{}, base + "/"},
	} {
		if got := p.link(c.event); got != c.want {
			t.Errorf("%+v links to %q, want %q", c.event, got, c.want)
		}
	}
	plain, err := buildPlan(loadConfig(t, connectionBlock(connections, "telegram/ops")+"notifications: {channels: [telegram/ops]}\n"), connections)
	if err != nil || plain.link(Event{Ref: web}) != "" {
		t.Errorf("without an address nothing is linked: %v", err)
	}
	if plain.key == p.key {
		t.Error("another address is a new plan")
	}
}

func TestTheLinkOfAMessageIsWrittenTheWayEachChannelReadsIt(t *testing.T) {
	e := Event{Type: EventServiceDown, Title: "web is down", URL: "https://k.example.com/projects/a/services/b?env=x&y=|"}
	if got := Text(e); !strings.HasSuffix(got, "\n<a href=\"https://k.example.com/projects/a/services/b?env=x&amp;y=|\">Open in Keelson</a>") {
		t.Errorf("telegram: %q", got)
	}
	if got := SlackText(e); !strings.HasSuffix(got, "\n<https://k.example.com/projects/a/services/b?env=x&amp;y=%7C|Open in Keelson>") {
		t.Errorf("slack: %q", got)
	}
	if got := PlainText(e); !strings.HasSuffix(got, "\n"+e.URL) {
		t.Errorf("plain: %q", got)
	}
	e.URL = ""
	for _, got := range []string{Text(e), SlackText(e), PlainText(e)} {
		if strings.Contains(got, "Keelson") || strings.HasSuffix(got, "\n") {
			t.Errorf("no address, no link: %q", got)
		}
	}
}
