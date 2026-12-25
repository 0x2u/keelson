package notify

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/mail"
	"net/url"
	"os"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

// Connections resolves the connections a channel is made of. A connection is named "<type>/<name>"; the non-secret half
// comes from server.yaml and the secret half from the secret store. ok is false when the server has no such connection.
type Connections interface {
	Fields(name string) (nonSecret map[string]string, secrets map[string]string, ok bool)
}

// Heartbeat intervals: a heartbeat connection that names none is pinged every DefaultHeartbeatEvery, and none is pinged
// more often than MinHeartbeatEvery.
const (
	DefaultHeartbeatEvery = 5 * time.Minute
	MinHeartbeatEvery     = 30 * time.Second
	// DefaultTelegramAPI is the Bot API a telegram connection without api_url talks to.
	DefaultTelegramAPI = "https://api.telegram.org"
	// defaultSlackAPI is the Web API a slack connection talks to.
	defaultSlackAPI = "https://slack.com/api"
)

// errUndefined marks a channel whose connection the server does not have.
var errUndefined = errors.New("the connection is not defined on this server")

// beat is a heartbeat connection: the agent pings its URL every interval.
type beat struct {
	name  string
	url   string
	every time.Duration
}

// override is what a project says about its own notifications. What it leaves out is the server's.
type override struct {
	events    map[string]bool
	ownEvents bool
	senders   []Sender
	// ownChannels is true when the project names its channels, even none: `channels: []` mutes the project.
	ownChannels bool
}

// plan is a notification configuration resolved into what delivery needs: who gets which events, and the
// thresholds the watchers judge by. It is built whole and swapped in whole.
type plan struct {
	// enabled is false without a notifications section in server.yaml: nothing is selected.
	enabled bool
	server  string
	// dashboard is where the dashboard answers, with no slash at the end; empty when the configuration does not say.
	dashboard string
	events    map[string]bool
	senders   []Sender
	projects  map[string]override
	beats     []beat
	// unarmed names the channels whose connection has no secret yet: they are skipped, and reported, until it is pushed.
	unarmed []string

	disk, memory, certWarn         int
	trafficPercent, trafficMinimum int
	cooldown                       time.Duration

	// key identifies everything above, secrets included, without keeping them: two plans with the same key behave alike.
	key string
}

// link is the page of the dashboard about an event: its deployment, else its service or project, else the first page. Empty
// when the configuration does not say where the dashboard is.
func (p *plan) link(e Event) string {
	switch {
	case p == nil || p.dashboard == "":
		return ""
	case e.DeploymentID != "":
		return p.dashboard + "/deployments/" + url.PathEscape(e.DeploymentID)
	case e.Ref.Project == "":
		return p.dashboard + "/"
	case e.Ref.Service == "":
		return p.dashboard + "/projects/" + url.PathEscape(e.Ref.Project)
	}
	page := p.dashboard + "/projects/" + url.PathEscape(e.Ref.Project) + "/services/" + url.PathEscape(e.Ref.Service)
	if e.Ref.Env != "" {
		page += "?env=" + url.QueryEscape(e.Ref.Env)
	}
	return page
}

// route returns the channels an event goes to, and false when the configuration does not select it. An event of a
// project that names its own events or channels follows them, the others the server's. The test event is always
// selected.
func (p *plan) route(e Event) (senders []Sender, selected bool) {
	if p == nil || !p.enabled {
		return nil, false
	}
	events, senders := p.events, p.senders
	if o, ok := p.projects[e.Ref.Project]; ok && e.Ref.Project != "" {
		if o.ownEvents {
			events = o.events
		}
		if o.ownChannels {
			senders = o.senders
		}
	}
	return senders, e.Type == EventTest || events[e.Type]
}

// all lists every channel of the plan once: the server's, then those of the projects, by project name.
func (p *plan) all() []Sender {
	if p == nil {
		return nil
	}
	out := slices.Clone(p.senders)
	names := make([]string, 0, len(p.projects))
	for name := range p.projects {
		names = append(names, name)
	}
	slices.Sort(names)
	for _, name := range names {
		for _, s := range p.projects[name].senders {
			if !slices.ContainsFunc(out, func(o Sender) bool { return o.Name() == s.Name() }) {
				out = append(out, s)
			}
		}
	}
	return out
}

func (p *plan) serverName() string {
	if p == nil {
		return hostname()
	}
	return p.server
}

func hostname() string {
	h, _ := os.Hostname()
	return h
}

// serverName is how messages call this server: the name given to the notifications, else the server's, else its hostname.
func serverName(srv *model.Server, n *model.ServerNotifications) string {
	switch {
	case n != nil && n.Name != "":
		return n.Name
	case srv != nil && srv.Name != "":
		return srv.Name
	}
	return hostname()
}

// connection is one connection read from the server: its type and both halves of its fields.
type connection struct {
	typ           string
	name          string
	ct            model.ConnectionType
	plain, secret map[string]string
}

// get returns a field, from the half of the connection the type declares it in.
func (c connection) get(field string) string {
	f, _ := c.ct.Field(field)
	m := c.plain
	if f.Secret {
		m = c.secret
	}
	return strings.TrimSpace(m[field])
}

// secretMissingError says a field that lives in the secret store is not set (yet). It is not a fault of the configuration: the
// file is written first and the secret pushed after, so a plan skips the channel instead of refusing the whole change.
type secretMissingError struct{ field string }

func (e *secretMissingError) Error() string { return fmt.Sprintf("the field %q is not set", e.field) }

// need returns a field that must be set.
func (c connection) need(field string) (string, error) {
	v := c.get(field)
	if v == "" {
		if f, _ := c.ct.Field(field); f.Secret {
			return "", &secretMissingError{field}
		}
		return "", fmt.Errorf("the field %q is not set", field)
	}
	return v, nil
}

// httpURL checks that raw is an http(s) address. The error does not quote it: a webhook address often carries a token.
func httpURL(field, raw string) error {
	if u, err := url.Parse(raw); err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return fmt.Errorf("the field %q is not an http(s) address", field)
	}
	return nil
}

// channel is what a connection becomes: a sender, or a heartbeat that is pinged and receives no event.
type channel struct {
	sender Sender
	beat   *beat
}

// resolver turns connection names into channels, once each, and remembers what it read for the plan's key.
type resolver struct {
	conns Connections
	built map[string]channel
	read  map[string]connSpec
}

type connSpec struct {
	Type   string
	Plain  map[string]string
	Secret map[string]string
}

// channel builds the channel of a connection. A type that cannot send an event is refused with the reason.
func (r *resolver) channel(name string) (channel, error) {
	if c, ok := r.built[name]; ok {
		return c, nil
	}
	typ, short, err := model.SplitConnection(name)
	if err != nil {
		return channel{}, err
	}
	ct, known := model.ConnectionTypeByName(typ)
	switch {
	case !known:
		return channel{}, fmt.Errorf("%s: unknown connection type %q", name, typ)
	case !slices.Contains(ct.Slots, "notifications"):
		return channel{}, fmt.Errorf("%s: a %s connection cannot be a notification channel", name, typ)
	}
	plain, secret, ok := r.conns.Fields(name)
	if !ok {
		return channel{}, fmt.Errorf("%s: %w", name, errUndefined)
	}
	r.read[name] = connSpec{Type: typ, Plain: plain, Secret: secret}
	c := connection{typ: typ, name: short, ct: ct, plain: plain, secret: secret}
	ch, err := c.build(name)
	if err != nil {
		return channel{}, fmt.Errorf("%s: %w", name, err)
	}
	r.built[name] = ch
	return ch, nil
}

// build makes the channel of a connection of a type that has a sender.
func (c connection) build(name string) (channel, error) {
	switch c.typ {
	case "telegram":
		token, err := c.need("token")
		if err != nil {
			return channel{}, err
		}
		chat, err := c.need("chat_id")
		if err != nil {
			return channel{}, err
		}
		api := c.get("api_url")
		if api == "" {
			api = DefaultTelegramAPI
		}
		if err := httpURL("api_url", api); err != nil {
			return channel{}, err
		}
		t := NewTelegram(name, api, token, chat)
		if s := c.get("thread_id"); s != "" {
			if t.thread, err = strconv.Atoi(s); err != nil || t.thread <= 0 {
				return channel{}, errors.New("the field \"thread_id\" is not a topic number")
			}
		}
		return channel{sender: t}, nil
	case "slack":
		token, err := c.need("token")
		if err != nil {
			return channel{}, err
		}
		return channel{sender: NewSlack(name, defaultSlackAPI, token, c.name)}, nil
	case "slack_webhook":
		raw, err := c.need("url")
		if err != nil {
			return channel{}, err
		}
		if err := httpURL("url", raw); err != nil {
			return channel{}, err
		}
		return channel{sender: NewSlackWebhook(name, raw)}, nil
	case "smtp":
		m, err := c.email(name)
		if err != nil {
			return channel{}, err
		}
		return channel{sender: m}, nil
	case "webhook":
		raw, err := c.need("url")
		if err != nil {
			return channel{}, err
		}
		if err := httpURL("url", raw); err != nil {
			return channel{}, err
		}
		return channel{sender: NewWebhook(name, raw, c.get("secret"))}, nil
	case "heartbeat":
		raw, err := c.need("url")
		if err != nil {
			return channel{}, err
		}
		if err := httpURL("url", raw); err != nil {
			return channel{}, err
		}
		every := DefaultHeartbeatEvery
		if s := c.get("every"); s != "" {
			if every, err = model.ParseDuration(s); err != nil {
				return channel{}, errors.New("the field \"every\" is not a duration")
			}
			if every < MinHeartbeatEvery {
				return channel{}, fmt.Errorf("the field \"every\" must be at least %s", MinHeartbeatEvery)
			}
		}
		return channel{beat: &beat{name: name, url: raw, every: every}}, nil
	}
	return channel{}, fmt.Errorf("a %s connection cannot be a notification channel", c.typ)
}

// ErrNoRecipient marks an smtp connection that names nobody to write to: fine for a service, not for a notification.
var ErrNoRecipient = errors.New("an smtp connection names no recipient: set `to` to use it as a notification channel")

// email makes the mail sender of an smtp connection. `to` is what makes it a channel, so it is asked for first.
func (c connection) email(name string) (*Email, error) {
	to := c.get("to")
	if to == "" {
		return nil, ErrNoRecipient
	}
	host, err := c.need("host")
	if err != nil {
		return nil, err
	}
	if strings.ContainsAny(host, " /\r\n") || strings.Contains(host, ":") && net.ParseIP(host) == nil {
		return nil, errors.New("the field \"host\" is a host name, without a scheme or a port")
	}
	m := &Email{name: name, host: host, port: defaultSMTPPort, username: c.get("username")}
	if s := c.get("port"); s != "" {
		if m.port, err = strconv.Atoi(s); err != nil || m.port < 1 || m.port > 65535 {
			return nil, errors.New("the field \"port\" is not a port number")
		}
	}
	// A line break would end the header the address is written in, and start one of the writer's choosing.
	if strings.ContainsAny(to, "\r\n") {
		return nil, errors.New("the field \"to\" must be one line")
	}
	if m.to, err = mail.ParseAddressList(to); err != nil {
		return nil, errors.New("the field \"to\" is not a list of mail addresses separated by commas")
	}
	from := c.get("from")
	if from == "" && strings.Contains(m.username, "@") {
		from = m.username
	}
	if from == "" {
		return nil, errors.New("the field \"from\" is not set")
	}
	if strings.ContainsAny(from, "\r\n") {
		return nil, errors.New("the field \"from\" must be one line")
	}
	sender, err := mail.ParseAddress(from)
	if err != nil {
		return nil, errors.New("the field \"from\" is not a mail address")
	}
	m.from = *sender
	// A relay that lets anyone on the machine send needs no name, and then no password either.
	if m.username != "" {
		if m.password, err = c.need("password"); err != nil {
			return nil, err
		}
	}
	return m, nil
}

// SendTest sends the test message through one connection, whether or not the configuration lists it as a channel: it
// answers "would an alert sent this way arrive". A connection that is not on the server, or lacks its secret, is a
// refusal; an smtp connection without `to` is ErrNoRecipient.
func SendTest(ctx context.Context, cfg *model.Config, conns Connections, connection string) error {
	r := &resolver{conns: conns, built: map[string]channel{}, read: map[string]connSpec{}}
	ch, err := r.channel(connection)
	var noSecret *secretMissingError
	switch {
	case errors.As(err, &noSecret), errors.Is(err, errUndefined):
		return rejection{msg: err.Error(), permanent: true}
	case err != nil:
		return err
	case ch.sender == nil:
		return fmt.Errorf("%s: a heartbeat receives no message", connection)
	}
	var srv *model.Server
	var n *model.ServerNotifications
	if cfg != nil && cfg.Server != nil {
		srv, n = cfg.Server, cfg.Server.Notifications
	}
	ctx, cancel := context.WithTimeout(ctx, sendTimeout)
	defer cancel()
	return ch.sender.Send(ctx, testEvent(serverName(srv, n)))
}

// buildPlan resolves the notifications of the configuration. Every channel that cannot be built is reported, together.
func buildPlan(cfg *model.Config, conns Connections) (*plan, error) {
	var srv *model.Server
	if cfg != nil {
		srv = cfg.Server
	}
	var n *model.ServerNotifications
	if srv != nil {
		n = srv.Notifications
	}
	p := &plan{enabled: n != nil, projects: map[string]override{}}
	p.server = serverName(srv, n)
	if n != nil {
		p.dashboard = strings.TrimRight(n.DashboardURL, "/")
	}
	p.disk, p.memory, p.certWarn, p.cooldown = n.DiskAlertPercent(), n.MemoryAlertPercent(), n.CertWarnDaysBefore(), n.CooldownFor()
	p.trafficPercent, p.trafficMinimum = n.TrafficErrorPercent(), n.TrafficMinRequests()
	if n == nil {
		p.key = keyOf(p, nil)
		return p, nil
	}

	r := &resolver{conns: conns, built: map[string]channel{}, read: map[string]connSpec{}}
	var errs []error
	p.events = eventSet(n.EventList())
	for _, name := range dedupe(n.Channels) {
		ch, err := r.channel(name)
		var noSecret *secretMissingError
		switch {
		case errors.As(err, &noSecret):
			p.unarmed = append(p.unarmed, name)
		case err != nil:
			errs = append(errs, err)
		case ch.beat != nil:
			p.beats = append(p.beats, *ch.beat)
		default:
			p.senders = append(p.senders, ch.sender)
		}
	}
	for _, proj := range cfg.Projects {
		pn := proj.Notifications
		if pn == nil || (pn.Events == nil && pn.Channels == nil) {
			continue
		}
		o := override{}
		if pn.Events != nil {
			o.ownEvents, o.events = true, eventSet(pn.Events)
		}
		if pn.Channels != nil {
			o.ownChannels = true
			for _, name := range dedupe(pn.Channels) {
				ch, err := r.channel(name)
				var noSecret *secretMissingError
				switch {
				case errors.As(err, &noSecret):
					// Skipped like an undefined one: the alerts fall back to the server's until the secret is pushed.
					if !slices.Contains(p.unarmed, name) {
						p.unarmed = append(p.unarmed, name)
					}
					continue
				case errors.Is(err, errUndefined):
					// The project names a connection the server does not have: its alerts fall back to the server's, as
					// the validation warns, and never to nothing.
					continue
				case err != nil:
					errs = append(errs, fmt.Errorf("project %s: %w", proj.Name, err))
				case ch.beat != nil:
					errs = append(errs, fmt.Errorf("project %s: %s is a heartbeat: it pings an address and receives no event, so only the server can use one", proj.Name, name))
				default:
					o.senders = append(o.senders, ch.sender)
				}
			}
			if len(pn.Channels) > 0 && len(o.senders) == 0 {
				o.ownChannels = false // none of them exists here
			}
		}
		p.projects[proj.Name] = o
	}
	if err := errors.Join(errs...); err != nil {
		return nil, err
	}
	p.key = keyOf(p, r.read)
	return p, nil
}

func eventSet(list []string) map[string]bool {
	out := make(map[string]bool, len(list))
	for _, e := range list {
		out[e] = true
	}
	return out
}

func dedupe(list []string) []string {
	var out []string
	for _, s := range list {
		if !slices.Contains(out, s) {
			out = append(out, s)
		}
	}
	return out
}

// keyOf hashes what makes plans behave differently.
func keyOf(p *plan, read map[string]connSpec) string {
	type projectSpec struct {
		Events   []string
		Channels []string
		Own      [2]bool
	}
	spec := struct {
		Enabled     bool
		Server      string
		Dashboard   string
		Events      []string
		Channels    []string
		Beats       []string
		Connections map[string]connSpec
		Projects    map[string]projectSpec
		Thresholds  [6]int64
	}{Enabled: p.enabled, Server: p.server, Dashboard: p.dashboard, Connections: read, Projects: map[string]projectSpec{},
		Thresholds: [6]int64{int64(p.disk), int64(p.memory), int64(p.certWarn), int64(p.cooldown), int64(p.trafficPercent), int64(p.trafficMinimum)}}
	for _, b := range p.beats {
		spec.Beats = append(spec.Beats, fmt.Sprintf("%s %s %s", b.name, b.url, b.every))
	}
	for e := range p.events {
		spec.Events = append(spec.Events, e)
	}
	slices.Sort(spec.Events)
	names := func(ss []Sender) (out []string) {
		for _, s := range ss {
			out = append(out, s.Name())
		}
		return out
	}
	spec.Channels = names(p.senders)
	for name, o := range p.projects {
		ps := projectSpec{Channels: names(o.senders), Own: [2]bool{o.ownEvents, o.ownChannels}}
		for e := range o.events {
			ps.Events = append(ps.Events, e)
		}
		slices.Sort(ps.Events)
		spec.Projects[name] = ps
	}
	b, _ := json.Marshal(spec)
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}
