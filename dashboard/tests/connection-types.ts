import type { ConnectionType, ConnField } from "@/contract/types";

// The connection types the agent publishes (agent/internal/model/connection_types.go), as GET /v2/capabilities carries them.
// The dashboard's code never names a type except the two free ones: tests use the real registry so that a form is checked
// against what the agent really declares.

const text = (name: string, over: Partial<ConnField> = {}): ConnField => ({ name, secret: false, required: false, kind: "string", ...over });
const secret = (name: string, over: Partial<ConnField> = {}): ConnField => ({ name, secret: true, required: true, kind: "string", ...over });

export const CONNECTION_TYPES: ConnectionType[] = [
  { name: "telegram", summary: "a Telegram bot and the chat it writes to", scope: "agent", probe: true, slots: ["notifications", "service"], fields: [secret("token", { env: "TELEGRAM_BOT_TOKEN" }), text("chat_id", { required: true, env: "TELEGRAM_CHAT_ID" }), text("api_url", { kind: "url", env: "TELEGRAM_API_URL" }), text("thread_id", { kind: "int" })] },
  { name: "discord", summary: "a Discord application: bot token and interaction key", scope: "agent", probe: false, slots: ["service"], fields: [secret("token", { env: "DISCORD_TOKEN" }), text("application_id", { required: true }), text("public_key")] },
  { name: "slack_webhook", summary: "a Slack incoming webhook: messages to one channel", scope: "agent", probe: true, slots: ["notifications", "service"], fields: [secret("url", { env: "SLACK_WEBHOOK_URL", pattern: "^\\s*https?://\\S+\\s*$" })] },
  { name: "webhook", summary: "an HTTP endpoint that receives events, optionally signed", scope: "agent", probe: false, slots: ["notifications", "service", "job_http"], fields: [text("url", { required: true, kind: "url", env: "WEBHOOK_URL" }), secret("secret", { required: false, env: "WEBHOOK_SECRET" })] },
  { name: "heartbeat", summary: "an outside dead-man switch pinged at an interval", scope: "agent", probe: false, slots: ["notifications"], fields: [text("url", { required: true, kind: "url" }), text("every", { kind: "duration" })] },
  {
    name: "s3",
    summary: "an S3-compatible bucket",
    scope: "agent",
    probe: false,
    slots: ["backup_destination", "publish", "service"],
    fields: [text("endpoint", { kind: "url" }), text("region"), text("bucket", { required: true }), text("prefix"), text("access_key_id", { required: true }), secret("secret_access_key")],
  },
  { name: "registry", summary: "a container registry", scope: "agent", probe: false, slots: ["registry", "publish"], fields: [text("host", { required: true }), text("username", { required: true }), secret("password")] },
  { name: "smtp", summary: "an SMTP relay", scope: "agent", probe: true, slots: ["notifications", "service"], fields: [text("host", { required: true }), text("port", { kind: "int" }), text("username"), secret("password"), text("from"), text("to")] },
  { name: "github", summary: "a GitHub account or App, for sources and webhooks", scope: "dashboard", probe: false, slots: ["source"], fields: [text("account"), secret("token")] },
  { name: "cloudflare", summary: "a Cloudflare API token, for DNS and caches", scope: "dashboard", probe: false, slots: ["route_dns"], fields: [text("account_id"), secret("token")] },
  { name: "variables", summary: "a named group of variables shared by several services", scope: "agent", probe: false, free: true, slots: ["service"], fields: [] },
  { name: "token", summary: "one secret value", scope: "agent", probe: false, free: true, slots: ["service", "step", "job_http", "publish"], fields: [] },
];

export const typeNamed = (name: string): ConnectionType => CONNECTION_TYPES.find((t) => t.name === name) as ConnectionType;
