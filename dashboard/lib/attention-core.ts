import type { ConnectionView, DeploymentSummary, JobRun, Ref, ServiceView } from "@/contract/types";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { signals } from "@/lib/health-core";
import { deployEnding, deployNoun } from "@/lib/labels-core";
import { canRunServices } from "@/lib/machine-core";
import { deploymentHref, projectTabHref, serverHref, serverTabHref, serviceHref } from "@/lib/nav-core";
import { siteReason, type SiteCheck } from "@/lib/site-watch-core";
import type { Tone } from "@/lib/status-core";

// The one answer to "is everything fine, and if not, what and where": every rule that can say something is wrong, applied
// to what the servers say (the fleet cache's snapshots). The home page, the server page's verdict and the sidebar's dots all
// read this list (through lib/attention, which leaves out what was put aside), so they cannot disagree. The agent computes the state of each service; this decides which states, and
// which other facts (a deployment that waits for a decision, a connection that lacks its secret), deserve a person's look.

export type Severity = "critical" | "warning" | "info";

export type AttentionKind =
  | "unreachable"
  | "engine"
  | "disk"
  | "memory"
  | "load"
  | "build"
  | "host"
  | "service"
  | "deployment"
  | "push"
  | "approval"
  | "connection"
  | "job"
  | "backup"
  | "proxy"
  | "site"
  | "certificate";

export interface AttentionAction {
  label: string;
  href: string;
}

export interface AttentionItem {
  /** Stable across refreshes: server, kind and subject. */
  id: string;
  severity: Severity;
  kind: AttentionKind;
  server: { id: string; name: string };
  /** The service, deployment or connection the item is about; empty for the server itself. */
  subject: string;
  /** What is wrong, with the cause when the agent gave one. */
  message: string;
  /** When it started (ISO), or null when the agent does not say. */
  since: string | null;
  actions: AttentionAction[];
}

const SEVERITY_RANK: Record<Severity, number> = { critical: 2, warning: 1, info: 0 };

/** Higher is worse. */
export const severityRank = (s: Severity): number => SEVERITY_RANK[s];

/** "40 s", "12 min", "3 h", "2 d": one unit, for how long something has been so. */
export function spanText(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h`;
  return `${Math.floor(h / 24)} d`;
}

/** The first line of an error or output, short enough for one row. */
export function firstLine(text: string | undefined, max = 200): string {
  const line = (text ?? "").split("\n").find((l) => l.trim() !== "")?.trim() ?? "";
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

const withCause = (what: string, cause: string | undefined): string => {
  const line = firstLine(cause);
  return line ? `${what}: ${line}` : what;
};

/** "shop/web" for the production service, "shop/web@staging" for another environment: the name a person says. */
const nameOf = (r: { project: string; service: string; env: string }): string => `${r.project}/${r.service}${r.env === "production" ? "" : `@${r.env}`}`;

function unreachableItem(s: ServerSnapshot, now: number): AttentionItem {
  const how = s.error ? ` (${s.error})` : "";
  const message =
    s.lastSeen === null
      ? `${s.server.name} did not answer${how}; this dashboard has never had an answer from it`
      : `${s.server.name} did not answer${how}; last answered ${spanText(now - s.lastSeen)} ago`;
  return {
    id: `${s.server.id}:unreachable`,
    severity: "warning",
    kind: "unreachable",
    server: s.server,
    subject: "",
    message,
    since: s.lastSeen === null ? null : new Date(s.lastSeen).toISOString(),
    actions: [
      { label: "Server", href: serverHref(s.server.id) },
      { label: "Settings", href: serverTabHref(s.server.id, "settings") },
    ],
  };
}

const FAILED: Record<string, true> = { failed: true, rolled_back: true, rollback_failed: true };

/**
 * A deployment that failed or was rolled back is flagged for this long: the agent sent its notification when it happened,
 * and the service serves the version it served before, so a day later the item is a reminder that has done its job (a
 * rehearsal of a rollback two weeks ago was keeping a healthy environment on "needs attention"). One that left nothing
 * known to serve never expires.
 */
export const DEPLOYMENT_FAILURE_WINDOW_MS = 24 * 3600_000;

/**
 * Whether a failed or rolled-back deployment still deserves a flag at `now`: inside the window, or one that left nothing
 * known to serve (`rollback_failed`). The attention items and the environments' "Live, last deployment failed" warning share it.
 */
export function failureIsCurrent(d: Pick<DeploymentSummary, "status" | "created_at" | "started_at" | "finished_at">, now: number): boolean {
  if (!Object.hasOwn(FAILED, d.status)) return false;
  if (d.status === "rollback_failed") return true;
  const at = Date.parse(d.finished_at ?? d.started_at ?? d.created_at);
  return !Number.isFinite(at) || now - at <= DEPLOYMENT_FAILURE_WINDOW_MS;
}

/** The first of these times that is a real one (the agent writes zero times as year 1). */
function sinceOf(...times: (string | undefined | null)[]): string | null {
  for (const t of times) if (t && !t.startsWith("0001-")) return t;
  return null;
}

function stateItem(s: ServerSnapshot, svc: ServiceView): AttentionItem[] {
  const subject = nameOf(svc);
  const base = { server: s.server, subject, id: `${s.server.id}:service:${subject}`, kind: "service" as const };
  const last = svc.last_deployment;
  const href = serviceHref(svc);
  const actions: AttentionAction[] = [{ label: "Service", href }, ...(last ? [{ label: "Deployment", href: deploymentHref(last.id) }] : [])];
  const since = sinceOf(svc.updated_at, last?.finished_at, last?.started_at);
  switch (svc.state) {
    case "down":
      return [{ ...base, severity: "critical", message: withCause(`${subject} is down`, svc.state_reason), since, actions }];
    case "degraded":
      return [{ ...base, severity: "warning", message: withCause(`${subject} is degraded`, svc.state_reason), since, actions }];
    case "blocked":
      return [{ ...base, severity: "warning", message: withCause(`${subject} is blocked`, svc.state_reason), since, actions }];
    case "stale": {
      const what = svc.stale.map((r) => r.name).join(", ");
      const changed = svc.stale.map((r) => r.changed_at).sort()[0];
      return [{ ...base, severity: "warning", message: `${subject} must be deployed again: ${what} changed after it started`, since: changed ?? since, actions }];
    }
    case "unknown":
      return [
        {
          ...base,
          severity: "info",
          message: last ? withCause(`${subject}: its state is not known`, svc.state_reason) : `${subject} is configured but has never been deployed`,
          since: last ? since : null,
          actions: last ? actions : [{ label: "Service", href }],
        },
      ];
    case "live":
    case "stopped":
      return [];
  }
}

function deploymentItem(s: ServerSnapshot, svc: ServiceView, d: DeploymentSummary, now: number): AttentionItem[] {
  if (!failureIsCurrent(d, now)) return [];
  const subject = nameOf(svc);
  const what = `${deployNoun(d.trigger)} of ${subject} ${d.version} ${deployEnding(d.trigger, d.status)}`;
  return [
    {
      id: `${s.server.id}:deployment:${subject}`,
      severity: d.status === "rollback_failed" ? "critical" : "warning",
      kind: "deployment",
      server: s.server,
      subject,
      message: withCause(what, d.error),
      since: sinceOf(d.finished_at, d.started_at, d.created_at),
      actions: [
        { label: "Deployment", href: deploymentHref(d.id) },
        { label: "Service", href: serviceHref(svc) },
      ],
    },
  ];
}

/** A run that did not work: a job that failed or did not start on time. */
const runProblem = (run: JobRun | undefined): "failed" | "missed" | null => (run?.status === "failed" ? "failed" : run?.status === "missed" ? "missed" : null);

function runItems(s: ServerSnapshot, svc: ServiceView): AttentionItem[] {
  const subject = nameOf(svc);
  const out: AttentionItem[] = [];
  const href = serviceHref(svc);
  if (svc.job && !svc.job.paused && svc.job.action !== "backup") {
    const problem = runProblem(svc.job.last_run);
    if (problem) {
      const what = problem === "failed" ? `The job ${subject} failed` : `The job ${subject} did not run when it was due`;
      out.push({ id: `${s.server.id}:job:${subject}`, severity: "warning", kind: "job", server: s.server, subject, message: withCause(what, svc.job.last_run?.detail ?? svc.job.last_run?.output), since: sinceOf(svc.job.last_run?.finished_at, svc.job.last_run?.started_at), actions: [{ label: "Job", href }] });
    }
  }
  const backups = svc.database?.backups;
  if (backups && !backups.paused) {
    const problem = runProblem(backups.last_run);
    if (problem) {
      const what = problem === "failed" ? `The last backup of ${subject} failed` : `A backup of ${subject} did not run when it was due`;
      out.push({ id: `${s.server.id}:backup:${subject}`, severity: problem === "failed" ? "critical" : "warning", kind: "backup", server: s.server, subject, message: withCause(what, backups.last_run?.detail ?? backups.last_run?.output), since: sinceOf(backups.last_run?.finished_at, backups.last_run?.started_at), actions: [{ label: "Database", href }] });
    }
  }
  return out;
}

/** A push that was told to this dashboard and deployed nothing. */
export interface RefusedPush {
  serverId: string;
  ref: Ref;
  sha: string;
  branch: string;
  detail: string;
  at: number;
}

/** How long that is worth a line: whoever pushed believes it is live. */
const UNDEPLOYED_WINDOW_MS = 7 * 24 * 3600_000;

/** The last build another server made for a service, when it came to nothing. */
export interface FailedBuild {
  id: string;
  serverId: string;
  ref: Ref;
  sha: string;
  builder: string;
  builderDeploymentId?: string;
  error: string;
  at: number;
}

/** What only the dashboard knows, of the services of any server. */
export interface DashboardFacts {
  refused: readonly RefusedPush[];
  builds: readonly FailedBuild[];
  /** The sites, as visited from outside their server. */
  sites: readonly SiteCheck[];
}

const NO_FACTS: DashboardFacts = { refused: [], builds: [], sites: [] };

/** Sites visitors do not get. A service that is down says so itself, and its sites are not visited meanwhile. */
function siteItems(s: ServerSnapshot, facts: DashboardFacts): AttentionItem[] {
  return facts.sites
    .filter((c) => c.serverId === s.server.id && c.down)
    .flatMap((c): AttentionItem[] => {
      const svc = c.service && s.projects.find((p) => p.name === c.service?.project)?.services.find((v) => v.service === c.service?.service && v.env === c.service.env);
      if (svc && (!svc.enabled || svc.state === "stopped" || svc.state === "down")) return [];
      return [
        {
          id: `${s.server.id}:site:${c.host}`,
          severity: "critical",
          kind: "site",
          server: s.server,
          subject: c.host,
          message: `Visitors cannot reach ${c.host}: ${siteReason(c.outcome, c.status)}`,
          since: c.failingSince === null ? null : new Date(c.failingSince).toISOString(),
          actions: c.service ? [{ label: "Service", href: serviceHref(c.service) }, { label: "Routes", href: projectTabHref(c.service.project, "routes") }] : [{ label: "Proxy", href: serverTabHref(s.server.id, "proxy") }],
        },
      ];
    });
}

/** What should have changed a service and did not: no deployment of its server says so, and what serves looks fine. Over as soon as something newer is deployed. */
function undeployedItems(s: ServerSnapshot, facts: DashboardFacts, now: number): AttentionItem[] {
  const out: AttentionItem[] = [];
  const pending = (serverId: string, ref: Ref, at: number): ServiceView | undefined => {
    if (serverId !== s.server.id || now - at > UNDEPLOYED_WINDOW_MS) return undefined;
    const svc = s.projects.find((p) => p.name === ref.project)?.services.find((v) => v.service === ref.service && v.env === ref.env);
    if (!svc?.enabled || svc.state === "stopped") return undefined;
    const newer = [...s.deployments, ...(svc.last_deployment ? [svc.last_deployment] : [])].some((d) => d.project === ref.project && d.service === ref.service && d.env === ref.env && Date.parse(d.created_at) > at);
    return newer ? undefined : svc;
  };
  for (const b of facts.builds) {
    const svc = pending(b.serverId, b.ref, b.at);
    if (!svc) continue;
    const subject = nameOf(svc);
    out.push({ id: `${s.server.id}:build:${subject}`, severity: "warning", kind: "deployment", server: s.server, subject, message: withCause(`${b.sha.slice(0, 7)} of ${subject} was not deployed`, b.error), since: new Date(b.at).toISOString(), actions: [{ label: "Deployment", href: deploymentHref(b.id) }, { label: "Service", href: serviceHref(svc) }] });
  }
  for (const r of facts.refused) {
    const svc = pending(r.serverId, r.ref, r.at);
    if (!svc) continue;
    const subject = nameOf(svc);
    out.push({ id: `${s.server.id}:push:${subject}`, severity: "warning", kind: "push", server: s.server, subject, message: withCause(`The push of ${r.sha.slice(0, 7)}${r.branch ? ` to ${r.branch}` : ""} did not deploy ${subject}`, r.detail), since: new Date(r.at).toISOString(), actions: [{ label: "Deploy it", href: `${serviceHref(svc)}&deploy=1` }, { label: "Service", href: serviceHref(svc) }] });
  }
  return out;
}

/** Services stopped on purpose (`enabled: false`, or the stop action) raise nothing, not even a failed deployment: they are meant to be down. */
function serviceItems(s: ServerSnapshot, facts: DashboardFacts, now: number): AttentionItem[] {
  const out: AttentionItem[] = [];
  for (const p of s.projects) {
    for (const svc of p.services) {
      if (!svc.enabled || svc.state === "stopped") continue;
      // One line per service: a failed deployment usually is why it is degraded, and both lines link to both pages. The
      // deployment says more (which version, what failed); a service that is down is more urgent than how it got there.
      const state = stateItem(s, svc);
      // A build made for another server is told where the service runs.
      const elsewhere = svc.build_only && facts.builds.some((b) => b.builderDeploymentId === svc.last_deployment?.id);
      const deployment = svc.last_deployment && !elsewhere ? deploymentItem(s, svc, svc.last_deployment, now) : [];
      out.push(...(deployment.length > 0 && state[0]?.severity !== "critical" ? deployment : state), ...runItems(s, svc));
    }
  }
  return out;
}

/** A deployment that waits behind a manual gate is a decision somebody owes. */
function approvalItems(s: ServerSnapshot): AttentionItem[] {
  const waiting = new Map<string, DeploymentSummary>();
  for (const d of [...s.deployments, ...s.projects.flatMap((p) => p.services.flatMap((svc) => (svc.last_deployment ? [svc.last_deployment] : [])))]) {
    if (d.status === "pending" && d.waiting_for === "approval") waiting.set(d.id, d);
  }
  return [...waiting.values()].map((d) => {
    const subject = nameOf(d);
    return {
      id: `${s.server.id}:approval:${d.id}`,
      severity: "warning" as const,
      kind: "approval" as const,
      server: s.server,
      subject,
      message: `${subject} ${d.version} waits for approval`,
      since: d.created_at,
      actions: [{ label: "Review", href: deploymentHref(d.id) }],
    };
  });
}

/** A connection a service uses that the server does not have in full: its declaration, or a secret it needs, is missing. */
function connectionItems(s: ServerSnapshot): AttentionItem[] {
  const out: AttentionItem[] = [];
  for (const c of s.connections) {
    if (c.used_by.length === 0 || (c.defined && c.missing.length === 0)) continue;
    out.push(connectionItem(s, c));
  }
  return out;
}

function connectionItem(s: ServerSnapshot, c: ConnectionView): AttentionItem {
  const subject = c.name;
  const users = c.used_by.map(nameOf).join(", ");
  const why = !c.defined ? "it is not declared on this server" : `its ${c.missing.join(", ")} ${c.missing.length === 1 ? "is" : "are"} not set`;
  return {
    id: `${s.server.id}:connection:${subject}`,
    severity: "warning",
    kind: "connection",
    server: s.server,
    subject,
    message: `The connection ${subject} is missing for ${users}: ${why}`,
    since: null,
    actions: [{ label: "Connections", href: "/settings/connections" }],
  };
}

function proxyItems(s: ServerSnapshot): AttentionItem[] {
  const p = s.proxy;
  if (!p) return [];
  const actions = [{ label: "Proxy", href: serverTabHref(s.server.id, "proxy") }];
  const base = { server: s.server, subject: p.type, kind: "proxy" as const, severity: "warning" as const, since: null, actions };
  if (p.live_error) return [{ ...base, id: `${s.server.id}:proxy`, message: withCause("The proxy's live configuration cannot be read", p.live_error) }];
  if (p.in_sync === false) return [{ ...base, id: `${s.server.id}:proxy`, message: "The proxy's live configuration differs from what Keelson generates" }];
  // One per route: its path rules are several entries of the same hosts.
  const closed = new Map(p.routes.flatMap((r) => (r.closed ? [[r.hosts.join(", "), r.closed] as const] : [])));
  return [...closed].map(([hosts, why]) => ({ ...base, id: `${s.server.id}:proxy:${hosts}`, message: withCause(`${hosts} lets nobody in`, why) }));
}

/** How long before a certificate ends the fleet says so. */
export const CERTIFICATE_WARNING_MS = 60 * 24 * 3600_000;

/**
 * Certificates of the connection between the dashboard and a server that end within 60 days: past the end they cannot talk
 * any more. The agent renews its own well before this, so one listed here needs a person.
 */
function certificateItems(s: ServerSnapshot, now: number): AttentionItem[] {
  // A machine that connects out is reached over the connection it opens: its own certificates are on no path of ours.
  if (s.server.transport === "relay") return [];
  const ends = [
    { key: "server", what: "server certificate", end: Date.parse(s.info?.certificates?.server_not_after ?? ""), remedy: "the agent did not renew it" },
    { key: "ca", what: "certificate authority", end: Date.parse(s.info?.certificates?.ca_not_after ?? ""), remedy: "nothing renews it: install the agent again" },
    { key: "client", what: "dashboard's client certificate", end: s.server.clientCertExpires ?? Number.NaN, remedy: "rotate the server's credentials" },
  ];
  return ends.flatMap(({ key, what, end, remedy }) => {
    const left = end - now;
    // An unknown date (NaN) warns of nothing.
    if (!(left <= CERTIFICATE_WARNING_MS)) return [];
    const when = left > 0 ? `ends in ${spanText(left)}` : `ended ${spanText(-left)} ago`;
    return [
      {
        id: `${s.server.id}:certificate:${key}`,
        severity: left > 0 ? ("warning" as const) : ("critical" as const),
        kind: "certificate" as const,
        server: s.server,
        subject: what,
        message: `The ${what} of ${s.server.name} ${when}: ${remedy}`,
        since: null,
        actions: [{ label: "Settings", href: serverTabHref(s.server.id, "settings") }],
      },
    ];
  });
}

function hostItems(s: ServerSnapshot): AttentionItem[] {
  const out: AttentionItem[] = (s.system ? signals(s.system) : []).map((sig) => ({
    id: `${s.server.id}:${sig.kind}`,
    severity: sig.tone === "danger" ? ("critical" as const) : ("warning" as const),
    kind: sig.kind,
    server: s.server,
    subject: "",
    message: sig.text,
    since: null,
    actions: [{ label: "Server", href: serverHref(s.server.id) }],
  }));
  const build = s.system?.build;
  if (build && build.queue_capacity > 0 && build.queued >= build.queue_capacity) {
    out.push({ id: `${s.server.id}:build`, severity: "warning", kind: "build", server: s.server, subject: "", message: `The build queue is full (${build.queued} waiting, ${build.running} running)`, since: null, actions: [{ label: "Server", href: serverHref(s.server.id) }] });
  }
  out.push(...hostCheckItems(s));
  return out;
}

/**
 * What the agent found on the machine itself that is not already said by the resource signals above: updates waiting, a restart
 * waiting, SSH and the firewall. Disk and memory are the signals' own. A check the agent could not make (unknown) is not an
 * incident: the System page lists it, and it would be noise on every machine whose agent may not read a file.
 */
function hostCheckItems(s: ServerSnapshot): AttentionItem[] {
  const out: AttentionItem[] = [];
  for (const c of s.health?.checks ?? []) {
    if (c.id === "disk" || c.id === "memory" || (c.status !== "warn" && c.status !== "critical")) continue;
    out.push({
      id: `${s.server.id}:host:${c.id}`,
      severity: c.status === "critical" ? "critical" : "warning",
      kind: "host",
      server: s.server,
      subject: c.id,
      message: `${c.title}: ${c.detail}`,
      since: null,
      actions: [hostCheckAction(s.server.id, c.id)],
    });
  }
  return out;
}

function hostCheckAction(serverId: string, check: string): { label: string; href: string } {
  if (check === "images") return { label: "Images", href: serverTabHref(serverId, "images") };
  if (check === "reboot") return { label: "Restart", href: `${serverTabHref(serverId, "system")}#restart` };
  return { label: "Health", href: serverTabHref(serverId, "system") };
}

/** Newest first: what just broke matters most among equals; items without a time come last. */
function compare(a: AttentionItem, b: AttentionItem): number {
  const bySeverity = SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];
  if (bySeverity !== 0) return bySeverity;
  const ta = a.since ? Date.parse(a.since) : -Infinity;
  const tb = b.since ? Date.parse(b.since) : -Infinity;
  if (ta !== tb) return ta > tb ? -1 : 1;
  return a.server.name.localeCompare(b.server.name) || a.subject.localeCompare(b.subject) || a.kind.localeCompare(b.kind);
}

/**
 * Everything that needs a look across the fleet, most urgent first. Empty means all good. A server that has not answered
 * yet says nothing (it is still loading); one that does not answer is an item of its own and hides nothing else because it
 * shows what it last said as unknown, not as fine. A machine that only builds and connects out is no part of the judgement:
 * a laptop that is closed is not an incident. `facts` is what the servers cannot say: what was asked of them and never reached them.
 */
export function attentionItems(snapshots: readonly ServerSnapshot[], now: number = Date.now(), facts: DashboardFacts = NO_FACTS): AttentionItem[] {
  const items: AttentionItem[] = [];
  for (const s of snapshots) {
    if (!canRunServices(s.server)) continue;
    if (s.reach === "loading") continue;
    items.push(...certificateItems(s, now));
    if (s.reach === "down") {
      items.push(unreachableItem(s, now));
      continue;
    }
    items.push(...hostItems(s), ...serviceItems(s, facts, now), ...undeployedItems(s, facts, now), ...approvalItems(s), ...connectionItems(s), ...proxyItems(s), ...siteItems(s, facts));
  }
  return items.sort(compare);
}

export interface Summary {
  /** The colour of the dot and badge. */
  tone: Tone;
  label: string;
  /** Items that need a look. */
  count: number;
}

/** The verdict for the given items (those of one server, or all). Never "fine" while there is an item. */
export function summarize(items: readonly AttentionItem[]): Summary {
  if (items.length === 0) return { tone: "success", label: "Everything is fine", count: 0 };
  const worst = items.reduce<Severity>((w, i) => (SEVERITY_RANK[i.severity] > SEVERITY_RANK[w] ? i.severity : w), "info");
  const label = items.length === 1 ? "1 thing needs attention" : `${items.length} things need attention`;
  return { tone: worst === "critical" ? "danger" : worst === "warning" ? "warning" : "info", label, count: items.length };
}

export const itemsOf = (items: readonly AttentionItem[], serverId: string): AttentionItem[] => items.filter((i) => i.server.id === serverId);

/** What stands where a server that did not answer would have shown its data: never an empty list, which would claim there is none. */
export function cantTell(servers: readonly { name: string; error?: string }[]): string {
  const names = servers.map((s) => s.name).join(", ");
  const reasons = [...new Set(servers.map((s) => s.error).filter(Boolean))].join("; ");
  return `Can't tell: ${names} did not answer${reasons ? ` (${reasons})` : ""}`;
}
