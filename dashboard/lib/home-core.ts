import type { DeploymentSummary, ServiceView } from "@/contract/types";
import { failureIsCurrent, firstLine } from "@/lib/attention-core";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { deploymentHref, environmentsHref, serviceHref } from "@/lib/nav-core";
import { servicesOf } from "@/lib/fleet-cache-core";
import { projectEntryHref } from "@/lib/project-view-core";
import { DEFAULT_ENVIRONMENT, environmentState, groupProjects, servingVersion, type FleetProject, type ProjectEnvironment } from "@/lib/projects-core";
import type { StatusView } from "@/lib/status-core";

// What the home page derives from the fleet: the projects x environments matrix and the last day's events. Pure, so the
// page stays a layout. What is wrong is said in the cell of the thing that has it; events go to the notifications.

export type HomeServer = Pick<ServerSnapshot, "server" | "reach" | "projects" | "deployments">;

export interface RecentEvent {
  id: string;
  kind: "deployment" | "job";
  server: { id: string; name: string };
  subject: string;
  /** A deployment status or a job run status. */
  status: string;
  /** What a pending deployment waits for. */
  waitingFor?: string;
  /** What started the deployment (`status` and it tell a roll back from a deploy); absent for a job run. */
  trigger?: string;
  /** The version the deployment put in service; absent for a job run. */
  version?: string;
  /** The error or failure detail when there is one. */
  detail?: string;
  at: string;
  href: string;
}

export const RECENT_WINDOW_MS = 24 * 3600_000;

const nameOf = (r: { project: string; service: string; env: string }): string => `${r.project}/${r.service}${r.env === "production" ? "" : `@${r.env}`}`;

/** Deployments of the last 24 h and failed job runs of the last 24 h, newest first, at most `limit`. A server that does not answer adds nothing: what it last said is not news. */
export function recentEvents(servers: readonly HomeServer[], now: number, limit = 8): RecentEvent[] {
  const since = now - RECENT_WINDOW_MS;
  const events: RecentEvent[] = [];
  for (const s of servers) {
    if (s.reach !== "up") continue;
    for (const d of s.deployments) {
      if (Date.parse(d.created_at) < since) continue;
      events.push({
        id: `${s.server.id}:d:${d.id}`,
        kind: "deployment",
        server: s.server,
        subject: nameOf(d),
        status: d.status,
        ...(d.waiting_for ? { waitingFor: d.waiting_for } : {}),
        trigger: d.trigger,
        version: d.version,
        ...(d.error ? { detail: d.error } : {}),
        at: d.created_at,
        href: deploymentHref(d.id),
      });
    }
    for (const svc of servicesOf(s)) {
      const run = svc.job?.last_run;
      if (!run || run.status !== "failed" || Date.parse(run.started_at) < since) continue;
      events.push({ id: `${s.server.id}:j:${nameOf(svc)}:${run.id}`, kind: "job", server: s.server, subject: nameOf(svc), status: run.status, ...(run.detail ? { detail: run.detail } : {}), at: run.started_at, href: serviceHref(svc) });
    }
  }
  return events.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, limit);
}

/** One environment of one project, as a cell of the matrix. */
export type MatrixCell =
  | {
      kind: "answered";
      view: StatusView;
      /** What its applications serve ("v2", "web v2, worker v1"), at most two of them; null when nothing does. */
      version: string | null;
      /** How many more applications serve a version than `version` names. */
      moreVersions: number;
      /** Its other services in a few words ("1 database · 3 jobs"); null when it has none. */
      others: string | null;
      /** When what serves last changed (ISO); null when unknown. */
      at: string | null;
      /** Why it is not fine, in one line ("Down: connection refused"); null when it is fine. */
      cause: string | null;
    }
  | {
      kind: "silent";
      /** The server that does not answer and when it last did (ms), null if never. */
      server: string;
      lastSeen: number | null;
    };

export interface HomeRow {
  name: string;
  /** Where the name goes: the project's one service, or the project. */
  href: string;
  servers: string[];
  /** By environment name; absent where the project has no such environment. */
  cells: Record<string, MatrixCell>;
  previews: number;
  previewsHref: string;
  /** Something in the row is not fine: it sorts first. */
  problem: boolean;
}

export interface HomeMatrix {
  /** The declared environments that exist in any project: production, staging, then the others by name. */
  columns: string[];
  rows: HomeRow[];
}

const rankOf = (n: string): number => (n === DEFAULT_ENVIRONMENT ? 0 : n === "staging" ? 1 : 2);

const stamp = (d: DeploymentSummary): string => d.finished_at ?? d.started_at ?? d.created_at;

/** When what serves in the environment last changed: the newest of its services' own stamp, else of their latest deployment. */
function changedAt(services: readonly ServiceView[]): string | null {
  const times = services.map((s) => s.updated_at ?? (s.last_deployment ? stamp(s.last_deployment) : undefined)).filter((t): t is string => t !== undefined);
  return times.sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;
}

const NOT_FINE = new Set(["down", "degraded", "blocked", "stale"]);

/** The one line that says why an environment is not fine: its state, then the agent's reason or the failed deployment. */
function causeOf(e: ProjectEnvironment, view: StatusView & { warning?: string }, now: number): string | null {
  if (view.warning) return view.warning[0].toUpperCase() + view.warning.slice(1);
  if (!NOT_FINE.has(e.state)) return null;
  const sick = e.services.filter((s) => s.state === e.state);
  const reason = sick.find((s) => s.state_reason)?.state_reason;
  const failed = e.services.map((s) => s.last_deployment).find((d): d is DeploymentSummary => d !== undefined && failureIsCurrent(d, now) && d.error !== undefined);
  const why = reason ?? failed?.error;
  const where = e.services.length > 1 && sick.length === 1 ? `${sick[0].service}: ` : "";
  return why ? `${view.label}: ${where}${firstLine(why, 120)}` : sick.length > 0 && e.services.length > 1 ? `${view.label}: ${sick.map((s) => s.service).join(", ")}` : view.label;
}

/** The worst environment of that name wins when several servers run one. */
const BADNESS = ["down", "degraded", "blocked", "stale", "unknown", "live", "stopped"];

function cellOf(e: ProjectEnvironment, silent: ReadonlyMap<string, number | null>, now: number): MatrixCell {
  if (silent.has(e.server.id)) return { kind: "silent", server: e.server.name, lastSeen: silent.get(e.server.id) ?? null };
  const view = environmentState(e, now);
  return { kind: "answered", view, ...servedSummary(e), at: changedAt(e.services), cause: causeOf(e, view, now) };
}

/** The kinds a version is worth showing for on the overview: what visitors get. A job's or a database's is a timestamp. */
const APPLICATION_KINDS = new Set(["container", "static", "files"]);
const SHOWN_VERSIONS = 2;

/**
 * What an environment serves, short enough for a card of the overview whatever the number of its services: the versions of
 * its applications (two at most, the rest counted), and its other services by kind. An environment of jobs only shows theirs.
 */
function servedSummary(e: ProjectEnvironment): { version: string | null; moreVersions: number; others: string | null } {
  const apps = e.services.filter((s) => APPLICATION_KINDS.has(s.kind));
  const rest = e.services.filter((s) => !APPLICATION_KINDS.has(s.kind));
  if (apps.length === 0) return { version: servingVersion(e), moreVersions: 0, others: null };
  const shown = servingVersion({ ...e, services: apps.slice(0, SHOWN_VERSIONS) });
  const counts = new Map<string, number>();
  for (const s of rest) counts.set(s.kind, (counts.get(s.kind) ?? 0) + 1);
  const others = [...counts].map(([kind, n]) => `${n} ${n === 1 ? kind : `${kind}s`}`).join(" · ");
  return { version: shown, moreVersions: Math.max(0, apps.filter((s) => s.version !== undefined).length - SHOWN_VERSIONS), others: others || null };
}

const problemCell = (c: MatrixCell): boolean => c.kind === "silent" || c.cause !== null;

/** The environment that speaks for a project on its tile: one that is not fine, else production, else any it has. */
export function mainCell(row: Pick<HomeRow, "cells">): MatrixCell | undefined {
  const cells = Object.entries(row.cells).sort(([a], [b]) => rankOf(a) - rankOf(b)).map(([, c]) => c);
  return cells.find((c) => c.kind === "answered" && c.cause !== null) ?? cells.find(problemCell) ?? cells[0];
}

/** The projects x environments matrix: rows with a problem first, then by name. Previews are one count per project, not columns. */
export function homeMatrix(snapshots: readonly Pick<ServerSnapshot, "server" | "reach" | "lastSeen" | "projects">[], now: number): HomeMatrix {
  const silent = new Map(snapshots.filter((s) => s.reach === "down").map((s) => [s.server.id, s.lastSeen]));
  const projects: FleetProject[] = groupProjects(snapshots);
  const columns = new Set<string>();
  const rows = projects.map((p): HomeRow => {
    const cells: Record<string, MatrixCell> = {};
    const badness: Record<string, number> = {};
    for (const e of p.environments) {
      if (e.env.kind === "instance") continue;
      columns.add(e.env.name);
      // The environment of that name on several servers: the one that does not answer, else the worst, stands for it.
      const rank = silent.has(e.server.id) ? -1 : BADNESS.indexOf(e.state);
      if (cells[e.env.name] !== undefined && rank >= badness[e.env.name]) continue;
      cells[e.env.name] = cellOf(e, silent, now);
      badness[e.env.name] = rank;
    }
    return {
      name: p.name,
      href: projectEntryHref(p),
      servers: p.placements.map((pl) => pl.server.name),
      cells,
      previews: p.environments.filter((e) => e.env.kind === "instance").length,
      previewsHref: environmentsHref(p.name),
      problem: Object.values(cells).some(problemCell),
    };
  });
  rows.sort((a, b) => Number(b.problem) - Number(a.problem) || a.name.localeCompare(b.name));
  return { columns: [...columns].sort((a, b) => rankOf(a) - rankOf(b) || a.localeCompare(b)), rows };
}
