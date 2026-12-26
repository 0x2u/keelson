import type { DeploymentSummary, Environment, ProjectView, ServiceState, ServiceView } from "@/contract/types";
import { failureIsCurrent } from "@/lib/attention-core";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { SERVICE_STATES, type StatusView } from "@/lib/status-core";

// A project is what the operator ships ("shop"); an environment is one running copy of it ("production", "staging", a
// preview "pr-42"), on a server; a service is one thing in an environment ("web", "worker", "db"). The agent says all of it
// (ProjectView): the grouping here only joins what several servers say about the same project name, and decides how it is
// ordered and summarised. No label is read, no name is guessed.

export const DEFAULT_ENVIRONMENT = "production";

export interface ServerRef {
  id: string;
  name: string;
}

/** One server's copy of a project. */
export interface Placement {
  server: ServerRef;
  project: ProjectView;
}

/** One environment of a project, where it runs, with its services. */
export interface ProjectEnvironment {
  server: ServerRef;
  env: Environment;
  services: ServiceView[];
  /** The worst state among its services (the environment's own when it has none yet). */
  state: ServiceState;
}

export interface FleetProject {
  name: string;
  enabled: boolean;
  /** The repository the project is built from, when one of its files says so. */
  repo?: string;
  placements: Placement[];
  /** production first, then staging, the other declared ones by name, then previews. */
  environments: ProjectEnvironment[];
  /** The worst state over all its environments. */
  state: ServiceState;
  /** Services that must be deployed again (a secret or a connection changed). */
  stale: number;
  /** Problems the agents found in the project's file. */
  issues: number;
}

/** How bad each state is, for "the worst of": a stopped service is the least of it (it is meant to be so). */
const BADNESS: Record<ServiceState, number> = { down: 6, degraded: 5, blocked: 4, stale: 3, unknown: 2, live: 1, stopped: 0 };

/** The worst of some states; `unknown` when there is none: nothing known is not "fine". */
export function worstState(states: readonly ServiceState[]): ServiceState {
  return states.reduce<ServiceState | undefined>((w, s) => (w === undefined || BADNESS[s] > BADNESS[w] ? s : w), undefined) ?? "unknown";
}

/** production first, then staging, then the others by name: the order people read them in. Previews come after the declared ones. */
function byEnvironment(a: Environment, b: Environment): number {
  const rank = (e: Environment): number => (e.kind === "instance" ? 3 : e.name === DEFAULT_ENVIRONMENT ? 0 : e.name === "staging" ? 1 : 2);
  return rank(a) - rank(b) || a.name.localeCompare(b.name);
}

/** The environments of a project as one server says them, each with the services that run in it. */
function environmentsOf(p: Placement): ProjectEnvironment[] {
  return [...p.project.environments]
    .sort(byEnvironment)
    .map((env) => {
      const services = p.project.services.filter((s) => s.env === env.name);
      return { server: p.server, env, services, state: services.length > 0 ? worstState(services.map((s) => s.state)) : env.state };
    });
}

/** Whether a server's copy of an environment says it runs on another server (its `server:` names someone else). */
export function runsElsewhere(env: Environment, holder: ServerRef): boolean {
  return env.server !== undefined && env.server !== "" && env.server !== holder.name && env.server !== holder.id;
}

/**
 * Joins the projects of every server by name. A server that did not answer contributes what it last said (its snapshot
 * keeps it). Every server that holds a project lists every environment of its file; the copy of one that runs on another
 * server has no service and the state `unknown`, so it is dropped when the server it names lists the environment too
 * (else it stays: it is all that is known). The same file on several servers says the same issues: each file counts once.
 */
export function groupProjects(snapshots: readonly Pick<ServerSnapshot, "server" | "projects">[]): FleetProject[] {
  const byName = new Map<string, Placement[]>();
  for (const s of snapshots) {
    for (const project of s.projects) {
      const list = byName.get(project.name) ?? [];
      list.push({ server: { id: s.server.id, name: s.server.name }, project });
      byName.set(project.name, list);
    }
  }
  return [...byName.entries()]
    .map(([name, placements]): FleetProject => {
      const all = placements.flatMap(environmentsOf).sort((a, b) => byEnvironment(a.env, b.env) || a.server.name.localeCompare(b.server.name));
      const elsewhere = (e: ProjectEnvironment) => runsElsewhere(e.env, e.server);
      const environments = placements.length < 2 ? all : all.filter((e) => !elsewhere(e) || !all.some((o) => o !== e && o.env.name === e.env.name && !elsewhere(o)));
      const files = new Map(placements.map((p, i) => [p.project.hash || `#${i}`, p.project.issues.length]));
      return {
        name,
        enabled: placements.some((p) => p.project.enabled),
        repo: placements.find((p) => p.project.source?.repo)?.project.source?.repo,
        placements,
        environments,
        state: worstState(environments.filter((e) => e.env.enabled).map((e) => e.state)),
        stale: placements.reduce((n, p) => n + p.project.services.filter((s) => s.stale.length > 0).length, 0),
        issues: [...files.values()].reduce((n, k) => n + k, 0),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** A project of a project list that has one service opens on that service (spec §4). */
export function soleService(p: FleetProject): ServiceView | null {
  const all = p.environments.flatMap((e) => e.services);
  const names = new Set(all.map((s) => s.service));
  return names.size === 1 ? all[0] : null;
}

/** How many services there are, the jobs told apart: "3 services, 1 job". */
export function countServices(services: readonly Pick<ServiceView, "kind">[]): string {
  const jobs = services.filter((s) => s.kind === "job").length;
  const up = services.length - jobs;
  const said = [...(up > 0 || jobs === 0 ? [`${up} service${up === 1 ? "" : "s"}`] : []), ...(jobs > 0 ? [`${jobs} job${jobs === 1 ? "" : "s"}`] : [])];
  return said.join(", ");
}

/** The services of every environment of a project, one per service name and environment. */
export const projectServices = (p: FleetProject): ServiceView[] => p.environments.flatMap((e) => e.services);

/**
 * Where an environment stands, in one word (the table is SERVICE_STATES in lib/status-core). The agent's state is the
 * truth; one thing is added to it: a live environment whose latest deployment failed or was rolled back recently keeps
 * "Live" and warns. A failure from long ago does not colour an environment that serves fine (`failureIsCurrent`).
 */
export interface EnvironmentState extends StatusView {
  state: ServiceState;
  /** What to say next to the badge when it warns. */
  warning?: string;
}

export function environmentState(e: ProjectEnvironment, now: number = Date.now()): EnvironmentState {
  const view = SERVICE_STATES[e.state];
  const failed = e.state === "live" ? e.services.map((s) => s.last_deployment).find((d): d is DeploymentSummary => d !== undefined && failureIsCurrent(d, now)) : undefined;
  if (!failed) return { ...view, state: e.state };
  return { tone: "warning", label: view.label, state: e.state, warning: `last deployment ${failed.status === "failed" ? "failed" : "was rolled back"}` };
}

/** What an environment serves, as a person names it: the version of its services (one, or "web v2, worker v1"). */
export function servingVersion(e: ProjectEnvironment): string | null {
  const versions = e.services.filter((s) => s.version !== undefined).map((s) => ({ name: s.service, version: s.version as string }));
  if (versions.length === 0) return null;
  if (new Set(versions.map((v) => v.version)).size === 1) return versions[0].version;
  return versions.map((v) => `${v.name} ${v.version}`).join(", ");
}

/** The next scheduled run among the jobs of an environment, if any. */
export function nextJob(services: readonly ServiceView[]): { service: string; at: string } | null {
  let best: { service: string; at: string } | null = null;
  for (const s of services) {
    const at = s.job && !s.job.paused ? s.job.next_run : undefined;
    if (at && (best === null || at < best.at)) best = { service: s.service, at };
  }
  return best;
}

// --- Which version is where ---------------------------------------------------------------------------------------------

export interface VersionCell {
  server: ServerRef;
  version?: string;
  state: ServiceState;
  deploymentId?: string;
}

export interface VersionRow {
  project: string;
  service: string;
  /** By environment name. */
  cells: Record<string, VersionCell>;
  /** The cell of production and the one of the next environment (staging, else the first other) run different versions. */
  differs: boolean;
}

export interface VersionMatrix {
  /** Declared environments, production first; previews are listed apart. */
  envs: string[];
  rows: VersionRow[];
}

/** Project × environment: which version runs where, and where production and staging have drifted apart. Previews are not columns. */
export function versionMatrix(projects: readonly FleetProject[]): VersionMatrix {
  const envNames = new Set<string>();
  const rows: VersionRow[] = [];
  for (const p of projects) {
    const byService = new Map<string, Record<string, VersionCell>>();
    for (const e of p.environments) {
      if (e.env.kind === "instance") continue;
      envNames.add(e.env.name);
      for (const s of e.services) {
        const cells = byService.get(s.service) ?? {};
        cells[e.env.name] = { server: e.server, version: s.version, state: s.state, ...(s.last_deployment ? { deploymentId: s.last_deployment.id } : {}) };
        byService.set(s.service, cells);
      }
    }
    for (const [service, cells] of [...byService.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const names = Object.keys(cells).sort((a, b) => byEnvironment({ name: a, kind: "declared" } as Environment, { name: b, kind: "declared" } as Environment));
      const production = cells[DEFAULT_ENVIRONMENT];
      const next = names.find((n) => n !== DEFAULT_ENVIRONMENT);
      const differs = production !== undefined && next !== undefined && cells[next].version !== production.version;
      rows.push({ project: p.name, service, cells, differs });
    }
  }
  const envs = [...envNames].sort((a, b) => byEnvironment({ name: a, kind: "declared" } as Environment, { name: b, kind: "declared" } as Environment));
  return { envs, rows };
}

/** The previews (environments generated from a template) of every project, soonest expiry first; those without an expiry last. */
export function previewsOf(projects: readonly FleetProject[]): { project: string; env: ProjectEnvironment }[] {
  return projects
    .flatMap((p) => p.environments.filter((e) => e.env.kind === "instance").map((env) => ({ project: p.name, env })))
    .sort((a, b) => (a.env.env.expires_at ?? "\uffff").localeCompare(b.env.env.expires_at ?? "\uffff") || a.project.localeCompare(b.project));
}

// --- Promotion -----------------------------------------------------------------------------------------------------------

export type Promotion = { ok: true; services: { service: string; from?: string; to?: string }[] } | { ok: false; reason: string };

/**
 * What promoting one environment to another would do: for each service that runs in the source, the version it has there
 * and the one it has in the target. The agent deploys exactly what serves in the source, with no rebuild; services that
 * already run the same version are left out, and nothing to do is said so.
 */
export function planPromotion(from: ProjectEnvironment, to: ProjectEnvironment): Promotion {
  if (from.env.name === to.env.name && from.server.id === to.server.id) return { ok: false, reason: "An environment cannot be promoted to itself." };
  if (from.env.kind === "template") return { ok: false, reason: "A template has nothing running: promote an environment that serves." };
  const running = from.services.filter((s) => s.version !== undefined && s.enabled);
  if (running.length === 0) return { ok: false, reason: `Nothing serves in ${from.env.name} yet.` };
  const services = running
    .map((s) => ({ service: s.service, from: s.version, to: to.services.find((t) => t.service === s.service)?.version }))
    .filter((s) => s.from !== s.to);
  if (services.length === 0) return { ok: false, reason: `${to.env.name} already runs what ${from.env.name} runs.` };
  return { ok: true, services };
}
