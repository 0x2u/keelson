import type { AuditEntry as AgentAuditEntry, DeploymentSummary, JobRun, NotificationRecord, ServiceView } from "@/contract/types";
import { describeAgentAudit, describeDashboardAudit, dashboardAuditHref, type ActivityKind } from "@/lib/audit-core";
import type { AuditEntry as DashboardAuditEntry } from "@/lib/auth/store";
import { commitOf } from "@/lib/image-ref-core";
import { deployEnding, deployNoun, triggerLabel } from "@/lib/labels-core";
import { deploymentHref, serviceHref } from "@/lib/nav-core";
import { deploymentStatus, jobRunStatus, NOTIFICATIONS, type Tone } from "@/lib/status-core";

// The Activity feed: what happened across the fleet, newest first. Everything here is pure: the loader reads what each agent
// says (its deployments and services from the fleet cache, its audit log, the notifications it raised) and the dashboard's
// own audit entries; this merges them, tells which audit entries a deployment or a run already says (so a row names who
// did it once), filters and pages. The agent's event stream is not read here: it is live, the feed is the record.

export interface ActivityServer {
  id: string;
  name: string;
}

export const WINDOWS = { "1h": 3600_000, "24h": 24 * 3600_000, "7d": 7 * 24 * 3600_000 } as const;
export type ActivityWindow = keyof typeof WINDOWS;
export const DEFAULT_WINDOW: ActivityWindow = "7d";

/** What an Activity row is about: the audit kinds, and the alerts the agents raised. */
export type FeedKind = ActivityKind | "alert";

export const KINDS: FeedKind[] = ["deployment", "job", "backup", "alert", "change", "security"];

export const FEED_KIND_LABELS: Record<FeedKind, string> = {
  deployment: "Deployments",
  job: "Jobs",
  backup: "Backups",
  alert: "Alerts",
  change: "Config changes",
  security: "Security",
};

/** Rows per page, and the most the page ever shows: "load more" asks for another page up to this. */
export const PAGE_SIZE = 40;
export const MAX_ROWS = 200;
export const MAX_FAILURES = 12;

/** What one row shows. */
export interface ActivityEvent {
  /** Unique and stable across refreshes. */
  id: string;
  kind: FeedKind;
  at: string;
  /** Absent for what concerns the dashboard as a whole (sign-ins, tokens, connections). */
  server?: ActivityServer;
  tone: Tone;
  /** "Succeeded", "Failed", "Done", "Refused"... */
  status: string;
  /** Still going: the status pulses. */
  live?: boolean;
  /** Counts for the "failed only" filter: something that did not work, or was undone. */
  failed: boolean;
  /** One line, in words: "Deployed shop/web". */
  summary: string;
  /** The service, project or deployment named by the summary, as a link when it has a page. */
  subject?: { label: string; href?: string };
  /** The version a deployment put in service: shown as a chip whose tag is never cut. */
  version?: string;
  /** The commit that version is made of, when it says it. */
  commit?: string;
  /** What that commit is called. */
  title?: string;
  /** The error line or what else the entry says. */
  note?: string;
  /** Who did it, when known: "dashboard", "token:ci", "ci". */
  actor?: string;
  /** What started it, in words: "Schedule", "CI workflow". */
  trigger?: string;
  /** What the row is about, for the project and service filters. */
  project?: string;
  service?: string;
  env?: string;
  /** The detail: the deployment, the service, the settings page. */
  href?: string;
  /** An alert's severity as the agent names it ("critical", "warning", "info"). */
  severity?: string;
}

// ---- Input -------------------------------------------------------------------------------------------------------------

/** What one server said. A server that did not answer has `unreachable` and nothing else. */
export interface ServerActivity {
  server: ActivityServer;
  unreachable?: string;
  /** The latest deployments of the server (the fleet cache's). */
  deployments: DeploymentSummary[];
  /** Its services: the last run of each job and the last backup of each database are rows of the feed. */
  services: ServiceView[];
  audit: AgentAuditEntry[];
  /** The notifications this server raised, newest first. */
  alerts?: NotificationRecord[];
  /** The sources that failed on a server that did answer: what is missing from its part of the feed, and why. */
  gaps: { source: string; reason: string }[];
}

// ---- Rows --------------------------------------------------------------------------------------------------------------

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);
/** The first line that says something. */
const firstLine = (text: string | undefined) => clip((text ?? "").split("\n").find((l) => l.trim() !== "")?.trim() ?? "", 220);

/** "shop/web" for the production service, "shop/web@staging" for another environment. */
const nameOf = (r: { project: string; service: string; env: string }): string => `${r.project}/${r.service}${r.env === "production" ? "" : `@${r.env}`}`;

const DEPLOY_FAILED: Record<string, true> = { failed: true, rollback_failed: true, rolled_back: true };

/** What a deployment did, in the words of the three verbs: Deploy, Roll back, Promote. */
const DEPLOY_WORDS: Record<string, { running: string; done: string }> = {
  deploy: { running: "Deploying", done: "Deployed" },
  rollback: { running: "Rolling back", done: "Rolled back" },
  promotion: { running: "Promoting", done: "Promoted" },
};

function deploymentSummary(d: DeploymentSummary): string {
  const words = DEPLOY_WORDS[d.trigger] ?? DEPLOY_WORDS.deploy;
  const name = nameOf(d);
  switch (d.status) {
    case "running":
      return `${words.running} ${name}`;
    case "succeeded":
      return `${words.done} ${name}`;
    case "pending":
      return d.waiting_for === "approval" ? `${deployNoun(d.trigger)} of ${name} waits for approval` : `${deployNoun(d.trigger)} of ${name} is queued`;
    case "cancelled":
      return `${deployNoun(d.trigger)} of ${name} was cancelled`;
    case "blocked":
      return `${deployNoun(d.trigger)} of ${name} is blocked`;
    default:
      return `${deployNoun(d.trigger)} of ${name} ${deployEnding(d.trigger, d.status)}`;
  }
}

function deploymentEvent(s: ServerActivity, d: DeploymentSummary): ActivityEvent {
  const view = deploymentStatus(d.status, { waitingFor: d.waiting_for, trigger: d.trigger, version: d.version });
  const sha = commitOf(d);
  return {
    id: `${s.server.id}:d:${d.id}`,
    kind: "deployment",
    at: d.created_at,
    server: s.server,
    tone: view.tone,
    status: view.label,
    live: view.live,
    failed: Object.hasOwn(DEPLOY_FAILED, d.status),
    summary: deploymentSummary(d),
    subject: { label: nameOf(d), href: serviceHref(d) },
    version: d.version,
    ...(sha ? { commit: sha } : {}),
    note: d.error ? firstLine(d.error) : undefined,
    ...(d.actor ? { actor: d.actor } : {}),
    trigger: triggerLabel(d.trigger),
    project: d.project,
    service: d.service,
    env: d.env,
    href: deploymentHref(d.id),
  };
}

type RunKind = "job" | "backup";

function runEvent(s: ServerActivity, run: JobRun, kind: RunKind): ActivityEvent {
  const view = jobRunStatus(run.status);
  const name = nameOf(run);
  const word = run.status === "running" ? "is running" : run.status === "succeeded" ? "succeeded" : run.status === "skipped" ? "was skipped" : run.status === "missed" ? "did not run when due" : "failed";
  return {
    id: `${s.server.id}:r:${name}:${run.id}`,
    kind,
    at: run.started_at,
    server: s.server,
    tone: view.tone,
    status: view.label,
    live: view.live,
    failed: run.status === "failed" || run.status === "missed",
    summary: kind === "backup" ? `Backup of ${name} ${word}` : `Job ${name} ${word}`,
    subject: { label: name, href: serviceHref(run) },
    note: run.detail ? firstLine(run.detail) : undefined,
    trigger: triggerLabel(run.trigger),
    project: run.project,
    service: run.service,
    env: run.env,
    href: serviceHref(run),
  };
}

/** The last run of every job and the last backup of every database of a server: the runs the fleet cache holds. */
function runsOf(services: readonly ServiceView[]): { run: JobRun; kind: RunKind }[] {
  const out: { run: JobRun; kind: RunKind }[] = [];
  for (const svc of services) {
    if (svc.job?.last_run && svc.job.action !== "backup") out.push({ run: svc.job.last_run, kind: "job" });
    if (svc.database?.backups?.last_run) out.push({ run: svc.database.backups.last_run, kind: "backup" });
  }
  return out;
}

/** How a notification's delivery ended, in the words of the badge. */
export function deliveryView(status: string): { label: string; tone: Tone; failed: boolean } {
  const known = (NOTIFICATIONS as Record<string, { label: string; tone: Tone }>)[status];
  if (!known) return { label: status === "" ? "Unknown" : status, tone: "muted", failed: false };
  return { label: known.label, tone: known.tone, failed: status === "partial" || status === "failed" };
}

const DELIVERY_NOTE: Record<string, string> = {
  no_channel: "No alert channel is set up on this server",
  dropped: "The queue was full: the notification was never sent",
  suppressed: "Held back by the cooldown",
};

function alertEvent(s: ServerActivity, a: NotificationRecord): ActivityEvent {
  const view = deliveryView(a.status);
  const hasService = a.project !== "" && a.service !== "";
  const note = a.failed_channels.length > 0 ? `Failed on ${a.failed_channels.join(", ")}` : (DELIVERY_NOTE[a.status] ?? (a.message ? firstLine(a.message) : undefined));
  return {
    id: `${s.server.id}:n:${a.time}:${a.type}:${hasService ? nameOf(a) : ""}:${a.deployment_id ?? ""}`,
    kind: "alert",
    at: a.time,
    server: s.server,
    tone: view.tone,
    status: view.label,
    failed: view.failed,
    summary: clip(a.title, 220),
    ...(hasService ? { subject: { label: nameOf(a), href: serviceHref(a) }, project: a.project, service: a.service, env: a.env } : {}),
    ...(a.version ? { version: a.version } : {}),
    note,
    severity: a.severity,
    href: a.deployment_id === undefined ? undefined : deploymentHref(a.deployment_id),
  };
}

/** The audit entries of requests that created a deployment: the deployment is the row, and it names who asked. */
const CREATES_DEPLOYMENT: Record<string, true> = { deploy: true, rollback: true, promote: true, "preview.deploy": true };

/** The audit entries of requests that started a run: the run is the row, and the entry says who asked. */
const STARTS_RUN: Record<string, true> = { "job.run": true, "database.backup": true };

/** The window an agent's audit entry can be told from a run it started: the entry is written once the request is answered. */
const BEFORE_MS = 60_000;
const AFTER_MS = 5_000;

/**
 * The audit entries a deployment or a run already tells. An accepted request that created a deployment adds nothing (the
 * deployment records its actor); an accepted request that started a run gives its actor to the closest run of that
 * service. Returns the entries that are left to show on their own: refused ones, and accepted ones whose run is not known.
 */
function attachActors(runs: ActivityEvent[], audit: AgentAuditEntry[], serverId: string): AgentAuditEntry[] {
  const claimed = new Set<string>();
  const left: AgentAuditEntry[] = [];
  for (const entry of audit) {
    if (entry.status >= 400) {
      left.push(entry);
      continue;
    }
    if (Object.hasOwn(CREATES_DEPLOYMENT, entry.action)) continue;
    if (!Object.hasOwn(STARTS_RUN, entry.action)) {
      left.push(entry);
      continue;
    }
    const target = describeAgentAudit(entry, serverId).target;
    const at = Date.parse(entry.at);
    let best: { event: ActivityEvent; distance: number } | undefined;
    for (const e of runs) {
      if (claimed.has(e.id) || e.project !== target.project || e.service !== target.service || e.env !== target.env) continue;
      const delta = at - Date.parse(e.at);
      if (delta < -AFTER_MS || delta > BEFORE_MS) continue;
      if (best === undefined || Math.abs(delta) < best.distance) best = { event: e, distance: Math.abs(delta) };
    }
    if (best === undefined) {
      left.push(entry);
      continue;
    }
    claimed.add(best.event.id);
    if (entry.actor) best.event.actor = entry.actor;
  }
  return left;
}

function agentAuditEvent(s: ServerActivity, e: AgentAuditEntry): ActivityEvent {
  const line = describeAgentAudit(e, s.server.id);
  const { target } = line;
  return {
    id: `${s.server.id}:a:${e.id}`,
    kind: line.kind,
    at: e.at,
    server: s.server,
    tone: line.outcome.ok ? "muted" : line.outcome.tone,
    status: line.outcome.ok ? "Done" : line.outcome.label,
    failed: !line.outcome.ok,
    summary: line.sentence,
    subject: target.text === "" ? undefined : { label: target.text, href: target.href },
    note: target.note === undefined ? undefined : clip(target.note, 200),
    ...(e.actor ? { actor: e.actor } : {}),
    ...(target.project ? { project: target.project } : {}),
    ...(target.service ? { service: target.service } : {}),
    ...(target.env ? { env: target.env } : {}),
    href: target.href,
  };
}

function dashboardAuditEvent(e: DashboardAuditEntry): ActivityEvent | null {
  const line = describeDashboardAudit(e);
  if (!line.feed) return null;
  const ip = e.ip && e.ip !== "local" && e.ip !== "unknown" ? `from ${e.ip}` : undefined;
  const failed = line.tone === "danger";
  return {
    id: `dash:${e.id}`,
    kind: line.kind,
    at: new Date(e.at).toISOString(),
    tone: failed ? "danger" : "muted",
    status: failed ? "Failed" : "Done",
    failed,
    summary: clip(line.sentence, 200),
    note: ip,
    // The operator is "dashboard" in the agents' logs too: one name for one person, whichever log says it.
    actor: e.actor ?? "dashboard",
    href: dashboardAuditHref(e.event),
  };
}

// ---- The feed ----------------------------------------------------------------------------------------------------------

export interface ActivityFilter {
  kind?: FeedKind;
  /** A server id. */
  server?: string;
  project?: string;
  service?: string;
  /** Who did it: "dashboard", "token:ci". */
  actor?: string;
  failed: boolean;
  window: ActivityWindow;
  limit: number;
}

type Param = string | string[] | undefined;
const first = (p: Param) => (Array.isArray(p) ? p[0] : p);

/** The filter a URL asks for: anything unrecognised falls back to the default instead of failing. */
export function parseFilter(params: Record<string, Param>): ActivityFilter {
  const text = (p: Param) => {
    const v = first(p);
    return v === undefined || v === "" ? undefined : v.slice(0, 100);
  };
  const kind = first(params.kind);
  const window = first(params.window);
  const limit = Number(first(params.limit));
  return {
    kind: KINDS.find((k) => k === kind),
    server: text(params.server),
    project: text(params.project),
    service: text(params.service),
    actor: text(params.actor),
    failed: first(params.failed) === "1",
    window: (Object.keys(WINDOWS) as ActivityWindow[]).find((w) => w === window) ?? DEFAULT_WINDOW,
    limit: Number.isInteger(limit) && limit > 0 ? Math.min(limit, MAX_ROWS) : PAGE_SIZE,
  };
}

/** The URL of a page of the feed with some filters changed: defaults are left out, and changing a filter starts again at the first page. */
export function filterHref(filter: ActivityFilter, change: Partial<ActivityFilter> = {}): string {
  const f = { ...filter, ...("limit" in change ? {} : { limit: PAGE_SIZE }), ...change };
  const q = new URLSearchParams();
  if (f.kind) q.set("kind", f.kind);
  if (f.server) q.set("server", f.server);
  if (f.project) q.set("project", f.project);
  if (f.service) q.set("service", f.service);
  if (f.actor) q.set("actor", f.actor);
  if (f.failed) q.set("failed", "1");
  if (f.window !== DEFAULT_WINDOW) q.set("window", f.window);
  if (f.limit !== PAGE_SIZE) q.set("limit", String(f.limit));
  const text = q.toString();
  return text === "" ? "/activity" : `/activity?${text}`;
}

export interface FeedUnanswered {
  id: string;
  name: string;
  reason: string;
}

export interface FeedOptions {
  servers: ActivityServer[];
  projects: string[];
  services: string[];
  actors: string[];
}

export interface Feed {
  /** The page, newest first. */
  events: ActivityEvent[];
  /** The latest that did not work, whatever the page shows of the rest: at most `MAX_FAILURES`. */
  failures: ActivityEvent[];
  /** How many match the filter in all (before the page's limit). */
  total: number;
  /** More rows match than are shown, and the page may still ask for more. */
  more: boolean;
  /** The most the page shows has been reached: older rows are beyond it. */
  capped: boolean;
  /** Servers that did not answer: they are rows of the feed, not a silent absence. */
  unanswered: FeedUnanswered[];
  /** Servers that answered without one of their sources. */
  gaps: { server: ActivityServer; source: string; reason: string }[];
  options: FeedOptions;
}

/** What the page offers to filter by: what the window holds, not what matches. */
function optionsOf(servers: ServerActivity[], events: ActivityEvent[]): FeedOptions {
  const sort = (set: Set<string>) => [...set].sort((a, b) => a.localeCompare(b));
  const defined = (pick: (e: ActivityEvent) => string | undefined) => sort(new Set(events.flatMap((e) => pick(e) ?? [])));
  return { servers: servers.map((s) => s.server), projects: defined((e) => e.project), services: defined((e) => e.service), actors: defined((e) => e.actor) };
}

export interface FeedInput {
  servers: ServerActivity[];
  dashboard: DashboardAuditEntry[];
  now: number;
  filter: ActivityFilter;
}

/** Merges everything, newest first, and applies the filter. */
export function buildFeed({ servers, dashboard, now, filter }: FeedInput): Feed {
  const events: ActivityEvent[] = [];
  for (const s of servers) {
    if (s.unreachable !== undefined) continue;
    for (const d of s.deployments) events.push(deploymentEvent(s, d));
    const runs = runsOf(s.services).map(({ run, kind }) => runEvent(s, run, kind));
    events.push(...runs);
    for (const a of s.alerts ?? []) events.push(alertEvent(s, a));
    // Newest first, so the closest match of a pair is not taken by an older entry.
    const rest = attachActors(runs, [...s.audit].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)), s.server.id);
    for (const entry of rest) events.push(agentAuditEvent(s, entry));
  }
  for (const entry of dashboard) {
    const event = dashboardAuditEvent(entry);
    if (event) events.push(event);
  }

  const since = now - WINDOWS[filter.window];
  const inWindow = events.filter((e) => Date.parse(e.at) >= since);
  const about = inWindow
    .filter((e) => {
      if (filter.kind !== undefined && e.kind !== filter.kind) return false;
      // The dashboard's own events belong to no server, project or service: choosing one leaves them out.
      if (filter.server !== undefined && e.server?.id !== filter.server) return false;
      if (filter.project !== undefined && e.project !== filter.project) return false;
      if (filter.service !== undefined && e.service !== filter.service) return false;
      if (filter.actor !== undefined && e.actor !== filter.actor) return false;
      return true;
    })
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || a.id.localeCompare(b.id));
  const failed = about.filter((e) => e.failed);
  const matching = filter.failed ? failed : about;

  const limit = Math.min(Math.max(filter.limit, 1), MAX_ROWS);
  return {
    events: matching.slice(0, limit),
    failures: failed.slice(0, MAX_FAILURES),
    total: matching.length,
    more: matching.length > limit && limit < MAX_ROWS,
    capped: matching.length > limit && limit >= MAX_ROWS,
    unanswered: servers
      .filter((s) => s.unreachable !== undefined && (filter.server === undefined || filter.server === s.server.id))
      .map((s) => ({ ...s.server, reason: s.unreachable as string })),
    gaps: servers.filter((s) => s.unreachable === undefined && (filter.server === undefined || filter.server === s.server.id)).flatMap((s) => s.gaps.map((g) => ({ server: s.server, ...g }))),
    options: optionsOf(servers, inWindow),
  };
}
