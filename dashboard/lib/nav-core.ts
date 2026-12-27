import type { Ref } from "@/contract/types";

// Where things are: the scopes of the header (the fleet, a project, a server) and their tabs, the addresses of the pages,
// and the breadcrumbs. Pure: components and pages only render what this decides.

/** One step of a breadcrumb: a link, or the current place (no href). */
export interface Crumb {
  label: string;
  href?: string;
}

export interface NavEntry {
  href: string;
  label: string;
}

/** The tabs of the fleet scope (the header's second row on every page that is not a project's or a server's), in order. */
export const FLEET_TABS: NavEntry[] = [
  { href: "/", label: "Console" },
  { href: "/projects", label: "Projects" },
  { href: "/servers", label: "Servers" },
  { href: "/environments", label: "Environments" },
  { href: "/monitoring", label: "Monitoring" },
  { href: "/activity", label: "Activity" },
  { href: "/delivery", label: "Delivery" },
  { href: "/settings", label: "Settings" },
];

const enc = encodeURIComponent;

export const projectHref = (name: string): string => `/projects/${enc(name)}`;
export const serverHref = (id: string): string => `/servers/${enc(id)}`;
/** A deployment's page; `serverId` says which server holds it (a deployment on a builder is not on the server that runs the service). */
export const deploymentHref = (id: string, serverId?: string): string => `/deployments/${enc(id)}${serverId === undefined ? "" : `?server=${enc(serverId)}`}`;

/** A service in an environment. The environment is a query: the same service has one page per environment. */
export const serviceHref = (r: Ref): string => `${projectHref(r.project)}/services/${enc(r.service)}?env=${enc(r.env)}`;

/** The table of what runs where, optionally narrowed to one project. */
export const environmentsHref = (project?: string): string => (project === undefined ? "/environments" : `/environments?project=${enc(project)}`);

/** The Activity feed filtered by what it can be filtered by: a server, a project, a service, a kind, a person. Nothing set is the whole feed. */
export function activityHref(filter: { server?: string; project?: string; service?: string; kind?: string; actor?: string } = {}): string {
  const params = new URLSearchParams();
  for (const key of ["server", "project", "service", "kind", "actor"] as const) {
    const value = filter[key];
    if (value) params.set(key, value);
  }
  const text = params.toString();
  return text === "" ? "/activity" : `/activity?${text}`;
}

/** The address of "New project", with the repository and the server it was opened for. */
export function newProjectHref(query: Record<string, string | string[] | undefined> = {}): string {
  const params = new URLSearchParams();
  for (const key of ["server", "repo"] as const) {
    const raw = query[key];
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (typeof value === "string" && value !== "") params.set(key, value);
  }
  const text = params.toString();
  return text === "" ? "/projects/new" : `/projects/new?${text}`;
}

const within = (pathname: string, base: string): boolean => pathname === base || pathname.startsWith(`${base}/`);

/** The project a path is on (`/projects/shop/services/web` gives "shop"); null for the list and "new". */
export function activeProjectName(pathname: string): string | null {
  const m = /^\/projects\/([^/]+)/.exec(pathname);
  if (!m || m[1] === "new") return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return null;
  }
}

/** The server whose pages this path belongs to; "new" is the enrolment page, not a server. */
export function activeServerId(pathname: string): string | null {
  const m = /^\/servers\/([^/]+)/.exec(pathname);
  if (!m || m[1] === "new") return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return null;
  }
}

/** What the header is about: the whole fleet, one project, or one server. */
export type Scope = { kind: "fleet" } | { kind: "project"; project: string } | { kind: "server"; server: string };

/**
 * The scope of a path. A page about a project's thing whose address does not say the project (a deployment) passes
 * `owner`, the project it belongs to.
 */
export function scopeOf(pathname: string, owner: string | null = null): Scope {
  const project = activeProjectName(pathname) ?? owner;
  if (project !== null) return { kind: "project", project };
  const server = activeServerId(pathname);
  if (server !== null) return { kind: "server", server };
  return { kind: "fleet" };
}

/** The fleet tab a path is on: the most specific one; "/" lights only itself, a deployment lights Projects. */
export function activeFleetTab(pathname: string): string | null {
  let best: string | null = null;
  for (const { href } of FLEET_TABS) {
    const hit = href === "/" ? pathname === "/" : within(pathname, href) || (href === "/projects" && within(pathname, "/deployments"));
    if (hit && (best === null || href.length > best.length)) best = href;
  }
  return best;
}

// --- Tabs of a project ---------------------------------------------------------------------------------------------------

/** There is no Pipelines tab: what a pipeline was is the recipe of a service (its steps and triggers). */
export type ProjectTabId = "services" | "environments" | "routes" | "resources" | "connections" | "config" | "activity";

export interface ProjectTabView {
  id: ProjectTabId;
  label: string;
  href: string;
  /** How many things the tab holds; absent when unknown or when a count means nothing. */
  count?: number;
  /** A dot: something on this tab needs a look. */
  attention: boolean;
  /** The heading the sidebar puts it under; the first pages have none. */
  group?: string;
}

const PROJECT_TABS: { id: ProjectTabId; label: string; group?: string }[] = [
  { id: "services", label: "Services" },
  { id: "environments", label: "Environments" },
  { id: "activity", label: "Activity" },
  { id: "routes", label: "Routes", group: "Setup" },
  { id: "resources", label: "Resources", group: "Setup" },
  { id: "connections", label: "Connections", group: "Setup" },
  { id: "config", label: "Configuration", group: "Setup" },
];

/** The address of a tab of a project: Services is the project's own address. */
export const projectTabHref = (project: string, tab: ProjectTabId): string => (tab === "services" ? projectHref(project) : `${projectHref(project)}/${tab}`);

/** The tab bar of a project. Counts and dots only where the caller knows them. */
export function projectTabs(project: string, counts: Partial<Record<ProjectTabId, number>> = {}, attention: readonly ProjectTabId[] = []): ProjectTabView[] {
  return PROJECT_TABS.map(({ id, label, group }) => ({ id, label, href: projectTabHref(project, id), ...(counts[id] === undefined ? {} : { count: counts[id] }), attention: attention.includes(id), ...(group ? { group } : {}) }));
}

/** The tab a path of this project is on; any other path under the project (a service, a deployment) belongs to Services. */
export function activeProjectTab(pathname: string, project: string): ProjectTabId {
  for (const { id } of PROJECT_TABS) if (id !== "services" && within(pathname, projectTabHref(project, id))) return id;
  return "services";
}

// --- Tabs of a server ----------------------------------------------------------------------------------------------------

export type ServerTabId = "overview" | "containers" | "images" | "jobs" | "databases" | "proxy" | "traffic" | "system" | "observed" | "config" | "settings";

const SERVER_TABS: { id: ServerTabId; label: string; group?: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "containers", label: "Services" },
  { id: "jobs", label: "Jobs" },
  { id: "databases", label: "Databases" },
  { id: "images", label: "Images" },
  { id: "traffic", label: "Traffic", group: "Network" },
  { id: "proxy", label: "Proxy", group: "Network" },
  { id: "system", label: "System", group: "Machine" },
  { id: "observed", label: "Observed", group: "Machine" },
  { id: "config", label: "Configuration", group: "Machine" },
  { id: "settings", label: "Settings", group: "Machine" },
];

/** The tabs a machine that only builds has: it serves nothing, so it has no containers of projects, proxy, jobs or databases to show. */
const MACHINE_TABS: readonly ServerTabId[] = ["overview", "system", "settings"];

export const serverTabHref = (id: string, tab: ServerTabId): string => (tab === "overview" ? serverHref(id) : `${serverHref(id)}/${tab}`);

/** The tabs of a server, in order, with the heading each is under. A machine has too few to group. */
export function serverTabs(id: string, machine = false): { id: ServerTabId; label: string; href: string; group?: string }[] {
  return SERVER_TABS.filter((t) => !machine || MACHINE_TABS.includes(t.id)).map(({ id: tab, label, group }) => ({ id: tab, label, href: serverTabHref(id, tab), ...(group && !machine ? { group } : {}) }));
}

/** The tab a path of this server is on. */
export function activeServerTab(pathname: string, serverId: string): ServerTabId {
  for (const { id } of SERVER_TABS) if (id !== "overview" && within(pathname, serverTabHref(serverId, id))) return id;
  return "overview";
}

// --- The sidebar's lists --------------------------------------------------------------------------------------------------

/** How many things a list of the sidebar shows before it points at the page that has them all. */
export const SIDEBAR_ITEMS = 8;

/** What a list of the sidebar shows: the first ones, and always the one that is open, in its place. */
export function sidebarItems<T extends { key: string }>(items: readonly T[], open: string | null): { shown: T[]; hidden: number } {
  const shown = items.filter((item, i) => i < SIDEBAR_ITEMS || item.key === open);
  return { shown, hidden: items.length - shown.length };
}

// --- Breadcrumbs ---------------------------------------------------------------------------------------------------------

/** The breadcrumb of a page of one server: Servers, the server, then where on it. */
export function serverCrumbs(server: { id: string; name: string }, ...rest: Crumb[]): Crumb[] {
  return [{ label: "Servers", href: "/servers" }, rest.length > 0 ? { label: server.name, href: serverHref(server.id) } : { label: server.name }, ...rest];
}

/** Projects > shop > ...rest. */
export function projectCrumbs(project: string, ...rest: Crumb[]): Crumb[] {
  return [{ label: "Projects", href: "/projects" }, rest.length > 0 ? { label: project, href: projectHref(project) } : { label: project }, ...rest];
}

/** Projects > shop > web (staging) > ...rest. The environment is named unless it is production. */
export function serviceCrumbs(r: Ref, ...rest: Crumb[]): Crumb[] {
  const label = r.env === "production" ? r.service : `${r.service} (${r.env})`;
  return [{ label: "Projects", href: "/projects" }, { label: r.project, href: projectHref(r.project) }, rest.length > 0 ? { label, href: serviceHref(r) } : { label }, ...rest];
}

/** The project a breadcrumb trail belongs to (`Projects > shop > ...`), read from its links; null for any other trail. The shell lights Projects from it. */
export function projectOfCrumbs(crumbs: Crumb[] | undefined): string | null {
  if (!crumbs || crumbs.length < 2 || crumbs[0].href !== "/projects") return null;
  const m = /^\/projects\/([^/?#]+)$/.exec(crumbs[1].href ?? "");
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return null;
  }
}

/** The pages a form may return to: any page of this dashboard that is about a project, a server, a deployment, an environment or the settings. */
const RETURN_PATH = /^\/(?:projects|servers|deployments|environments|settings)(?:[/?#]|$)/;

/**
 * Where a form returns to after it saved or was cancelled, from the `?from=` of the link that opened it: only a path of this
 * site under one of the pages above is accepted, anything else (another site, a scheme-relative address, a backslash, a
 * control character, a dot segment) is refused so the link can never be an open redirect.
 */
export function safeReturnPath(from: string | string[] | undefined): string | null {
  const value = Array.isArray(from) ? from[0] : from;
  if (typeof value !== "string" || value === "" || value.length > 512) return null;
  if (/[\\\u0000-\u001f\u007f]/.test(value)) return null;
  if (!value.startsWith("/") || value.startsWith("//")) return null;
  const path = value.split(/[?#]/, 1)[0];
  if (path.split("/").some((seg) => seg === "." || seg === "..")) return null;
  return RETURN_PATH.test(value) ? value : null;
}
