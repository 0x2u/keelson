package model

import (
	"fmt"
	"regexp"
	"sort"
	"strings"
)

// A connection type is data, not code: adding a third-party service (a chat platform, a storage, a registry) is an entry
// of this table. The table says which fields the connection has, which of them are secret, and which environment
// variables it can hand to a service. The agent, the dashboard's forms and the documentation read it.

// FieldKind says how a non-secret field is checked.
type FieldKind string

// The field kinds.
const (
	FieldString   FieldKind = "string"
	FieldURL      FieldKind = "url"
	FieldInt      FieldKind = "int"
	FieldDuration FieldKind = "duration"
	FieldBool     FieldKind = "bool"
)

// Scope is where a connection's secret may live.
type Scope string

const (
	// ScopeAgent connections are pushed to the agents that use them: the secret is written, write-only, on the server.
	ScopeAgent Scope = "agent"
	// ScopeDashboard connections (GitHub, Cloudflare) are used by the dashboard itself and are never sent to an agent.
	ScopeDashboard Scope = "dashboard"
)

// ConnField is one field of a connection type.
type ConnField struct {
	Name     string    `json:"name"`
	Secret   bool      `json:"secret"`
	Required bool      `json:"required"`
	Kind     FieldKind `json:"kind"`
	// Env is the variable this field becomes in a service that uses the connection, unless the use renames it. Empty:
	// the field is not exposed.
	Env string `json:"env,omitempty"`
	// Pattern, when set, is a regular expression the value must match.
	Pattern string `json:"pattern,omitempty"`
}

// ConnectionType describes a type of connection.
type ConnectionType struct {
	Name    string      `json:"name"`
	Summary string      `json:"summary"`
	Scope   Scope       `json:"scope"`
	Fields  []ConnField `json:"fields"`
	// Slots are the places of a file that accept this type: "notifications", "backup_destination", "registry",
	// "service" (any service's uses), "route_dns", "source".
	Slots []string `json:"slots"`
	// Probe says the connection can be tested: the agent sends the test message through it, or a test object to a bucket.
	Probe bool `json:"probe"`
	// Free marks the type whose fields are the operator's own variables (variables, token).
	Free bool `json:"free,omitempty"`
}

// Field returns a field by name.
func (t ConnectionType) Field(name string) (ConnField, bool) {
	for _, f := range t.Fields {
		if f.Name == name {
			return f, true
		}
	}
	return ConnField{}, false
}

var connectionTypes = func() map[string]ConnectionType {
	s := func(name string, o ...func(*ConnField)) ConnField {
		f := ConnField{Name: name, Kind: FieldString}
		for _, fn := range o {
			fn(&f)
		}
		return f
	}
	secret := func(f *ConnField) { f.Secret = true; f.Required = true }
	req := func(f *ConnField) { f.Required = true }
	env := func(v string) func(*ConnField) { return func(f *ConnField) { f.Env = v } }
	kind := func(k FieldKind) func(*ConnField) { return func(f *ConnField) { f.Kind = k } }

	types := []ConnectionType{
		{Name: "telegram", Summary: "a Telegram bot and the chat it writes to", Scope: ScopeAgent, Probe: true,
			Slots: []string{"notifications", "service"},
			Fields: []ConnField{s("token", secret, env("TELEGRAM_BOT_TOKEN")), s("chat_id", req, env("TELEGRAM_CHAT_ID")), s("api_url", kind(FieldURL), env("TELEGRAM_API_URL")),
				s("thread_id", kind(FieldInt))}},
		{Name: "discord", Summary: "a Discord application: bot token and interaction key", Scope: ScopeAgent,
			Slots:  []string{"service"},
			Fields: []ConnField{s("token", secret, env("DISCORD_TOKEN")), s("application_id", req, env("DISCORD_APPLICATION_ID")), s("public_key", env("DISCORD_PUBLIC_KEY"))}},
		{Name: "slack", Summary: "a Slack app: bot token and signing secret", Scope: ScopeAgent,
			Slots:  []string{"notifications", "service"},
			Fields: []ConnField{s("token", secret, env("SLACK_BOT_TOKEN")), {Name: "signing_secret", Secret: true, Kind: FieldString, Env: "SLACK_SIGNING_SECRET"}, s("app_id", env("SLACK_APP_ID"))}},
		// A type of its own, not a second way of filling `slack`: a Slack app's token stays required there, and files and
		// stored secrets written for it keep their meaning. The address is the credential, hence secret.
		{Name: "slack_webhook", Summary: "a Slack incoming webhook: messages to one channel", Scope: ScopeAgent, Probe: true,
			Slots:  []string{"notifications", "service"},
			Fields: []ConnField{{Name: "url", Secret: true, Required: true, Kind: FieldString, Env: "SLACK_WEBHOOK_URL", Pattern: `^\s*https?://\S+\s*$`}}},
		{Name: "webhook", Summary: "an HTTP endpoint that receives events, optionally signed", Scope: ScopeAgent,
			Slots:  []string{"notifications", "service", "job_http"},
			Fields: []ConnField{s("url", req, kind(FieldURL), env("WEBHOOK_URL")), {Name: "secret", Secret: true, Kind: FieldString, Env: "WEBHOOK_SECRET"}}},
		{Name: "heartbeat", Summary: "an outside dead-man switch pinged at an interval", Scope: ScopeAgent,
			Slots:  []string{"notifications"},
			Fields: []ConnField{s("url", req, kind(FieldURL)), s("every", kind(FieldDuration))}},
		{Name: "s3", Summary: "an S3-compatible bucket", Scope: ScopeAgent, Probe: true,
			Slots: []string{"backup_destination", "publish", "service"},
			Fields: []ConnField{s("endpoint", kind(FieldURL), env("S3_ENDPOINT")), s("region", env("S3_REGION")), s("bucket", req, env("S3_BUCKET")), s("prefix", env("S3_PREFIX")),
				s("access_key_id", req, env("S3_ACCESS_KEY")), {Name: "secret_access_key", Secret: true, Required: true, Kind: FieldString, Env: "S3_SECRET_KEY"}}},
		{Name: "registry", Summary: "a container registry", Scope: ScopeAgent,
			Slots:  []string{"registry", "publish"},
			Fields: []ConnField{s("host", req), s("username", req), {Name: "password", Secret: true, Required: true, Kind: FieldString}}},
		{Name: "smtp", Summary: "an SMTP relay", Scope: ScopeAgent, Probe: true,
			Slots: []string{"notifications", "service"},
			Fields: []ConnField{s("host", req, env("SMTP_HOST")), s("port", kind(FieldInt), env("SMTP_PORT")), s("username", env("SMTP_USERNAME")), {Name: "password", Secret: true, Required: true, Kind: FieldString, Env: "SMTP_PASSWORD"},
				s("from", env("SMTP_FROM")), s("to")}},
		{Name: "postgres", Summary: "an external PostgreSQL server", Scope: ScopeAgent,
			Slots: []string{"service"},
			Fields: []ConnField{s("host", req, env("PGHOST")), s("port", kind(FieldInt), env("PGPORT")), s("database", req, env("PGDATABASE")), s("user", req, env("PGUSER")),
				{Name: "password", Secret: true, Required: true, Kind: FieldString, Env: "PGPASSWORD"}, s("ssl_mode", env("PGSSLMODE"))}},
		{Name: "github", Summary: "a GitHub account or App, for sources and webhooks", Scope: ScopeDashboard,
			Slots:  []string{"source"},
			Fields: []ConnField{s("account"), {Name: "token", Secret: true, Required: true, Kind: FieldString}}},
		{Name: "cloudflare", Summary: "a Cloudflare API token, for DNS and caches", Scope: ScopeDashboard,
			Slots:  []string{"route_dns"},
			Fields: []ConnField{s("account_id"), {Name: "token", Secret: true, Required: true, Kind: FieldString}}},
		{Name: "variables", Summary: "a named group of variables shared by several services", Scope: ScopeAgent, Free: true,
			Slots: []string{"service"}},
		{Name: "token", Summary: "one secret value", Scope: ScopeAgent, Free: true,
			Slots: []string{"service", "step", "job_http", "publish"}},
	}
	out := map[string]ConnectionType{}
	for _, t := range types {
		// A type without fields (the free ones) lists none: [] in the API, never null.
		if t.Fields == nil {
			t.Fields = []ConnField{}
		}
		out[t.Name] = t
	}
	return out
}()

// ConnectionTypes lists the types, sorted by name.
func ConnectionTypes() []ConnectionType {
	out := make([]ConnectionType, 0, len(connectionTypes))
	for _, t := range connectionTypes {
		out = append(out, t)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

// ConnectionTypeByName returns one type.
func ConnectionTypeByName(name string) (ConnectionType, bool) {
	t, ok := connectionTypes[name]
	return t, ok
}

// connectionTypeNames lists the type names for messages.
func connectionTypeNames() string {
	var names []string
	for _, t := range ConnectionTypes() {
		names = append(names, t.Name)
	}
	return strings.Join(names, ", ")
}

// A connection is named "<type>/<name>": telegram/ops, s3/backups.
var connectionNamePattern = regexp.MustCompile(`^([a-z][a-z0-9_]*)/(` + strings.TrimSuffix(strings.TrimPrefix(NamePattern, "^"), "$") + `)$`)

// SplitConnection splits "telegram/ops" into its type and its name.
func SplitConnection(ref string) (typ, name string, err error) {
	m := connectionNamePattern.FindStringSubmatch(ref)
	if m == nil {
		return "", "", fmt.Errorf("%q is not a connection name: write it <type>/<name>, such as telegram/ops", ref)
	}
	return m[1], m[2], nil
}

// DefaultEnv is the variable a field of a connection of this type becomes in a service, "" when it is not exposed.
func (t ConnectionType) DefaultEnv(field string) string {
	f, _ := t.Field(field)
	return f.Env
}
