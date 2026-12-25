import type { ConnectionView, DeploymentSummary, Environment, HostHealth, Observed, ProjectView, ProxyView, Ref, ServerEvent, ServerInfo, ServiceView, System, TypedServerEvent } from "@/contract/types";
import type { Reach } from "@/lib/status-core";

// What the dashboard knows about each server, and how one event of the server's stream changes it. Pure: lib/fleet-cache.ts
// does the loading and the subscribing; this file decides what an event patches and what it forces to be read again.

/** How many recent deployments a snapshot keeps, newest first: the lists of the pages are served from them. */
export const DEPLOYMENTS_KEPT = 50;

/** What the dashboard's own database says about a server. */
export interface ServerMeta {
  id: string;
  name: string;
  url: string;
  transport: "direct" | "relay";
  /** A machine that connects out can be a build machine only (serves false): its absence is not an incident. */
  serves: boolean;
  canDeploy: boolean;
  /** When the client certificate the dashboard presents to this server ends (milliseconds); absent without one. */
  clientCertExpires?: number;
}

/** Everything one server says, as the pages read it. */
export interface ServerSnapshot {
  server: ServerMeta;
  reach: Reach;
  /** Why the agent does not answer; absent while it does. */
  error?: string;
  info?: ServerInfo;
  system?: System;
  /** What the agent can see of the machine's own condition (updates, restart, SSH, firewall); absent on an agent that does not say. */
  health?: HostHealth;
  /** The projects with their services, environments and routes: the services of the server are the union of theirs. */
  projects: ProjectView[];
  /** The latest deployments of the server, newest first. */
  deployments: DeploymentSummary[];
  proxy?: ProxyView;
  observed: Observed[];
  connections: ConnectionView[];
  /** The sequence number of the last event applied: the stream resumes after it. */
  lastEventSeq: number;
  /** When the agent last answered, in milliseconds; null if never. */
  lastSeen: number | null;
}

export function emptySnapshot(server: ServerMeta, lastSeen: number | null = null): ServerSnapshot {
  return { server, reach: "loading", projects: [], deployments: [], observed: [], connections: [], lastEventSeq: 0, lastSeen };
}

/** A part of a snapshot, as the browser's stream names what changed. */
export type Slice = "status" | "info" | "system" | "projects" | "services" | "deployments" | "proxy" | "observed" | "connections";

/** What an event forces to be read again, because the event does not carry enough to patch it. */
export type Refresh =
  | { kind: "all" }
  | { kind: "project"; project: string }
  | { kind: "projects" }
  | { kind: "info" }
  | { kind: "system" }
  | { kind: "proxy" }
  | { kind: "connections" }
  | { kind: "observed" };

export interface Applied {
  snapshot: ServerSnapshot;
  refresh: Refresh[];
  /** What changed in the snapshot; the browser hears these. */
  changed: Slice[];
}

/** The same deployment replaced or inserted, the list kept newest first and bounded. */
export function upsertDeployment(list: DeploymentSummary[], d: DeploymentSummary): DeploymentSummary[] {
  const next = list.filter((x) => x.id !== d.id);
  next.push(d);
  next.sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : a.id < b.id ? 1 : -1));
  return next.slice(0, DEPLOYMENTS_KEPT);
}

const sameRef = (a: Ref, b: Ref) => a.project === b.project && a.service === b.service && a.env === b.env;

/** Replaces the services that `pick` selects in every project; returns the same projects when nothing matched. */
function patchServices(projects: ProjectView[], pick: (s: ServiceView) => boolean, patch: (s: ServiceView) => ServiceView): { projects: ProjectView[]; hit: boolean } {
  let hit = false;
  const next = projects.map((p) => {
    if (!p.services.some(pick)) return p;
    hit = true;
    return { ...p, services: p.services.map((s) => (pick(s) ? patch(s) : s)) };
  });
  return { projects: hit ? next : projects, hit };
}

/** The first project of the snapshot that has this name, for a patch of one of its environments. */
function patchProject(projects: ProjectView[], name: string, patch: (p: ProjectView) => ProjectView): ProjectView[] {
  return projects.map((p) => (p.name === name ? patch(p) : p));
}

/**
 * One event of the server's stream applied. A deployment event upserts the deployment and the service's last deployment; a
 * service state event sets the service's state and version; an environment event replaces the environment. What an event only
 * announces (a configuration, a secret, a connection changed) is returned as a `refresh`, to be read again.
 */
export function applyEvent(snapshot: ServerSnapshot, event: ServerEvent): Applied {
  const e = event as TypedServerEvent;
  const base: ServerSnapshot = { ...snapshot, lastEventSeq: Math.max(snapshot.lastEventSeq, e.seq) };
  const refresh: Refresh[] = [];
  const changed: Slice[] = [];
  let next = base;

  switch (e.type) {
    case "resync":
      return { snapshot: base, refresh: [{ kind: "all" }], changed: [] };

    case "deployment.created":
    case "deployment.updated":
    case "deployment.finished": {
      const d = e.data;
      next = { ...next, deployments: upsertDeployment(next.deployments, d) };
      changed.push("deployments");
      // The service's last deployment is the newest one it has: an older deployment finishing late does not replace it.
      const { projects, hit } = patchServices(
        next.projects,
        (s) => sameRef(s, d) && (s.last_deployment === undefined || s.last_deployment.id === d.id || s.last_deployment.created_at <= d.created_at),
        (s) => ({ ...s, last_deployment: d }),
      );
      if (hit) {
        next = { ...next, projects };
        changed.push("services");
      }
      // A deployment that starts or ends moves the build queue, and a finished one may have changed what serves.
      refresh.push({ kind: "system" });
      if (e.type === "deployment.finished") refresh.push({ kind: "project", project: d.project });
      break;
    }

    case "service.state": {
      const { projects, hit } = patchServices(
        next.projects,
        (s) => sameRef(s, e),
        (s) => ({
          ...s,
          state: e.data.state,
          ...(e.data.version === undefined ? {} : { version: e.data.version }),
          ...(e.data.version !== undefined && s.version !== undefined && s.version !== e.data.version ? { previous_version: s.version } : {}),
        }),
      );
      if (hit) {
        next = { ...next, projects };
        changed.push("services");
      } else {
        refresh.push({ kind: "project", project: e.project });
      }
      break;
    }

    case "environment.updated": {
      const env: Environment = e.data;
      const known = next.projects.some((p) => p.name === e.project);
      if (!known) {
        refresh.push({ kind: "projects" });
        break;
      }
      next = {
        ...next,
        projects: patchProject(next.projects, e.project, (p) => ({
          ...p,
          environments: p.environments.some((x) => x.name === env.name) ? p.environments.map((x) => (x.name === env.name ? env : x)) : [...p.environments, env],
        })),
      };
      changed.push("projects");
      // A preview is created with services of its own: their views come from the project.
      refresh.push({ kind: "project", project: e.project });
      break;
    }

    case "environment.removed":
      next = { ...next, projects: patchProject(next.projects, e.data.project, (p) => ({ ...p, environments: p.environments.filter((x) => x.name !== e.data.name), services: p.services.filter((s) => s.env !== e.data.name) })) };
      changed.push("projects");
      break;

    case "config.changed":
      // A project's file changed: its services, routes and environments are read again. The server's own file changes
      // the platform, the proxy and the connections the server declares.
      if (e.data.project) refresh.push({ kind: "project", project: e.data.project }, { kind: "observed" });
      else refresh.push({ kind: "info" }, { kind: "projects" }, { kind: "proxy" }, { kind: "connections" });
      break;

    case "secrets.changed":
      // A secret that changed makes the services that use it stale: only the project's view says which.
      if (e.project) refresh.push({ kind: "project", project: e.project });
      else refresh.push({ kind: "projects" });
      break;

    case "connection.changed":
      refresh.push({ kind: "connections" }, { kind: "projects" });
      break;

    case "job.run": {
      const { projects, hit } = patchServices(
        next.projects,
        (s) => sameRef(s, e) && s.job !== undefined,
        (s) => ({ ...s, job: s.job && { ...s.job, last_run: e.data } }),
      );
      if (hit) {
        next = { ...next, projects };
        changed.push("services");
      }
      break;
    }

    case "proxy.drift":
      next = next.proxy ? { ...next, proxy: { ...next.proxy, in_sync: e.data.in_sync } } : next;
      changed.push("proxy");
      refresh.push({ kind: "proxy" });
      break;
  }
  return { snapshot: next, refresh, changed };
}

/** The data of one read of the server, as `loadSnapshot` collects it. */
export interface Loaded {
  info: ServerInfo;
  system: System | undefined;
  health: HostHealth | undefined;
  projects: ProjectView[];
  deployments: DeploymentSummary[];
  proxy: ProxyView | undefined;
  observed: Observed[];
  connections: ConnectionView[];
}

/** The snapshot after a full load: the agent answered at `now`, and the stream resumes after the last event it had seen. */
export function loaded(snapshot: ServerSnapshot, data: Loaded, now: number): ServerSnapshot {
  return {
    ...snapshot,
    reach: "up",
    error: undefined,
    info: data.info,
    system: data.system,
    health: data.health,
    projects: data.projects,
    deployments: data.deployments.slice(0, DEPLOYMENTS_KEPT),
    proxy: data.proxy,
    observed: data.observed,
    connections: data.connections,
    // An event that already arrived is not undone by a load that started before it.
    lastEventSeq: Math.max(snapshot.lastEventSeq, data.info.last_event_seq),
    lastSeen: now,
  };
}

/** The agent did not answer: the data it last gave stays (a page shows it as stale), the reason is kept. */
export function down(snapshot: ServerSnapshot, error: string): ServerSnapshot {
  return { ...snapshot, reach: "down", error };
}

/** Every service of a snapshot, from its projects. */
export function servicesOf(snapshot: Pick<ServerSnapshot, "projects">): ServiceView[] {
  return snapshot.projects.flatMap((p) => p.services);
}

/** One slice of a snapshot replaced by a fresh read. */
export function withProject(snapshot: ServerSnapshot, view: ProjectView): ServerSnapshot {
  const known = snapshot.projects.some((p) => p.name === view.name);
  return { ...snapshot, projects: known ? snapshot.projects.map((p) => (p.name === view.name ? view : p)) : [...snapshot.projects, view].sort((a, b) => a.name.localeCompare(b.name)) };
}

/** A project that no longer exists on the server. */
export function withoutProject(snapshot: ServerSnapshot, name: string): ServerSnapshot {
  return { ...snapshot, projects: snapshot.projects.filter((p) => p.name !== name) };
}

/** What the browser hears when a snapshot changed: which server, and which parts. It then asks for what it shows. */
export interface FleetChange {
  serverId: string;
  slices: Slice[];
}

/** `fn` over every item with at most `limit` running at once, results in the order of the items. Rejects with the first failure. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  async function worker(): Promise<void> {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/**
 * Refreshes that wait for the same moment, merged: one read per kind however many events asked for it. Reading everything
 * covers every other request.
 */
export function mergeRefresh(pending: readonly Refresh[], more: readonly Refresh[]): Refresh[] {
  const merged = [...pending];
  for (const r of more) if (!merged.some((m) => refreshKey(m) === refreshKey(r))) merged.push(r);
  return merged.some((r) => r.kind === "all") ? [{ kind: "all" }] : merged;
}

const refreshKey = (r: Refresh): string => (r.kind === "project" ? `project:${r.project}` : r.kind);

/** One frame of the browser's stream: an event name and its JSON data. */
export function sseFrame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/** A comment line the browser ignores: it keeps a proxy from closing a stream that has nothing to say. */
export const SSE_KEEP_ALIVE = ": keep-alive\n\n";
