import type { DeploymentSummary, Ref, ReplicasView, ServiceKind, ServiceView, WaitingFor } from "@/contract/types";
import { severityRank, type AttentionItem } from "@/lib/attention-core";
import { backupState, databaseHref } from "@/lib/database-view-core";
import { servicesOf, type ServerSnapshot } from "@/lib/fleet-cache-core";
import { versionOf } from "@/lib/image-ref-core";
import { jobHref, jobState, runNowBlocked, JOB_STATES } from "@/lib/job-view-core";
import { deployVerb } from "@/lib/labels-core";
import { canRunServices } from "@/lib/machine-core";
import { deploymentHref, serviceHref } from "@/lib/nav-core";
import { latestDeploy, latestNote, recentVersions, serviceActions, type LatestDeploy, type ServiceAction } from "@/lib/service-view-core";
import { BACKUP_STATES, deploymentStatus, serviceStatus, type StatusView } from "@/lib/status-core";

// The console, the first page: every service of the fleet as a unit that can be picked and acted on, what is under way, and the
// alarms, each tied to the unit it is about. Pure, from what the servers last said. The order of the units is theirs (server,
// project, service, environment) and never the state's: a row does not move under the hand that is about to press.

/** Something under way, or that ended today: a deployment, a run of a job, a backup. */
export interface Operation {
  id: string;
  kind: "deployment" | "job" | "backup";
  serverId: string;
  serverName: string;
  /** The unit it acts on. */
  unit: string;
  ref: Ref;
  /** "Deploy", "Roll back", "Promote", "Run", "Back up". */
  verb: string;
  view: StatusView;
  /** Not over. */
  live: boolean;
  waitingFor?: WaitingFor;
  version?: string;
  from?: string;
  actor?: string;
  error?: string;
  startedAt: string;
  finishedAt?: string;
  href: string;
}

/** What a run of a job or of a backup says of itself. */
export interface RunFacts {
  /** What starts it by hand: a job's run or a database's backup. */
  kind: "job" | "backup";
  schedule?: string;
  nextRun?: string;
  lastRun?: { status: string; startedAt: string; detail?: string };
  /** Why nothing can start now. */
  blocked: string | null;
  href: string;
}

/** A service in one environment on one server: what the console picks and acts on. */
export interface Unit {
  key: string;
  serverId: string;
  serverName: string;
  ref: Ref;
  kind: ServiceKind;
  view: StatusView;
  /** Why it is not fine, or that its server does not answer. */
  reason?: string;
  /** Needs a look: an alarm is about it. */
  alarm?: "critical" | "warning";
  /** Its server answers: what is shown is current, and it can be acted on. */
  reachable: boolean;
  version?: string;
  previousVersion?: string;
  changedAt?: string;
  hosts: string[];
  href: string;
  canDeploy: boolean;
  actions: ServiceAction[];
  targets: { env: string; version?: string }[];
  recent: string[];
  builds: boolean;
  buildOn?: string;
  gate?: string;
  latest?: LatestDeploy & { note: string };
  replicas?: ReplicasView;
  run?: RunFacts;
  /** A container of its own is there to follow the log of. */
  logs: boolean;
}

export interface Alarm {
  item: AttentionItem;
  /** The unit it is about; absent for a server, a connection, a certificate. */
  unit?: string;
}

const nameOf = (r: Ref): string => `${r.project}/${r.service}${r.env === "production" ? "" : `@${r.env}`}`;

/** The key of a unit: one service, in one environment, on one server. */
export const unitKey = (serverId: string, r: Ref): string => `${serverId}:${r.project}/${r.service}@${r.env}`;

const refOf = (r: Ref): Ref => ({ project: r.project, service: r.service, env: r.env });

/** The things the alarms can be about that are a unit: their subject is its name. */
const ABOUT_UNIT: Partial<Record<AttentionItem["kind"], true>> = { service: true, deployment: true, approval: true, job: true, backup: true };

function runFacts(serverId: string, s: ServiceView): RunFacts | undefined {
  if (s.kind === "job") {
    const last = s.job?.last_run;
    return {
      kind: "job",
      ...(s.job?.schedule ? { schedule: s.job.schedule } : {}),
      ...(s.job?.next_run ? { nextRun: s.job.next_run } : {}),
      ...(last ? { lastRun: { status: last.status, startedAt: last.started_at, ...(last.detail ? { detail: last.detail } : {}) } } : {}),
      blocked: runNowBlocked({ state: jobState(s), service: s }),
      href: jobHref(serverId, refOf(s)),
    };
  }
  if (s.kind === "database") {
    const b = s.database?.backups;
    const last = b?.last_run;
    return {
      kind: "backup",
      ...(b?.schedule ? { schedule: b.schedule } : {}),
      ...(b?.next_run ? { nextRun: b.next_run } : {}),
      ...(last ? { lastRun: { status: last.status, startedAt: last.started_at, ...(last.detail ? { detail: last.detail } : {}) } } : {}),
      blocked: !b ? "This database has no backups set up." : last?.status === "running" ? "A backup is already going." : null,
      href: databaseHref(serverId, refOf(s)),
    };
  }
  return undefined;
}

/** The state of a unit: a job stands where its last run left it, a database where its backups do unless the database itself is in trouble. */
function unitView(s: ServiceView): StatusView {
  if (s.kind === "job") return JOB_STATES[jobState(s)];
  if (s.kind === "database" && s.state === "live") {
    const state = backupState(s.database?.backups);
    return state === "failed" || state === "overdue" || state === "running" ? BACKUP_STATES[state] : serviceStatus(s.state);
  }
  return serviceStatus(s.state);
}

/** What the console shows of the servers that run services. `githubConnected` words why a push does not deploy. */
export function consoleUnits(snapshots: readonly ServerSnapshot[], items: readonly AttentionItem[], githubConnected: boolean): Unit[] {
  const alarms = new Map<string, "critical" | "warning">();
  for (const i of items) {
    if (!ABOUT_UNIT[i.kind] || i.severity === "info") continue;
    const key = `${i.server.id}:${i.subject}`;
    if (i.severity === "critical" || !alarms.has(key)) alarms.set(key, i.severity);
  }
  const units: Unit[] = [];
  for (const snap of [...snapshots].sort((a, b) => a.server.name.localeCompare(b.server.name))) {
    if (!canRunServices(snap.server)) continue;
    const { id: serverId, name: serverName } = snap.server;
    const reachable = snap.reach === "up";
    const canDeploy = snap.server.canDeploy;
    const services = servicesOf(snap)
      // A builder lists what it builds for another server: that one runs it, and has it.
      .filter((s) => !s.build_only)
      .sort((a, b) => a.project.localeCompare(b.project) || a.service.localeCompare(b.service) || Number(b.env === "production") - Number(a.env === "production") || a.env.localeCompare(b.env));
    for (const s of services) {
      const ref = refOf(s);
      const targets = services.filter((o) => o.project === s.project && o.service === s.service && o.env !== s.env).map((o) => ({ env: o.env, ...(o.version ? { version: o.version } : {}) }));
      const alarm = alarms.get(`${serverId}:${nameOf(s)}`);
      const offer = latestDeploy(s, snap.projects.find((p) => p.name === s.project)?.source, canDeploy);
      const run = runFacts(serverId, s);
      const changedAt = s.updated_at ?? s.last_deployment?.finished_at ?? s.last_deployment?.started_at;
      units.push({
        key: unitKey(serverId, s),
        serverId,
        serverName,
        ref,
        kind: s.kind,
        view: reachable ? unitView(s) : { tone: "muted", label: "Can't tell" },
        ...(!reachable ? { reason: `${serverName} does not answer: this is what it last said.` } : s.state_reason && s.state !== "live" ? { reason: s.state_reason } : {}),
        ...(alarm ? { alarm } : {}),
        reachable,
        ...(s.version ? { version: s.version } : {}),
        ...(s.previous_version ? { previousVersion: s.previous_version } : {}),
        ...(changedAt ? { changedAt } : {}),
        hosts: s.hosts,
        href: serviceHref(s),
        canDeploy: canDeploy && reachable,
        actions: s.kind === "job" || s.kind === "database" ? [] : serviceActions(s, { canDeploy, otherEnvironments: targets.map((t) => t.env) }),
        targets,
        recent: recentVersions(snap.deployments.filter((d) => d.project === s.project && d.service === s.service && d.env === s.env)),
        builds: s.plan?.build !== undefined,
        ...(s.build_on ? { buildOn: s.build_on } : {}),
        ...(s.gate ? { gate: s.gate } : {}),
        ...(offer ? { latest: { ...offer, note: latestNote(githubConnected) } } : {}),
        ...(s.replicas ? { replicas: s.replicas } : {}),
        ...(run ? { run } : {}),
        logs: s.kind === "container" && s.version !== undefined && s.state !== "stopped",
      });
    }
  }
  return units;
}

/** An item as the browser gets it: of its server, what it is called. */
export const forBrowser = (item: AttentionItem): AttentionItem => ({ ...item, server: { id: item.server.id, name: item.server.name } });

/** The alarms, the most urgent first, each with the unit it is about when it is about one. */
export function consoleAlarms(items: readonly AttentionItem[], units: readonly Unit[]): Alarm[] {
  const byName = new Map(units.map((u) => [`${u.serverId}:${nameOf(u.ref)}`, u.key]));
  return items.map(forBrowser).map((item) => {
    const unit = ABOUT_UNIT[item.kind] ? byName.get(`${item.server.id}:${item.subject}`) : undefined;
    return unit ? { item, unit } : { item };
  });
}

const isLive = (d: Pick<DeploymentSummary, "status">): boolean => d.status === "pending" || d.status === "running";

function deploymentOperation(s: ServerSnapshot, d: DeploymentSummary): Operation {
  const waitingFor = d.status === "pending" ? d.waiting_for : undefined;
  return {
    id: d.id,
    kind: "deployment",
    serverId: s.server.id,
    serverName: s.server.name,
    unit: unitKey(s.server.id, d),
    ref: refOf(d),
    verb: deployVerb(d.trigger),
    view: deploymentStatus(d.status, { waitingFor: d.waiting_for, trigger: d.trigger, version: d.version }),
    live: isLive(d),
    ...(waitingFor ? { waitingFor } : {}),
    version: versionOf(d.version),
    ...(d.previous_version ? { from: versionOf(d.previous_version) } : {}),
    ...(d.actor ? { actor: d.actor } : {}),
    ...(d.error ? { error: d.error } : {}),
    startedAt: d.started_at ?? d.created_at,
    ...(d.finished_at ? { finishedAt: d.finished_at } : {}),
    href: deploymentHref(d.id, s.server.id),
  };
}

/** How far back the operations that ended are listed. */
export const OPERATIONS_WINDOW_MS = 24 * 3600_000;

/** What is under way on the servers that answer, then what ended over the last day, each newest first, at most `limit`. */
export function consoleOperations(snapshots: readonly ServerSnapshot[], now: number, limit = 40): Operation[] {
  const out: Operation[] = [];
  for (const s of snapshots) {
    if (s.reach !== "up") continue;
    for (const d of s.deployments) if (isLive(d) || Date.parse(d.finished_at ?? d.created_at) >= now - OPERATIONS_WINDOW_MS) out.push(deploymentOperation(s, d));
    for (const svc of servicesOf(s)) {
      const run = svc.job?.last_run ?? svc.database?.backups?.last_run;
      if (!run || (run.status !== "running" && !(Date.parse(run.finished_at ?? run.started_at) >= now - OPERATIONS_WINDOW_MS))) continue;
      const backup = svc.kind === "database";
      out.push({
        id: run.id,
        kind: backup ? "backup" : "job",
        serverId: s.server.id,
        serverName: s.server.name,
        unit: unitKey(s.server.id, svc),
        ref: refOf(svc),
        verb: backup ? "Back up" : "Run",
        view: BACKUP_OR_JOB[run.status] ?? { tone: "muted", label: run.status },
        live: run.status === "running",
        ...(run.status === "failed" && run.detail ? { error: run.detail } : {}),
        startedAt: run.started_at,
        ...(run.finished_at ? { finishedAt: run.finished_at } : {}),
        href: backup ? databaseHref(s.server.id, refOf(svc), run.id) : jobHref(s.server.id, refOf(svc), run.id),
      });
    }
  }
  return out.sort((a, b) => Number(b.live) - Number(a.live) || Date.parse(b.startedAt) - Date.parse(a.startedAt)).slice(0, limit);
}

const BACKUP_OR_JOB: Record<string, StatusView> = {
  running: { tone: "info", label: "Running", live: true },
  succeeded: { tone: "success", label: "Succeeded" },
  failed: { tone: "danger", label: "Failed" },
  skipped: { tone: "muted", label: "Skipped" },
  missed: { tone: "warning", label: "Missed" },
};

/** The one thing worth saying of an operation in a line: "Deploying shop/web@staging". */
export function operationText(o: Pick<Operation, "verb" | "ref">): string {
  const ING: Record<string, string> = { Deploy: "Deploying", "Roll back": "Rolling back", Promote: "Promoting", Run: "Running", "Back up": "Backing up" };
  return `${ING[o.verb] ?? o.verb} ${nameOf(o.ref)}`;
}

/** What the filter of the board keeps. */
export type Show = "all" | "attention" | "moving" | "stopped";

/** Whether a unit is one of those: `moving` are the units an operation is under way on. */
export function shows(unit: Unit, show: Show, moving: ReadonlySet<string>): boolean {
  switch (show) {
    case "all":
      return true;
    case "attention":
      return unit.alarm !== undefined || unit.view.tone === "danger" || unit.view.tone === "warning" || !unit.reachable;
    case "moving":
      return moving.has(unit.key);
    case "stopped":
      return unit.reachable && unit.view.label === serviceStatus("stopped").label;
  }
}

/** Every word of `query` is in what a unit is called, where it is or what answers for it. */
export function matches(unit: Unit, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const text = [unit.ref.project, unit.ref.service, unit.ref.env, unit.serverName, unit.kind, unit.version ?? "", unit.view.label, ...unit.hosts].join(" ").toLowerCase();
  return words.every((w) => text.includes(w));
}

export type GroupBy = "server" | "project";

export interface UnitGroup {
  key: string;
  name: string;
  units: Unit[];
}

/** The units under their server or their project, in the order of the board. */
export function grouped(units: readonly Unit[], by: GroupBy): UnitGroup[] {
  const groups = new Map<string, UnitGroup>();
  for (const u of units) {
    const key = by === "server" ? u.serverId : u.ref.project;
    const group = groups.get(key) ?? { key, name: by === "server" ? u.serverName : u.ref.project, units: [] };
    group.units.push(u);
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** The unit the console opens on when none was picked: the one of the most urgent alarm, then what is under way, then the first. */
export function firstUnit(units: readonly Unit[], alarms: readonly Alarm[], operations: readonly Operation[]): string | undefined {
  const known = new Set(units.map((u) => u.key));
  const alarm = [...alarms].sort((a, b) => severityRank(b.item.severity) - severityRank(a.item.severity)).find((a) => a.unit !== undefined);
  return alarm?.unit ?? operations.find((o) => o.live && known.has(o.unit))?.unit ?? units[0]?.key;
}

/** What can be done to several units at once. */
export type BulkAction = "start" | "restart" | "stop";

/** The units of a choice each action applies to: a stopped one is started, a running one restarted or stopped. */
export function bulkTargets(units: readonly Unit[], action: BulkAction): Unit[] {
  return units.filter((u) => u.reachable && u.actions.some((a) => a.id === action && a.enabled));
}
