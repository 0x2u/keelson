import type { ConnectionView, Ref, ServiceKind, ServiceView } from "@/contract/types";
import type { TabBadges } from "@/components/shell/scope";
import { shortRef } from "@/lib/format";
import { splitRef } from "@/lib/image-ref-core";
import { serviceHref, type ProjectTabId } from "@/lib/nav-core";
import { connectionsUsed, projectRows, projectTabsOf, type ProjectRow } from "@/lib/project-view-core";
import { runsElsewhere, type FleetProject, type Placement, type ServerRef } from "@/lib/projects-core";

// What the project pages decide on top of lib/project-view-core, pure so tests can hold it.

export interface ProjectCard extends ProjectRow {
  /** The server of each environment, by name, when the project spans several servers. */
  envServers: Record<string, string>;
  /** Lowercase text the search box matches: name, repository, servers, environments. */
  haystack: string;
}

/** The cards of the projects page: the rows of lib/project-view-core, needing a look first. */
export function projectCards(projects: readonly FleetProject[], now: number): ProjectCard[] {
  const byName = new Map(projects.map((p) => [p.name, p]));
  return projectRows(projects, now).map((r) => {
    const p = byName.get(r.name) as FleetProject;
    const envServers = p.placements.length > 1 ? Object.fromEntries(p.environments.map((e) => [e.env.name, e.server.name])) : {};
    return { ...r, envServers, haystack: [r.name, r.repo ?? "", ...r.servers, ...r.envs.map((e) => e.name)].join(" ").toLowerCase() };
  });
}

/** A version as the chip shows it: an image's tag or digest, else the version itself ("v2", "2026.11.3", a commit). */
export function chipOf(version: string): { tag?: string; digest?: string } {
  const { tag, digest } = splitRef(version);
  if (tag !== undefined || digest !== undefined) return { ...(tag !== undefined ? { tag } : {}), ...(digest !== undefined ? { digest } : {}) };
  return { tag: shortRef(version) };
}

/** When what a service runs last changed. */
export const changedAt = (s: ServiceView): string | undefined => s.updated_at ?? s.last_deployment?.finished_at ?? s.last_deployment?.started_at;

/** The environment a project page opens on for a service: production, else the first declared one that has it. */
export function mainCell(cells: Record<string, ServiceView>, columns: readonly string[]): ServiceView | undefined {
  for (const c of columns) if (cells[c]) return cells[c];
  return Object.values(cells)[0];
}

/** Where an environment the page's server lists without running it does run: the server that holds that copy, if any. */
export function elsewhereServer(project: FleetProject, placement: Placement, env: string): ServerRef | undefined {
  const declared = placement.project.environments.find((e) => e.name === env);
  if (!declared || !runsElsewhere(declared, placement.server)) return undefined;
  const holder = project.placements.find((p) => p.server.name === declared.server || p.server.id === declared.server);
  return holder?.server ?? { id: "", name: declared.server as string };
}

/** A service kind in words. */
export const KIND_LABEL: Record<ServiceKind, string> = { container: "Container", database: "Database", job: "Job", static: "Static site", files: "Files" };

/** The counts and dots of the header's project tabs: a dot is red when something is down, absent or refused, amber otherwise. */
export function tabBadges(placement: Placement, connections: readonly ConnectionView[]): TabBadges {
  const tabs = projectTabsOf(placement, connections);
  const p = placement.project;
  const danger: Partial<Record<ProjectTabId, boolean>> = {
    services: p.services.some((s) => s.state === "down"),
    connections: connectionsUsed(placement, connections).some((u) => u.status === "absent"),
    config: Boolean(p.error),
  };
  const counts: TabBadges["counts"] = {};
  const attention: TabBadges["attention"] = {};
  for (const t of tabs) {
    if (t.count !== undefined) counts[t.id] = t.count;
    if (t.attention) attention[t.id] = danger[t.id] ? "danger" : "warning";
  }
  return { counts, attention };
}

/** The address of a service's page, keeping the server whose copy is shown when several hold the project. */
export function serviceLink(s: Ref, project: FleetProject, serverId: string): string {
  return project.placements.length > 1 ? `${serviceHref(s)}&server=${encodeURIComponent(serverId)}` : serviceHref(s);
}
