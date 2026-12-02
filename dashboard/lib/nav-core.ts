import type { Crumb } from "@/components/page-header";
import type { Ref } from "@/contract/types";

// Where things are: the sidebar's entries and which one is lit for a path, the addresses of the pages (the routes of the
// design: spec §19), the tabs of a project and of a server, and the breadcrumbs. Pure: components and pages only render
// what this decides.

export interface NavEntry {
  href: string;
  label: string;
  /** Other prefixes that light this entry. */
  also?: string[];
}

/**
 * The sidebar's main group, in order. Projects is where you operate (a deployment belongs to a service of a project, so
 * its page lights Projects); Environments is the table of what runs where.
 */
export const NAV: NavEntry[] = [
  { href: "/", label: "Home" },
  { href: "/projects", label: "Projects", also: ["/deployments"] },
  { href: "/environments", label: "Environments" },
  { href: "/servers", label: "Servers" },
  { href: "/delivery", label: "Delivery" },
  { href: "/activity", label: "Activity" },
];

/** The sidebar's footer group, above the account menu. Connections are a library of their own, under Settings. */
export const FOOTER_NAV: NavEntry[] = [
  { href: "/settings/connections", label: "Connections" },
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

/** The entry that is lit for this path: the most specific one, never two. "/" lights only itself. */
export function activeNav(pathname: string): string | null {
  let best: { href: string; length: number } | null = null;
  for (const entry of [...NAV, ...FOOTER_NAV]) {
    for (const base of [entry.href, ...(entry.also ?? [])]) {
      const hit = base === "/" ? pathname === "/" : within(pathname, base);
      if (hit && (best === null || base.length > best.length)) best = { href: entry.href, length: base.length };
    }
  }
  return best?.href ?? null;
}

/** The project a path of the hub is on (`/projects/shop/services/web` gives "shop"); null for the list and "new". */
export function activeProjectName(pathname: string): string | null {
  const m = /^\/projects\/([^/]+)/.exec(pathname);
  if (!m || m[1] === "new") return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return null;
  }
}

/** The server whose pages this path belongs to, for the sidebar's list; "new" is the enrolment page, not a server. */
export function activeServerId(pathname: string): string | null {
  const m = /^\/servers\/([^/]+)/.exec(pathname);
  if (!m || m[1] === "new") return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return null;
  }
}

/**
 * What the sidebar lights for a path: one section, and within Projects the project, within Servers the server (or the
 * enrolment page) the path is on. A page about a project's thing that does not say its project in its address (a deployment)
 * tells it through `owner`, from its own breadcrumb.
 */
export function sidebarActive(pathname: string, owner: string | null = null): { section: string | null; server: string | null; project: string | null; addServer: boolean; addProject: boolean } {
  const section = activeNav(pathname);
  return {
    section,
    server: activeServerId(pathname),
    project: activeProjectName(pathname) ?? (section === "/projects" ? owner : null),
    addServer: pathname === "/servers/new",
    addProject: pathname === "/projects/new",
  };
}

/** Whether the Servers entry itself is lit. On the list page, yes; on a server's page the server under it is lit instead, unless that list is not showing (folded away, or an icon-only sidebar): then the entry stands for the place. */
export function serversEntryLit(pathname: string, listShown: boolean): boolean {
  return activeNav(pathname) === "/servers" && (!listShown || pathname === "/servers");
}

/** Same for the Projects entry: lit on the list page, while the list under it marks New project or the project the path is on, unless that list is not showing. */
export function projectsEntryLit(pathname: string, listShown: boolean, owner: string | null = null): boolean {
  if (activeNav(pathname) !== "/projects") return false;
  return !listShown || (pathname !== "/projects/new" && activeProjectName(pathname) === null && owner === null);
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
}

const PROJECT_TABS: { id: ProjectTabId; label: string }[] = [
  { id: "services", label: "Services" },
  { id: "environments", label: "Environments" },
  { id: "routes", label: "Routes" },
  { id: "resources", label: "Resources" },
  { id: "connections", label: "Connections" },
  { id: "config", label: "Configuration" },
  { id: "activity", label: "Activity" },
];

/** The address of a tab of a project: Services is the project's own address. */
export const projectTabHref = (project: string, tab: ProjectTabId): string => (tab === "services" ? projectHref(project) : `${projectHref(project)}/${tab}`);

/** The tab bar of a project. Counts and dots only where the caller knows them. */
export function projectTabs(project: string, counts: Partial<Record<ProjectTabId, number>> = {}, attention: readonly ProjectTabId[] = []): ProjectTabView[] {
  return PROJECT_TABS.map(({ id, label }) => ({ id, label, href: projectTabHref(project, id), ...(counts[id] === undefined ? {} : { count: counts[id] }), attention: attention.includes(id) }));
}

/** The tab a path of this project is on; any other path under the project (a service, a deployment) belongs to Services. */
export function activeProjectTab(pathname: string, project: string): ProjectTabId {
  for (const { id } of PROJECT_TABS) if (id !== "services" && within(pathname, projectTabHref(project, id))) return id;
  return "services";
}

// --- Tabs of a server ----------------------------------------------------------------------------------------------------

export type ServerTabId = "overview" | "proxy" | "system" | "observed" | "settings";

const SERVER_TABS: { id: ServerTabId; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "proxy", label: "Proxy" },
  { id: "system", label: "System" },
  { id: "observed", label: "Observed" },
  { id: "settings", label: "Settings" },
];

export const serverTabHref = (id: string, tab: ServerTabId): string => (tab === "overview" ? serverHref(id) : `${serverHref(id)}/${tab}`);

/** The tabs of a server. A machine that only builds has an overview, its system and its settings: it has no proxy and nothing to observe. */
export function serverTabs(id: string, machine = false): { id: ServerTabId; label: string; href: string }[] {
  return SERVER_TABS.filter((t) => !machine || t.id === "overview" || t.id === "system" || t.id === "settings").map(({ id: tab, label }) => ({ id: tab, label, href: serverTabHref(id, tab) }));
}

/** The tab a path of this server is on. */
export function activeServerTab(pathname: string, serverId: string): ServerTabId {
  for (const { id } of SERVER_TABS) if (id !== "overview" && within(pathname, serverTabHref(serverId, id))) return id;
  return "overview";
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
