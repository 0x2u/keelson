import type { DeploymentSummary, JobRun, RestoreTest, ServiceView } from "@/contract/types";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { firstLine } from "@/lib/attention-core";
import { deployNoun } from "@/lib/labels-core";
import { canRunServices } from "@/lib/machine-core";
import { deploymentHref, serverHref, serverTabHref, serviceHref } from "@/lib/nav-core";

// The notifications of the bell: what happened that the operator should know, derived from what the servers say (the fleet
// cache's snapshots) and kept apart from the Activity feed, which is the record of everything. A successful deployment is
// not a notification. Nothing here is a store of events: a failed deployment is read from the deployments the agent lists,
// a standing condition (a service that is down, an agent that does not answer, a proxy that drifted) is an *episode* whose
// start the dashboard remembers (lib/inbox.ts keeps the rows) so that it is one item for as long as it lasts, and turns
// resolved when it ends. Pure: the loader reads, this decides.

export type InboxSeverity = "critical" | "warning" | "info";

export type InboxKind =
  | "deployment_failed"
  | "deployment_rolled_back"
  | "deployment_rollback_failed"
  | "deployment_approval"
  | "service_down"
  | "service_degraded"
  | "service_blocked"
  | "agent_unreachable"
  | "backup_failed"
  | "restore_test_failed"
  | "proxy_drift"
  | "setup";

export interface InboxItem {
  /** Stable across refreshes: the same event is the same id however often it is read. */
  id: string;
  kind: InboxKind;
  severity: InboxSeverity;
  /** "shop/worker v9 failed to deploy". */
  title: string;
  /** The cause, one line; absent when the agent gave none. */
  detail?: string;
  /** When it happened (ms); null for a standing suggestion. */
  at: number | null;
  /** The page of the deployment, service or server. */
  href: string;
  /** The service ("shop/web") a deployment or service episode is about, for merging the two. */
  subject?: string;
  /** The condition ended (a service is back up, an agent answers again): the item stays, quiet. */
  resolved: boolean;
  resolvedAt?: number;
  /** A suggestion that stays until it is done or dismissed; never unread, never a toast. */
  setup: boolean;
  /** A toast is worth showing when it arrives live: a failure, an approval, a service down. */
  notable: boolean;
}

/** An item as the bell shows it. */
export interface InboxEntry extends InboxItem {
  unread: boolean;
}

export interface InboxView {
  items: InboxEntry[];
  /** Items that are new and still say something is wrong or waits (resolved and setup items are never counted). */
  unread: number;
  /** An unread item is critical: the bell's red dot. */
  critical: boolean;
  /** When the dashboard computed it (ms): the clock of `at` for "new" decisions. */
  now: number;
}

/** How long an event stays in the list. */
export const INBOX_WINDOW_MS = 7 * 24 * 3600_000;
/** The most items the bell lists. */
export const INBOX_MAX = 40;

/** "shop/web" for the production service, "shop/web@staging" for another environment. */
const nameOf = (r: { project: string; service: string; env: string }): string => `${r.project}/${r.service}${r.env === "production" ? "" : `@${r.env}`}`;

const time = (text: string | undefined | null): number | null => {
  if (!text || text.startsWith("0001-")) return null;
  const t = Date.parse(text);
  return Number.isFinite(t) ? t : null;
};

// ---- Episodes: conditions that last ------------------------------------------------------------------------------------

export type EpisodeKind = "service" | "agent" | "proxy";

/** One stretch of a condition: the dashboard saw it begin and, later, end. */
export interface Episode {
  id: string;
  /** What the condition is about, stable across its states: `service:<server>:<name>`, `agent:<server>`, `proxy:<server>`. */
  key: string;
  kind: EpisodeKind;
  serverId: string;
  serverName: string;
  /** "shop/worker", or "" for the server itself. */
  subject: string;
  /** down, degraded, blocked; unreachable; drift. */
  state: string;
  detail: string;
  at: number;
  resolvedAt: number | null;
}

interface Condition {
  key: string;
  kind: EpisodeKind;
  serverId: string;
  serverName: string;
  subject: string;
  state: string;
  detail: string;
  /** When the agent says it began; null when it does not. */
  since: number | null;
}

const SERVICE_PROBLEMS: Record<string, true> = { down: true, degraded: true, blocked: true };

function serviceSince(svc: ServiceView, now: number): number | null {
  const last = svc.last_deployment;
  const times = [time(svc.updated_at), time(last?.finished_at), time(last?.started_at)].filter((t): t is number => t !== null && t <= now);
  return times.length === 0 ? null : Math.max(...times);
}

function conditionsOf(s: ServerSnapshot, now: number): Condition[] {
  const base = { serverId: s.server.id, serverName: s.server.name };
  if (s.reach === "down") {
    return [{ ...base, key: `agent:${s.server.id}`, kind: "agent", subject: "", state: "unreachable", detail: s.error ?? "", since: s.lastSeen }];
  }
  const out: Condition[] = [];
  for (const p of s.projects) {
    for (const svc of p.services) {
      if (!svc.enabled || !Object.hasOwn(SERVICE_PROBLEMS, svc.state)) continue;
      const subject = nameOf(svc);
      out.push({ ...base, key: `service:${s.server.id}:${subject}`, kind: "service", subject, state: svc.state, detail: firstLine(svc.state_reason), since: serviceSince(svc, now) });
    }
  }
  const proxy = s.proxy;
  if (proxy?.live_error) out.push({ ...base, key: `proxy:${s.server.id}`, kind: "proxy", subject: "", state: "drift", detail: `Its live configuration cannot be read: ${firstLine(proxy.live_error)}`, since: null });
  else if (proxy?.in_sync === false) out.push({ ...base, key: `proxy:${s.server.id}`, kind: "proxy", subject: "", state: "drift", detail: "Its live configuration differs from what Keelson generates", since: null });
  return out;
}

export interface Reconciled {
  /** Episodes that began. */
  begin: Episode[];
  /** Open episodes that ended, and when. */
  end: { id: string; at: number }[];
}

/**
 * What the snapshots say against the episodes still open. A condition with no open episode begins one (at `now` when the
 * dashboard has already read this server once, `baselined`; otherwise at the time the agent gives, since the dashboard did not see it begin).
 * An open episode whose condition is gone, or has become another state, ends. A server that does not answer ends nothing
 * of what it ran: what is unknown is not resolved. A machine that only builds raises nothing.
 */
export function reconcile(open: readonly Episode[], snapshots: readonly ServerSnapshot[], now: number, baselined: ReadonlySet<string>): Reconciled {
  const begin: Episode[] = [];
  const end: { id: string; at: number }[] = [];
  const openByKey = new Map(open.filter((e) => e.resolvedAt === null).map((e) => [e.key, e]));
  for (const s of snapshots) {
    if (!canRunServices(s.server) || s.reach === "loading") continue;
    const active = conditionsOf(s, now);
    const activeKeys = new Map(active.map((c) => [c.key, c]));
    if (s.reach === "up") {
      for (const e of openByKey.values()) {
        if (e.serverId !== s.server.id) continue;
        if (activeKeys.get(e.key)?.state !== e.state) end.push({ id: e.id, at: now });
      }
    }
    for (const c of active) {
      const existing = openByKey.get(c.key);
      if (existing && existing.state === c.state) continue;
      const at = baselined.has(c.serverId) ? now : Math.min(now, c.since ?? now);
      begin.push({ id: `${c.key}:${c.state}:${at}`, key: c.key, kind: c.kind, serverId: c.serverId, serverName: c.serverName, subject: c.subject, state: c.state, detail: c.detail, at, resolvedAt: null });
    }
  }
  return { begin, end };
}

function episodeItem(e: Episode): InboxItem {
  const resolved = e.resolvedAt !== null;
  const base = { id: e.id, at: e.at, resolved, ...(resolved ? { resolvedAt: e.resolvedAt as number } : {}), setup: false };
  const detail = e.detail === "" ? {} : { detail: e.detail };
  if (e.kind === "agent") {
    return { ...base, kind: "agent_unreachable", severity: "warning", title: resolved ? `${e.serverName} is reachable again` : `${e.serverName} is unreachable`, ...detail, href: serverHref(e.serverId), notable: false };
  }
  if (e.kind === "proxy") {
    return { ...base, kind: "proxy_drift", severity: "warning", title: resolved ? `The proxy of ${e.serverName} is back in sync` : `The proxy of ${e.serverName} drifted`, ...detail, href: serverTabHref(e.serverId, "proxy"), notable: false };
  }
  const [, , ...rest] = e.key.split(":");
  const subject = e.subject || rest.join(":");
  const ref = parseName(subject);
  const href = ref ? serviceHref(ref) : serverHref(e.serverId);
  const kind = e.state === "down" ? "service_down" : e.state === "degraded" ? "service_degraded" : "service_blocked";
  const title = resolved ? `${subject} is back up` : `${subject} is ${e.state}`;
  return { ...base, kind, severity: e.state === "down" ? "critical" : "warning", title, subject, ...detail, href, notable: e.state === "down" };
}

/** The reference a name says: "shop/web" or "shop/web@staging". */
function parseName(name: string): { project: string; service: string; env: string } | null {
  const m = /^([^/@]+)\/([^/@]+)(?:@(.+))?$/.exec(name);
  return m ? { project: m[1], service: m[2], env: m[3] ?? "production" } : null;
}

// ---- Items read straight from the snapshots ------------------------------------------------------------------------------

const DEPLOY_ENDINGS: Record<string, { kind: InboxKind; severity: InboxSeverity }> = {
  failed: { kind: "deployment_failed", severity: "critical" },
  rolled_back: { kind: "deployment_rolled_back", severity: "warning" },
  rollback_failed: { kind: "deployment_rollback_failed", severity: "critical" },
};

function deploymentTitle(d: DeploymentSummary): string {
  const name = nameOf(d);
  if (d.status === "rolled_back") return d.trigger === "rollback" || d.trigger === "promotion" ? `${deployNoun(d.trigger)} of ${name} ${d.version} was rolled back` : `${name} ${d.version} was rolled back`;
  if (d.status === "rollback_failed") return `${name} ${d.version} failed and could not be rolled back`;
  if (d.trigger === "rollback") return `Rollback of ${name} to ${d.version} failed`;
  if (d.trigger === "promotion") return `Promotion of ${name} ${d.version} failed`;
  return `${name} ${d.version} failed to deploy`;
}

function deploymentItems(s: ServerSnapshot, now: number): InboxItem[] {
  const seen = new Map<string, DeploymentSummary>();
  for (const d of [...s.deployments, ...s.projects.flatMap((p) => p.services.flatMap((svc) => (svc.last_deployment ? [svc.last_deployment] : [])))]) seen.set(d.id, d);
  const out: InboxItem[] = [];
  for (const d of seen.values()) {
    const ending = Object.hasOwn(DEPLOY_ENDINGS, d.status) ? DEPLOY_ENDINGS[d.status] : undefined;
    if (ending) {
      const at = time(d.finished_at) ?? time(d.started_at) ?? time(d.created_at);
      if (at === null || now - at > INBOX_WINDOW_MS) continue;
      out.push({ id: `deployment:${s.server.id}:${d.id}:${d.status}`, ...ending, title: deploymentTitle(d), subject: nameOf(d), ...(d.error ? { detail: firstLine(d.error) } : {}), at, href: deploymentHref(d.id), resolved: false, setup: false, notable: true });
    } else if (d.status === "pending" && d.waiting_for === "approval") {
      const at = time(d.created_at);
      if (at === null) continue;
      out.push({ id: `approval:${s.server.id}:${d.id}`, kind: "deployment_approval", severity: "warning", title: `${nameOf(d)} ${d.version} waits for approval`, at, href: deploymentHref(d.id), resolved: false, setup: false, notable: true });
    }
  }
  return out;
}

const runProblem = (run: JobRun | undefined): "failed" | "missed" | null => (run?.status === "failed" ? "failed" : run?.status === "missed" ? "missed" : null);

function backupItems(s: ServerSnapshot, now: number): InboxItem[] {
  const out: InboxItem[] = [];
  for (const p of s.projects) {
    for (const svc of p.services) {
      const backups = svc.database?.backups;
      const run = backups?.last_run;
      if (!svc.enabled || !backups || backups.paused || !run) continue;
      const problem = runProblem(run);
      if (!problem) continue;
      const at = time(run.finished_at) ?? time(run.started_at);
      if (at === null || now - at > INBOX_WINDOW_MS) continue;
      const name = nameOf(svc);
      out.push({
        id: `backup:${s.server.id}:${name}:${run.id}`,
        kind: "backup_failed",
        severity: problem === "failed" ? "critical" : "warning",
        title: problem === "failed" ? `Backup of ${name} failed` : `Backup of ${name} did not run when due`,
        ...(firstLine(run.detail ?? run.output) ? { detail: firstLine(run.detail ?? run.output) } : {}),
        at,
        href: serviceHref(svc),
        resolved: false,
        setup: false,
        notable: false,
      });
    }
  }
  return out;
}

/** The latest restore test of a database, with the server it is on; read apart from the snapshots (the agent lists them per service). */
export interface RestoreFact {
  serverId: string;
  ref: { project: string; service: string; env: string };
  latest: Pick<RestoreTest, "id" | "status" | "error" | "started_at" | "finished_at"> | null;
}

function restoreItems(facts: readonly RestoreFact[], now: number): InboxItem[] {
  const out: InboxItem[] = [];
  for (const f of facts) {
    if (f.latest?.status !== "failed") continue;
    const at = time(f.latest.finished_at) ?? time(f.latest.started_at);
    if (at === null || now - at > INBOX_WINDOW_MS) continue;
    const name = nameOf(f.ref);
    out.push({ id: `restore:${f.serverId}:${name}:${f.latest.id}`, kind: "restore_test_failed", severity: "critical", title: `Restore test of ${name} failed`, ...(firstLine(f.latest.error) ? { detail: firstLine(f.latest.error) } : {}), at, href: serviceHref(f.ref), resolved: false, setup: false, notable: false });
  }
  return out;
}

// ---- Standing suggestions ---------------------------------------------------------------------------------------------------

export interface SetupFacts {
  /** No passkey and no authenticator. */
  secondFactorOff: boolean;
  /** Servers that answered and have never delivered a test alert. */
  alertsUntested: string[];
  /** Databases that have no backup yet, by name; the first one's reference opens its page. */
  noBackup: { name: string; ref: { project: string; service: string; env: string } }[];
  /** Servers whose databases have backups that never leave them, and how many each has. */
  backupsHere: { server: { id: string; name: string }; databases: number }[];
  /** The newer release, when there is one. */
  update: { tag: string } | null;
}

export const NO_SETUP: SetupFacts = { secondFactorOff: false, alertsUntested: [], noBackup: [], backupsHere: [], update: null };

const suggestion = (id: string, title: string, href: string, detail?: string): InboxItem => ({ id: `setup:${id}`, kind: "setup", severity: "info", title, ...(detail ? { detail } : {}), at: null, href, resolved: false, setup: true, notable: false });

function setupItems(f: SetupFacts): InboxItem[] {
  const out: InboxItem[] = [];
  if (f.secondFactorOff) out.push(suggestion("second-factor", "Add a second factor", "/settings/security", "Sign-in is protected by the password alone"));
  if (f.alertsUntested.length > 0) out.push(suggestion("alerts-untested", "No alert has been tested", "/settings/notifications", `Send a test alert so you know ${f.alertsUntested.join(", ")} can reach you`));
  if (f.noBackup.length > 0) {
    const first = f.noBackup[0];
    out.push(suggestion("no-backup", f.noBackup.length === 1 ? `${first.name} has no backup yet` : `${f.noBackup.length} databases have no backup yet`, serviceHref(first.ref), "Back one up and test its restore"));
  }
  for (const { server, databases } of f.backupsHere) {
    out.push(suggestion(`backups-here:${server.id}`, `The backups of ${databases === 1 ? "one database" : `${databases} databases`} stay on ${server.name}`, serverTabHref(server.id, "databases"), "Send them to a bucket too: they would be lost with its disk"));
  }
  if (f.update) out.push(suggestion(`update:${f.update.tag}`, `Keelson ${f.update.tag} is available`, "/settings"));
  return out;
}

// ---- The list --------------------------------------------------------------------------------------------------------------

export interface InboxInput {
  snapshots: readonly ServerSnapshot[];
  episodes: readonly Episode[];
  restores: readonly RestoreFact[];
  setup: SetupFacts;
  now: number;
}

const SEVERITY_RANK: Record<InboxSeverity, number> = { critical: 2, warning: 1, info: 0 };

/** Newest first; standing suggestions last. */
function compare(a: InboxItem, b: InboxItem): number {
  if (a.setup !== b.setup) return a.setup ? 1 : -1;
  if (a.setup) return 0;
  const ta = a.at ?? 0;
  const tb = b.at ?? 0;
  if (ta !== tb) return tb - ta;
  return SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || a.id.localeCompare(b.id);
}

/** A service that goes down or degraded within this long of its deployment failing is the same event. */
export const MERGE_WINDOW_MS = 2 * 60_000;

const DEPLOY_KINDS: Record<string, true> = { deployment_failed: true, deployment_rolled_back: true, deployment_rollback_failed: true };

/**
 * The consequence of a failed deployment is part of it: while a service's down or degraded episode began within two minutes of
 * a failed or rolled-back deployment of the same service, only the deployment shows, and its cause line ends with what became of
 * the service. When the episode ends it is shown as "back up", as for any episode.
 */
function mergeConsequences(items: InboxItem[]): InboxItem[] {
  const deployments = items.filter((i) => Object.hasOwn(DEPLOY_KINDS, i.kind) && i.subject !== undefined && i.at !== null);
  const notes = new Map<string, string>();
  const hidden = new Set<string>();
  for (const i of items) {
    if (i.resolved || (i.kind !== "service_down" && i.kind !== "service_degraded") || i.subject === undefined || i.at === null) continue;
    const at = i.at;
    const cause = deployments.find((d) => d.subject === i.subject && !notes.has(d.id) && Math.abs((d.at as number) - at) <= MERGE_WINDOW_MS);
    if (!cause) continue;
    notes.set(cause.id, `${i.subject} is ${i.kind === "service_down" ? "down" : "degraded"}.`);
    hidden.add(i.id);
  }
  return items
    .filter((i) => !hidden.has(i.id))
    .map((i) => {
      const note = notes.get(i.id);
      return note ? { ...i, detail: i.detail ? `${i.detail.replace(/\.$/, "")}. ${note}` : note } : i;
    });
}

/** Every item the operator might look at, newest first, ids unique. */
export function inboxItems({ snapshots, episodes, restores, setup, now }: InboxInput): InboxItem[] {
  const items: InboxItem[] = [];
  for (const s of snapshots) {
    if (!canRunServices(s.server) || s.reach !== "up") continue;
    items.push(...deploymentItems(s, now), ...backupItems(s, now));
  }
  for (const e of episodes) {
    const ended = e.resolvedAt ?? e.at;
    if (now - ended <= INBOX_WINDOW_MS) items.push(episodeItem(e));
  }
  items.push(...restoreItems(restores, now), ...setupItems(setup));
  const unique = new Map(items.map((i) => [i.id, i]));
  return mergeConsequences([...unique.values()].sort(compare)).slice(0, INBOX_MAX);
}

/** What the operator has done with the list, kept in the dashboard's database so every machine agrees. */
export interface InboxState {
  /** Everything at or before this is read. */
  seenAt: number;
  /** Items marked read one by one. */
  read: ReadonlySet<string>;
  /** Suggestions put away. */
  dismissed: ReadonlySet<string>;
}

/** The bell's view: dismissed suggestions gone, each item read or unread, and the count. */
export function inboxView(items: readonly InboxItem[], state: InboxState, now: number): InboxView {
  const entries: InboxEntry[] = [];
  for (const item of items) {
    if (item.setup && state.dismissed.has(item.id)) continue;
    const unread = !item.setup && !item.resolved && item.at !== null && item.at > state.seenAt && !state.read.has(item.id);
    entries.push({ ...item, unread });
  }
  const unread = entries.filter((e) => e.unread);
  return { items: entries, unread: unread.length, critical: unread.some((e) => e.severity === "critical"), now };
}

/**
 * The items that deserve a toast: they were not in the previous list, they are notable and unread, and they happened since
 * the previous answer and not long before this one (an old event that only now shows up, say because a server came back, is not
 * news). `previous` null is
 * the first load: never a toast.
 */
export function toastsFor(previous: { ids: ReadonlySet<string>; now: number } | null, view: InboxView): InboxEntry[] {
  if (previous === null) return [];
  return view.items.filter((i) => i.unread && i.notable && !previous.ids.has(i.id) && i.at !== null && i.at >= Math.max(previous.now - 60_000, view.now - TOAST_FRESH_MS));
}

/** How recent an event must be to deserve a toast. */
export const TOAST_FRESH_MS = 5 * 60_000;

/** What the command palette sends to open the bell. */
export const OPEN_NOTIFICATIONS_EVENT = "keelson:open-notifications";

/** "just now", "12 s ago", "3 min ago", "5 h ago", "3 d ago": how long ago, in one unit. */
export function relativeTime(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 5) return "just now";
  if (s < 60) return `${s} s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h} h ago` : `${Math.floor(h / 24)} d ago`;
}

export const NOTHING_NEW = "Nothing new";

/** "3 unread notifications": the label of the bell for a screen reader. */
export function bellLabel(unread: number): string {
  return unread === 0 ? "Notifications" : `Notifications, ${unread} unread`;
}

export interface GroupedInbox {
  fresh: InboxEntry[];
  earlier: InboxEntry[];
}

/** New: unread. Earlier: everything else. */
export function groupInbox(items: readonly InboxEntry[]): GroupedInbox {
  return { fresh: items.filter((i) => i.unread), earlier: items.filter((i) => !i.unread) };
}

/** The count in the bell: "9+" past nine. */
export const countText = (n: number): string => (n > 9 ? "9+" : String(n));

/** The words of the live indicator of the top bar and its tooltip. */
export function liveIndicator(connection: "connecting" | "live" | "down", wasLive: boolean, since: number | null): { label: string; tone: "live" | "quiet" | "stale"; tooltip: string } {
  if (connection === "live") return { label: "Live", tone: "live", tooltip: "Live: the pages follow the servers as they change" };
  if (connection === "connecting") return wasLive ? { label: "Reconnecting…", tone: "quiet", tooltip: "Reconnecting…" } : { label: "Connecting…", tone: "quiet", tooltip: "Connecting…" };
  const at = since === null ? "" : ` since ${new Date(since).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false })}`;
  return { label: `Stale${at}`, tone: "stale", tooltip: `Stale${at}: the pages may be behind. Retrying.` };
}
