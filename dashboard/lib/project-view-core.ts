import type { ConnectionView, DeploymentSummary, Issue, Ref, RouteView, ServiceKind, ServiceState, ServiceView, UseView } from "@/contract/types";
import { projectHref, projectTabs, serviceHref, type ProjectTabId, type ProjectTabView } from "@/lib/nav-core";
import {
  DEFAULT_ENVIRONMENT,
  environmentState,
  projectServices,
  type EnvironmentState,
  type FleetProject,
  type Placement,
  type ProjectEnvironment,
} from "@/lib/projects-core";
import { deploymentStatus, serviceStatus, type StatusView } from "@/lib/status-core";

// What the project list and the project's tabs show, decided from what the agents say (ProjectView through the fleet cache).
// Pure: the pages and components only render these.

// --- The list -------------------------------------------------------------------------------------------------------------

/** One environment of a project as a pastille of the list. */
export interface EnvPill {
  name: string;
  kind: ProjectEnvironment["env"]["kind"];
  view: EnvironmentState;
}

export interface ProjectRow {
  name: string;
  /** Where a click goes: the one service of a project that has one, the project otherwise. */
  href: string;
  state: StatusView;
  /** Declared environments and templates; the previews are counted apart. */
  envs: EnvPill[];
  previews: number;
  services: number;
  /** Services that need a redeploy. */
  stale: number;
  /** Problems found in the project's files. */
  issues: number;
  repo?: string;
  servers: string[];
  /** The latest deployment of any of its services. */
  latest?: { id: string; service: string; env: string; view: StatusView; at: string };
}

/** The environment a project opens on: production when it has one, else the first. */
function mainEnvironment(p: FleetProject): ProjectEnvironment | undefined {
  return p.environments.find((e) => e.env.name === DEFAULT_ENVIRONMENT) ?? p.environments.find((e) => e.env.kind !== "template") ?? p.environments[0];
}

/**
 * Where a project opens (spec §4): a project with one service opens that service, in its main environment; any other opens
 * its page. The project page itself is always reachable (the breadcrumb, the tabs).
 */
export function projectEntryHref(p: FleetProject): string {
  const all = projectServices(p);
  const names = new Set(all.map((s) => s.service));
  if (names.size !== 1) return projectHref(p.name);
  const main = mainEnvironment(p);
  const service = main?.services[0] ?? all[0];
  return serviceHref(service);
}

const stamp = (d: DeploymentSummary): string => d.finished_at ?? d.started_at ?? d.created_at;

function latestDeployment(p: FleetProject): DeploymentSummary | undefined {
  return projectServices(p)
    .map((s) => s.last_deployment)
    .filter((d): d is DeploymentSummary => d !== undefined)
    .sort((a, b) => stamp(b).localeCompare(stamp(a)))[0];
}

export function projectRow(p: FleetProject, now: number): ProjectRow {
  const latest = latestDeployment(p);
  return {
    name: p.name,
    href: projectEntryHref(p),
    state: p.enabled ? serviceStatus(p.state) : { tone: "muted", label: "Disabled" },
    envs: p.environments.filter((e) => e.env.kind !== "instance").map((e) => ({ name: e.env.name, kind: e.env.kind, view: environmentState(e, now) })),
    previews: p.environments.filter((e) => e.env.kind === "instance").length,
    services: new Set(projectServices(p).map((s) => s.service)).size,
    stale: p.stale,
    issues: p.issues,
    ...(p.repo ? { repo: p.repo } : {}),
    servers: p.placements.map((pl) => pl.server.name),
    ...(latest ? { latest: { id: latest.id, service: latest.service, env: latest.env, view: deploymentStatus(latest.status, { waitingFor: latest.waiting_for, trigger: latest.trigger, version: latest.version }), at: stamp(latest) } } : {}),
  };
}

/** Every project, the ones that need a look first, then by name. */
export function projectRows(projects: readonly FleetProject[], now: number): ProjectRow[] {
  const rank = (r: ProjectRow): number => (r.state.tone === "danger" ? 0 : r.state.tone === "warning" || r.stale > 0 || r.issues > 0 ? 1 : 2);
  return projects.map((p) => projectRow(p, now)).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

// --- The project page ------------------------------------------------------------------------------------------------------

/**
 * The placement to show: the one on `serverId` when it is given and holds the project; otherwise the one that runs the most
 * of it. A server that only builds the project (`build.on`) holds its file and runs none of its services: opening there
 * would show an empty project.
 */
export function pickPlacement(p: FleetProject, serverId?: string): Placement {
  const asked = p.placements.find((pl) => pl.server.id === serverId);
  if (asked) return asked;
  return p.placements.reduce((best, pl) => (pl.project.services.length > best.project.services.length ? pl : best), p.placements[0]);
}

/** The services of a placement, one row per service name, one cell per declared environment. */
export interface ServiceRow {
  service: string;
  kind: ServiceKind;
  /** By environment name. */
  cells: Record<string, ServiceView>;
}

export function serviceRows(pl: Placement): ServiceRow[] {
  const rows = new Map<string, ServiceRow>();
  const declared = new Set(pl.project.environments.filter((e) => e.kind !== "instance").map((e) => e.name));
  for (const s of pl.project.services) {
    if (!declared.has(s.env)) continue;
    const row = rows.get(s.service) ?? { service: s.service, kind: s.kind, cells: {} };
    row.cells[s.env] = s;
    rows.set(s.service, row);
  }
  return [...rows.values()].sort((a, b) => a.service.localeCompare(b.service));
}

/** The declared environments of a placement in reading order, as the services matrix has them as columns. */
export function environmentColumns(pl: Placement): string[] {
  const names = pl.project.environments.filter((e) => e.kind === "declared").map((e) => e.name);
  const rank = (n: string): number => (n === DEFAULT_ENVIRONMENT ? 0 : n === "staging" ? 1 : 2);
  return names.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

/** What a route sends traffic to, in a few words. */
export function routeTarget(r: RouteView): string {
  if (r.redirect) return `${r.redirect.code} to ${r.redirect.to}`;
  if (r.upstream) return r.upstream;
  const paths = r.paths.length > 0 ? ` (${r.paths.length} path rule${r.paths.length === 1 ? "" : "s"})` : "";
  return r.to.length > 0 ? `${r.to.join(", ")}${paths}` : "nothing";
}

export type RouteKindLabel = "Redirect" | "Upstream" | "Service" | "Ordered files";

export function routeKind(r: RouteView): RouteKindLabel {
  if (r.redirect) return "Redirect";
  if (r.upstream) return "Upstream";
  return r.to.length > 1 ? "Ordered files" : "Service";
}

export interface ResourcesView {
  volumes: string[];
  databases: { service: string; env: string; engine: string; managed: boolean; ref: Ref; state: ServiceState }[];
  /** The secrets the project declares. */
  secrets: string[];
}

export function resourcesOf(pl: Placement): ResourcesView {
  return {
    volumes: [...pl.project.volumes].sort(),
    databases: pl.project.services
      .filter((s) => s.kind === "database" && s.database)
      .map((s) => ({ service: s.service, env: s.env, engine: s.database?.engine ?? "", managed: s.database?.managed ?? false, ref: { project: s.project, service: s.service, env: s.env }, state: s.state }))
      .sort((a, b) => a.service.localeCompare(b.service) || a.env.localeCompare(b.env)),
    secrets: [...pl.project.secrets].sort(),
  };
}

export type UseStatus = "ok" | "incomplete" | "undefined" | "absent" | "database";

export interface UsedConnection {
  /** "telegram/ops" for a connection, the service's name for a database. */
  name: string;
  kind: "connection" | "database";
  status: UseStatus;
  /** What is wrong, in words; empty when nothing is. */
  detail: string;
  /** The services that take it; empty when the project does (its notification channels). */
  by: string[];
}

function collectUses(entries: { use: UseView; by: string | null }[], connections: readonly ConnectionView[]): UsedConnection[] {
  const used = new Map<string, UsedConnection>();
  for (const { use, by } of entries) {
    const name = use.connection ?? use.database;
    if (name === undefined) continue;
    const known = used.get(name);
    if (known) {
      if (by !== null && !known.by.includes(by)) known.by.push(by);
      continue;
    }
    const kind = use.connection === undefined ? "database" : "connection";
    const held = kind === "connection" ? connections.find((c) => c.name === name) : undefined;
    let status: UseStatus = "database";
    let detail = "";
    if (kind === "connection") {
      if (!held) [status, detail] = ["absent", "this server does not hold it"];
      else if (!held.defined) [status, detail] = ["undefined", "its secrets are here but server.yaml does not declare it"];
      else if (held.missing.length > 0) [status, detail] = ["incomplete", `missing ${held.missing.join(", ")}`];
      else status = "ok";
    }
    used.set(name, { name, kind, status, detail, by: by === null ? [] : [by] });
  }
  return [...used.values()].sort((a, b) => a.name.localeCompare(b.name)).map((u) => ({ ...u, by: [...u.by].sort() }));
}

/** The connections and databases the project and its services use, with what this server holds of each. */
export function connectionsUsed(pl: Placement, connections: readonly ConnectionView[]): UsedConnection[] {
  return collectUses([...pl.project.uses.map((use) => ({ use, by: null })), ...pl.project.services.flatMap((s) => s.uses.map((use) => ({ use, by: s.service })))], connections);
}

/** The same for one service. */
export function serviceConnections(s: ServiceView, connections: readonly ConnectionView[]): UsedConnection[] {
  return collectUses(s.uses.map((use) => ({ use, by: s.service })), connections);
}

/** The tabs of a project with what each holds and which ones need a look. */
export function projectTabsOf(pl: Placement, connections: readonly ConnectionView[]): ProjectTabView[] {
  const p = pl.project;
  const used = connectionsUsed(pl, connections);
  const res = resourcesOf(pl);
  const counts: Partial<Record<ProjectTabId, number>> = {
    services: new Set(p.services.map((s) => s.service)).size,
    environments: p.environments.length,
    routes: p.routes.length,
    resources: res.volumes.length + res.databases.length + res.secrets.length,
    connections: used.length,
  };
  const attention: ProjectTabId[] = [];
  if (p.services.some((s) => s.state === "down" || s.state === "degraded" || s.state === "blocked" || s.stale.length > 0)) attention.push("services");
  if (used.some((u) => u.status === "absent" || u.status === "incomplete" || u.status === "undefined")) attention.push("connections");
  if (p.error || p.issues.some((i) => i.severity === "error")) attention.push("config");
  return projectTabs(p.name, counts, attention);
}

/** What the file of a project says is wrong, errors first. */
export function sortedIssues(issues: readonly Issue[]): Issue[] {
  const rank = (i: Issue): number => (i.severity === "error" ? 0 : 1);
  return [...issues].sort((a, b) => rank(a) - rank(b) || (a.line ?? 0) - (b.line ?? 0));
}

export interface PreviewTemplate {
  name: string;
  /** What generates its instances ("pull_request"). */
  per?: string;
  ttlSeconds?: number;
  max?: number;
  /** The services an instance gets: those of the environment the template copies. */
  services: { name: string; kind: ServiceKind }[];
}

/** The templates of the project, with the services a preview made from each would have. A preview holds no database or job of its own to deploy. */
export function previewTemplates(pl: Placement): PreviewTemplate[] {
  return pl.project.environments
    .filter((e) => e.kind === "template")
    .map((t) => {
      const source = t.from ?? DEFAULT_ENVIRONMENT;
      const services = pl.project.services.filter((s) => s.env === source && s.kind !== "database" && s.kind !== "job").map((s) => ({ name: s.service, kind: s.kind }));
      return { name: t.name, ...(t.per ? { per: t.per } : {}), ...(t.ttl_seconds ? { ttlSeconds: t.ttl_seconds } : {}), ...(t.max ? { max: t.max } : {}), services };
    });
}
