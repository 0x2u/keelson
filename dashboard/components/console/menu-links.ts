import type { LucideIcon } from "lucide-react";
import { hasMetrics, serviceTabHref } from "@/components/service/nav";
import { ICONS } from "@/components/ui/icons";
import { reachable, type Reach } from "@/lib/access-core";
import { refKey } from "@/lib/agent-core";
import type { Unit } from "@/lib/console-core";
import { versionOf } from "@/lib/image-ref-core";
import { activityHref, newProjectHref, projectTabHref, projectTabs, serverHref, serverTabHref, serverTabs, type ProjectTabId, type ServerTabId } from "@/lib/nav-core";
import type { ServerRow } from "@/lib/servers-view-core";

// Where the menus of the console lead, pure so that tests can hold it: what is set, and the pages of the thing. A page the
// account may not open is not offered.

export interface MenuLink {
  label: string;
  href: string;
  icon: LucideIcon;
}

export interface MenuLinks {
  /** What is changed: the pages where a setting is. */
  settings: MenuLink[];
  /** What is looked at. */
  pages: MenuLink[];
  /** What is worth copying, by what it is called. */
  copy: { label: string; value: string }[];
}

const allowed = (access: Reach, links: (MenuLink | false | undefined)[]): MenuLink[] => links.filter((l): l is MenuLink => Boolean(l) && reachable(access, (l as MenuLink).href));

/** A tab of a project, on the server whose copy of it is meant. */
const projectTab = (project: string, tab: ProjectTabId, server: string): string => `${projectTabHref(project, tab)}?server=${encodeURIComponent(server)}`;

export function unitLinks(u: Unit, access: Reach): MenuLinks {
  const { project, service } = u.ref;
  const version = u.version && !u.run ? versionOf(u.version) : undefined;
  return {
    settings: allowed(access, [
      { label: "Variables and secrets", href: serviceTabHref(u.ref, "configuration", u.serverId), icon: ICONS.secret },
      !u.run && { label: "Domains and routes", href: projectTab(project, "routes", u.serverId), icon: ICONS.route },
      u.run && { label: u.run.kind === "job" ? "Schedule" : "Backup schedule", href: projectTab(project, "services", u.serverId), icon: ICONS.job },
      { label: "Project file", href: projectTab(project, "config", u.serverId), icon: ICONS.config },
    ]),
    pages: allowed(access, [
      u.run ? { label: u.run.kind === "job" ? "Runs" : "Database and backups", href: u.run.href, icon: u.run.kind === "job" ? ICONS.job : ICONS.database } : { label: "Overview", href: serviceTabHref(u.ref, "overview", u.serverId), icon: ICONS.overview },
      u.kind === "container" && { label: "Logs", href: serviceTabHref(u.ref, "logs", u.serverId), icon: ICONS.logs },
      hasMetrics(u) && { label: "Metrics", href: serviceTabHref(u.ref, "metrics", u.serverId), icon: ICONS.cpu },
      { label: "Activity", href: activityHref({ project, service }), icon: ICONS.activity },
      { label: `Project ${project}`, href: projectTab(project, "services", u.serverId), icon: ICONS.project },
      { label: `Server ${u.serverName}`, href: serverHref(u.serverId), icon: ICONS.server },
    ]),
    copy: [{ label: "Name", value: refKey(u.ref) }, ...(u.hosts[0] ? [{ label: "Address", value: `https://${u.hosts[0]}` }] : []), ...(version ? [{ label: "Version", value: version }] : [])],
  };
}

/** The pages of a unit, for the line under its name in the panel: the parts of its own page first. */
export function unitPages(u: Unit, access: Reach): MenuLink[] {
  const configuration = { label: "Configuration", href: serviceTabHref(u.ref, "configuration", u.serverId), icon: ICONS.config };
  if (u.run?.kind === "backup") {
    return allowed(access, [
      { label: "Overview", href: u.run.href, icon: ICONS.overview },
      { label: "Backups", href: `${u.run.href}#backups`, icon: ICONS.backup },
      access.role === "admin" && u.run.engine !== "volume" && { label: "Data", href: `${u.run.href}#data`, icon: ICONS.database },
      configuration,
    ]);
  }
  if (u.run) return allowed(access, [{ label: "Runs", href: u.run.href, icon: ICONS.job }, configuration]);
  return allowed(access, [
    { label: "Overview", href: serviceTabHref(u.ref, "overview", u.serverId), icon: ICONS.overview },
    u.kind === "container" && { label: "Logs", href: serviceTabHref(u.ref, "logs", u.serverId), icon: ICONS.logs },
    hasMetrics(u) && { label: "Metrics", href: serviceTabHref(u.ref, "metrics", u.serverId), icon: ICONS.cpu },
    configuration,
  ]);
}

const SERVER_ICONS: Record<ServerTabId, LucideIcon> = {
  overview: ICONS.overview,
  containers: ICONS.container,
  images: ICONS.project,
  jobs: ICONS.job,
  databases: ICONS.database,
  proxy: ICONS.proxy,
  traffic: ICONS.activity,
  system: ICONS.cpu,
  observed: ICONS.service,
  config: ICONS.config,
  settings: ICONS.settings,
};
const SERVER_SETTINGS: Partial<Record<ServerTabId, string>> = { config: "Server file", settings: "Server settings" };

export function serverLinks(row: Pick<ServerRow, "id" | "name" | "machine" | "relay" | "url" | "updateAvailable">, access: Reach): MenuLinks {
  const tabs = serverTabs(row.id, row.machine);
  return {
    settings: allowed(access, [
      row.updateAvailable && { label: "Update the agent", href: `${serverHref(row.id)}/update`, icon: ICONS.promote },
      !row.machine && { label: "New project here", href: newProjectHref({ server: row.id }), icon: ICONS.project },
      !row.machine && { label: "Clean up the disk", href: serverTabHref(row.id, "images"), icon: ICONS.disk },
      ...tabs.filter((t) => SERVER_SETTINGS[t.id]).map((t) => ({ label: SERVER_SETTINGS[t.id] as string, href: t.href, icon: SERVER_ICONS[t.id] })),
    ]),
    pages: allowed(access, tabs.filter((t) => !SERVER_SETTINGS[t.id]).map((t) => ({ label: t.label, href: t.href, icon: SERVER_ICONS[t.id] }))),
    copy: [{ label: "Name", value: row.name }, ...(row.relay ? [] : [{ label: "Address", value: row.url }])],
  };
}

const PROJECT_ICONS: Record<ProjectTabId, LucideIcon> = {
  services: ICONS.services,
  environments: ICONS.environment,
  routes: ICONS.route,
  resources: ICONS.database,
  connections: ICONS.connection,
  config: ICONS.config,
  activity: ICONS.activity,
};
const PROJECT_SETTINGS: Partial<Record<ProjectTabId, string>> = { routes: "Domains and routes", connections: "Connections", config: "Project file" };

export function projectLinks(name: string, access: Reach): MenuLinks {
  const tabs = projectTabs(name);
  return {
    settings: allowed(access, tabs.filter((t) => PROJECT_SETTINGS[t.id]).map((t) => ({ label: PROJECT_SETTINGS[t.id] as string, href: t.href, icon: PROJECT_ICONS[t.id] }))),
    pages: allowed(access, tabs.filter((t) => !PROJECT_SETTINGS[t.id]).map((t) => ({ label: t.label, href: t.href, icon: PROJECT_ICONS[t.id] }))),
    copy: [{ label: "Name", value: name }],
  };
}
