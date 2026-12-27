import type { ServiceKind, ServiceState } from "@/contract/types";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { canRunServices } from "@/lib/machine-core";
import { deploymentHref, environmentsHref, newProjectHref, projectHref, projectTabHref, serverHref, serviceHref, type ProjectTabId } from "@/lib/nav-core";
import { GO_SHORTCUTS } from "@/lib/shortcuts-core";

// The command palette's brain: what can be jumped to or started from it (the registry), how a query ranks it, and what is
// remembered between uses. Pure. The palette itself never changes anything: an action is a link to the page that asks, in a
// dialog, with the thing already chosen.

export type PaletteGroup = "Recent" | "Actions" | "Go to" | "Projects" | "Services" | "Environments" | "Servers" | "Connections" | "Domains" | "Deployments" | "Preferences";

/** The order groups appear in when nothing says otherwise. */
export const GROUP_ORDER: PaletteGroup[] = ["Recent", "Actions", "Go to", "Projects", "Services", "Environments", "Servers", "Connections", "Domains", "Deployments", "Preferences"];

/** Things the palette does on the page itself, without leaving it. */
export type PaletteCommand = "theme-light" | "theme-dark" | "theme-system" | "sign-out" | "shortcuts" | "notifications";

/** Where an entry belongs, to put what concerns the page you are on first. */
export interface PaletteScope {
  server?: string;
  project?: string;
  service?: string;
  env?: string;
}

export interface PaletteEntry {
  /** Stable across loads: what "recent" remembers. */
  id: string;
  group: PaletteGroup;
  label: string;
  /** Where it lives, in a few words. */
  hint?: string;
  /** More words that find it. */
  keywords?: string;
  href?: string;
  command?: PaletteCommand;
  /** The keys that go there from anywhere: ["g", "h"]. */
  shortcut?: string[];
  scope?: PaletteScope;
  /** Of an entry shown under "Recent": the group it belongs to. */
  origin?: PaletteGroup;
}

// ---- What the server tells the palette ------------------------------------------------------------------------------------

interface OnServer {
  server: { id: string; name: string; canDeploy: boolean };
}

/** The fleet in the shape the palette needs: bounded lists, no secrets. */
export interface PaletteIndex {
  servers: { id: string; name: string; url: string; canDeploy: boolean }[];
  projects: { name: string; services: number; environments: number; servers: number }[];
  services: (OnServer & { project: string; service: string; env: string; kind: ServiceKind; state: ServiceState; version?: string; /** A previous version exists to go back to. */ canRollback: boolean; hosts: string[] })[];
  /** The previews and other environments beyond production: each a place to promote to or look at. */
  environments: (OnServer & { project: string; name: string; preview: boolean })[];
  /** The connections of the library, from what the servers hold. */
  connections: (OnServer & { type: string; name: string })[];
  /** Deployments that wait for a decision: one click to the page that approves. */
  approvals: (OnServer & { id: string; project: string; service: string; env: string; version: string })[];
  /** Some list was cut at its bound: on a large fleet, search narrower. */
  truncated: boolean;
}

/** The most each list of the index holds. */
export const INDEX_LIMITS = { projects: 200, services: 500, environments: 200, connections: 100, approvals: 50 } as const;

export const emptyIndex = (): PaletteIndex => ({ servers: [], projects: [], services: [], environments: [], connections: [], approvals: [], truncated: false });

/** Where each action goes: the page of the thing, with a query parameter that opens the dialog that asks. Never a request that changes anything. */
export const ACTION_HREFS = {
  deploy: (s: { project: string; service: string; env: string }) => `${serviceHref(s)}&deploy=1`,
  rollback: (s: { project: string; service: string; env: string }) => `${serviceHref(s)}&rollback=1`,
  promote: (s: { project: string; service: string; env: string }) => `${serviceHref(s)}&promote=1`,
  restart: (s: { project: string; service: string; env: string }) => `${serviceHref(s)}&restart=1`,
  stop: (s: { project: string; service: string; env: string }) => `${serviceHref(s)}&stop=1`,
} as const;

/** The pages every operator goes to, with the shortcut that goes there from anywhere. */
export const GO_TO: { id: string; label: string; href: string; keywords: string }[] = [
  { id: "home", label: "Console", href: "/", keywords: "home overview dashboard attention alarms operations" },
  { id: "projects", label: "Projects", href: "/projects", keywords: "services environments production staging" },
  { id: "environments", label: "Environments", href: environmentsHref(), keywords: "versions production staging promote previews drift" },
  { id: "servers", label: "Servers", href: "/servers", keywords: "agents hosts machines builds storage observed" },
  { id: "monitoring", label: "Monitoring", href: "/monitoring", keywords: "charts graphs metrics cpu memory disk load traffic requests errors latency" },
  { id: "delivery", label: "Delivery", href: "/delivery", keywords: "dora frequency failure lead time recovery" },
  { id: "activity", label: "Activity", href: "/activity", keywords: "history deployments audit log events" },
  { id: "connections", label: "Connections", href: "/settings/connections", keywords: "telegram bot webhook s3 destination github cloudflare secrets library" },
  { id: "settings", label: "Settings", href: "/settings", keywords: "preferences account capabilities retention backup" },
  { id: "security", label: "Security", href: "/settings/security", keywords: "password passkey authenticator sessions two-factor 2fa" },
  { id: "accounts", label: "Accounts", href: "/settings/accounts", keywords: "users team members roles invite people sso" },
  { id: "api-tokens", label: "API tokens", href: "/settings/api-tokens", keywords: "keys ci github action mcp" },
  { id: "add-server", label: "Add server", href: "/servers/new", keywords: "connect new agent install enrol" },
  { id: "new-project", label: "New project", href: newProjectHref(), keywords: "add service repository repo github create deploy framework nextjs" },
];

const COMMANDS: { id: string; command: PaletteCommand; label: string; keywords: string; shortcut?: string[] }[] = [
  { id: "notifications", command: "notifications", label: "Notifications", keywords: "bell inbox unread alerts events failed" },
  { id: "shortcuts", command: "shortcuts", label: "Keyboard shortcuts", keywords: "keys help hotkeys", shortcut: ["?"] },
  { id: "theme-light", command: "theme-light", label: "Light theme", keywords: "appearance" },
  { id: "theme-dark", command: "theme-dark", label: "Dark theme", keywords: "appearance" },
  { id: "theme-system", command: "theme-system", label: "Follow the system theme", keywords: "appearance auto" },
  { id: "sign-out", command: "sign-out", label: "Sign out", keywords: "logout" },
];

/** What the palette searches, from the servers' snapshots: every server, and what the ones that run services hold. Bounded (see INDEX_LIMITS). */
export function buildIndex(snapshots: readonly Pick<ServerSnapshot, "server" | "projects" | "deployments" | "connections">[]): PaletteIndex {
  const cap = <T>(items: T[], limit: number): { items: T[]; cut: boolean } => ({ items: items.slice(0, limit), cut: items.length > limit });
  const projects = new Map<string, { services: number; environments: number; servers: Set<string> }>();
  const services: PaletteIndex["services"] = [];
  const environments: PaletteIndex["environments"] = [];
  const connections: PaletteIndex["connections"] = [];
  const approvals = new Map<string, PaletteIndex["approvals"][number]>();
  for (const s of snapshots) {
    if (!canRunServices(s.server)) continue;
    const server = { id: s.server.id, name: s.server.name, canDeploy: s.server.canDeploy };
    for (const p of s.projects) {
      const entry = projects.get(p.name) ?? { services: 0, environments: 0, servers: new Set<string>() };
      entry.services += p.services.length;
      entry.environments += p.environments.length;
      entry.servers.add(s.server.id);
      projects.set(p.name, entry);
      for (const svc of p.services) {
        services.push({ server, project: svc.project, service: svc.service, env: svc.env, kind: svc.kind, state: svc.state, version: svc.version, canRollback: svc.previous_version !== undefined, hosts: svc.hosts });
      }
      for (const e of p.environments) if (e.name !== "production" && e.kind !== "template") environments.push({ server, project: p.name, name: e.name, preview: e.kind === "instance" });
    }
    for (const c of s.connections) connections.push({ server, type: c.type, name: c.name });
    for (const d of s.deployments) {
      if (d.status === "pending" && d.waiting_for === "approval") approvals.set(`${s.server.id}:${d.id}`, { server, id: d.id, project: d.project, service: d.service, env: d.env, version: d.version });
    }
  }
  const p = cap([...projects].map(([name, v]) => ({ name, services: v.services, environments: v.environments, servers: v.servers.size })).sort((a, b) => a.name.localeCompare(b.name)), INDEX_LIMITS.projects);
  const sv = cap(services, INDEX_LIMITS.services);
  const en = cap(environments, INDEX_LIMITS.environments);
  const co = cap(connections, INDEX_LIMITS.connections);
  const ap = cap([...approvals.values()], INDEX_LIMITS.approvals);
  return {
    servers: snapshots.map((s) => ({ id: s.server.id, name: s.server.name, url: s.server.url, canDeploy: s.server.canDeploy })),
    projects: p.items,
    services: sv.items,
    environments: en.items,
    connections: co.items,
    approvals: ap.items,
    truncated: [p, sv, en, co, ap].some((l) => l.cut),
  };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const PROJECT_TAB_PREFIX = "project-tab:";

/** The tabs of a project the palette jumps to (Services is the project itself), with the words that find each. */
const PROJECT_TAB_ENTRIES: { id: Exclude<ProjectTabId, "services">; label: string; keywords: string }[] = [
  { id: "environments", label: "Environments", keywords: "environments production staging previews promote" },
  { id: "routes", label: "Routes", keywords: "routes domains hostnames proxy dns" },
  { id: "resources", label: "Resources", keywords: "volumes databases secrets variables environment env" },
  { id: "connections", label: "Connections", keywords: "connections bots telegram webhooks notifications" },
  { id: "config", label: "Configuration", keywords: "configuration config yaml definition file versions" },
  { id: "activity", label: "Activity", keywords: "activity history deployments events" },
];

/** The name a person says for a service: with its environment unless it is production. */
const label = (s: { service: string; env: string }) => (s.env === "production" ? s.service : `${s.service} (${s.env})`);

/** Everything the palette can offer, from the fleet: pages, things, and the actions that apply to them. */
export function buildRegistry(index: PaletteIndex): PaletteEntry[] {
  const out: PaletteEntry[] = [];
  for (const g of GO_TO) {
    const key = GO_SHORTCUTS.find((s) => s.href === g.href)?.key;
    out.push({ id: `go:${g.id}`, group: "Go to", label: g.label, href: g.href, keywords: g.keywords, shortcut: key === undefined ? undefined : ["g", key] });
  }
  out.push({ id: "action:new-project", group: "Actions", label: "New project", keywords: "create repository repo github deploy framework", href: newProjectHref() });

  for (const a of index.approvals) {
    if (!a.server.canDeploy) continue;
    const name = `${a.project}/${label(a)}`;
    out.push({ id: `action:approve:${a.id}`, group: "Actions", label: `Review ${name} ${a.version}…`, hint: `${a.server.name} · waits for approval`, keywords: "approve reject gate decide", href: deploymentHref(a.id), scope: { server: a.server.id, project: a.project, service: a.service, env: a.env } });
  }

  for (const p of index.projects) {
    out.push({ id: `project:${p.name}`, group: "Projects", label: p.name, hint: `${plural(p.services, "service")} on ${plural(p.servers, "server")}`, href: projectHref(p.name), scope: { project: p.name } });
    for (const t of PROJECT_TAB_ENTRIES) {
      out.push({ id: `${PROJECT_TAB_PREFIX}${p.name}:${t.id}`, group: "Projects", label: `${p.name} › ${t.label}`, keywords: t.keywords, href: projectTabHref(p.name, t.id), scope: { project: p.name } });
    }
  }
  for (const s of index.servers) out.push({ id: `server:${s.id}`, group: "Servers", label: s.name, hint: s.url, href: serverHref(s.id), scope: { server: s.id } });

  for (const s of index.services) {
    const scope = { server: s.server.id, project: s.project, service: s.service, env: s.env };
    out.push({ id: `service:${s.server.id}:${s.project}/${s.service}@${s.env}`, group: "Services", label: label(s), hint: [s.project, s.server.name, s.version].filter(Boolean).join(" · "), keywords: s.kind, href: serviceHref(s), scope });
    if (!s.server.canDeploy || s.kind === "database") continue;
    const name = `${s.project}/${label(s)}`;
    out.push({ id: `action:deploy:${s.server.id}:${s.project}/${s.service}@${s.env}`, group: "Actions", label: `Deploy ${name}…`, hint: s.server.name, keywords: "release ship version tag", href: ACTION_HREFS.deploy(s), scope });
    if (s.canRollback) out.push({ id: `action:rollback:${s.server.id}:${s.project}/${s.service}@${s.env}`, group: "Actions", label: `Roll back ${name}…`, hint: s.server.name, keywords: "rollback previous undo revert", href: ACTION_HREFS.rollback(s), scope });
    if (s.version !== undefined) out.push({ id: `action:promote:${s.server.id}:${s.project}/${s.service}@${s.env}`, group: "Actions", label: `Promote ${name}…`, hint: s.server.name, keywords: "promote staging production release", href: ACTION_HREFS.promote(s), scope });
    if (s.kind === "container" && s.version !== undefined && s.state !== "stopped") {
      out.push({ id: `action:restart:${s.server.id}:${s.project}/${s.service}@${s.env}`, group: "Actions", label: `Restart ${name}…`, hint: s.server.name, keywords: "reboot container", href: ACTION_HREFS.restart(s), scope });
      out.push({ id: `action:stop:${s.server.id}:${s.project}/${s.service}@${s.env}`, group: "Actions", label: `Stop ${name}…`, hint: s.server.name, keywords: "halt shut down container", href: ACTION_HREFS.stop(s), scope });
    }
  }
  for (const s of index.services) {
    for (const host of s.hosts) out.push({ id: `domain:${s.server.id}:${host}`, group: "Domains", label: host, hint: `${s.project}/${label(s)} · ${s.server.name}`, keywords: "proxy route hostname dns", href: serviceHref(s), scope: { server: s.server.id, project: s.project, service: s.service, env: s.env } });
  }
  for (const e of index.environments) {
    out.push({ id: `environment:${e.server.id}:${e.project}@${e.name}`, group: "Environments", label: `${e.project} › ${e.name}`, hint: e.preview ? `preview · ${e.server.name}` : e.server.name, keywords: "environment promote version", href: environmentsHref(e.project), scope: { server: e.server.id, project: e.project, env: e.name } });
  }
  for (const c of index.connections) {
    out.push({ id: `connection:${c.server.id}:${c.name}`, group: "Connections", label: c.name, hint: c.server.name, keywords: "connection secret bot", href: "/settings/connections", scope: { server: c.server.id } });
  }
  for (const c of COMMANDS) out.push({ id: `pref:${c.id}`, group: "Preferences", label: c.label, keywords: c.keywords, command: c.command, shortcut: c.shortcut });
  return out;
}

// ---- The page you are on ---------------------------------------------------------------------------------------------------------

function decoded(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** The page's subject, from its path (and its `?env=`, which names the environment of a service page): the actions about it come first. */
export function contextOf(pathname: string, search: string | URLSearchParams = ""): PaletteScope {
  const project = /^\/projects\/([^/]+)(?:\/services\/([^/]+))?/.exec(pathname);
  if (project && project[1] !== "new") {
    const scope: PaletteScope = { project: decoded(project[1]) };
    if (project[2] !== undefined) {
      scope.service = decoded(project[2]);
      scope.env = new URLSearchParams(search).get("env") || "production";
    }
    return scope;
  }
  const server = /^\/servers\/([^/]+)/.exec(pathname);
  return server && server[1] !== "new" ? { server: decoded(server[1]) } : {};
}

/** Whether an entry is about what the page is about: every part of the page's subject that the entry has a say in agrees. */
function inContext(entry: PaletteEntry, context: PaletteScope): boolean {
  if (entry.scope === undefined) return false;
  const keys = (Object.keys(context) as (keyof PaletteScope)[]).filter((k) => context[k] !== undefined);
  if (keys.length === 0) return false;
  const specific = keys.filter((k) => k !== "server");
  // On a service page only that service's own entries; on a project page, the project's; on a server page, everything of that server.
  if (specific.length > 0) return specific.every((k) => entry.scope?.[k] === context[k]) && (context.server === undefined || entry.scope.server === context.server);
  return context.server !== undefined && entry.scope.server === context.server;
}

/** The actions that concern the page you are on: what the palette offers before you type anything. */
export function contextActions(entries: PaletteEntry[], context: PaletteScope, limit = 6): PaletteEntry[] {
  return entries.filter((e) => e.group === "Actions" && inContext(e, context)).slice(0, limit);
}

// ---- Ranking ---------------------------------------------------------------------------------------------------------------------

/**
 * How well a query token matches a text, 0 when it does not: exact, then a prefix, then the start of a word, then anywhere,
 * then the letters in order ("dpl" finds "deploy"), each worse than the one before.
 */
export function fuzzyScore(token: string, text: string): number {
  const t = text.toLowerCase();
  const q = token.toLowerCase();
  if (q === "" || t === "") return 0;
  if (t === q) return 1000;
  if (t.startsWith(q)) return 900 - Math.min(t.length - q.length, 99);
  const word = t.search(new RegExp(`[\\s/._:-]${q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  if (word >= 0) return 800 - Math.min(word, 99);
  const at = t.indexOf(q);
  if (at >= 0) return 700 - Math.min(at, 99);
  if (q.length < 3) return 0;
  let from = 0;
  let gaps = 0;
  let last = -1;
  for (const ch of q) {
    const i = t.indexOf(ch, from);
    if (i < 0) return 0;
    if (last >= 0 && i !== last + 1) gaps++;
    last = i;
    from = i + 1;
  }
  return Math.max(100, 400 - gaps * 40 - (t.length - q.length));
}

const WEIGHTS = { label: 1, keywords: 0.8, hint: 0.6, group: 0.4 } as const;

/** The score of an entry for a query: every word of it must match something; 0 when one does not. */
export function scoreEntry(entry: PaletteEntry, query: string): number {
  const tokens = query.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return 0;
  let total = 0;
  for (const token of tokens) {
    const best = Math.max(
      fuzzyScore(token, entry.label) * WEIGHTS.label,
      fuzzyScore(token, entry.keywords ?? "") * WEIGHTS.keywords,
      fuzzyScore(token, entry.hint ?? "") * WEIGHTS.hint,
      fuzzyScore(token, entry.group) * WEIGHTS.group,
    );
    if (best === 0) return 0;
    total += best;
  }
  return total / tokens.length;
}

const CONTEXT_BONUS = 120;
const RECENT_BONUS = 60;

export interface RankOptions {
  context?: PaletteScope;
  /** Ids of what was used last, newest first. */
  recent?: string[];
  limit?: number;
}

/** The entries that match the query, best first: the page you are on and what you used lately win ties. */
export function rank(entries: PaletteEntry[], query: string, { context = {}, recent = [], limit = 50 }: RankOptions = {}): PaletteEntry[] {
  const scored: { entry: PaletteEntry; score: number; order: number }[] = [];
  entries.forEach((entry, order) => {
    const base = scoreEntry(entry, query);
    if (base === 0) return;
    const score = base + (inContext(entry, context) ? CONTEXT_BONUS : 0) + (recent.includes(entry.id) ? RECENT_BONUS - recent.indexOf(entry.id) : 0);
    scored.push({ entry, score, order });
  });
  return scored
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .slice(0, limit)
    .map((s) => s.entry);
}

/** Splits a ranked list into groups in the order each group first appears: the group of the best match comes first. */
export function groupRanked(entries: PaletteEntry[]): { group: PaletteGroup; entries: PaletteEntry[] }[] {
  const groups = new Map<PaletteGroup, PaletteEntry[]>();
  for (const e of entries) groups.set(e.group, [...(groups.get(e.group) ?? []), e]);
  return [...groups].map(([group, list]) => ({ group, entries: list }));
}

/** What the palette shows before anything is typed: recent uses, the page's own actions, the pages, the projects, the servers, the preferences. */
export function initialGroups(entries: PaletteEntry[], context: PaletteScope, recentIds: string[]): { group: PaletteGroup; entries: PaletteEntry[] }[] {
  const byId = new Map(entries.map((e) => [e.id, e]));
  const recent = recentIds.flatMap((id) => byId.get(id) ?? []);
  const shown = new Set(recent.map((e) => e.id));
  const actions = contextActions(entries, context).filter((e) => !shown.has(e.id));
  const of = (group: PaletteGroup, limit = 50) => entries.filter((e) => e.group === group && !shown.has(e.id)).slice(0, limit);
  // A project's tabs are found by typing; the list before typing is the projects themselves.
  const projects = entries.filter((e) => e.group === "Projects" && !e.id.startsWith(PROJECT_TAB_PREFIX) && !shown.has(e.id)).slice(0, 8);
  return [
    { group: "Recent" as const, entries: recent.map((e) => ({ ...e, group: "Recent" as const, origin: e.group })) },
    { group: "Actions" as const, entries: actions },
    { group: "Go to" as const, entries: of("Go to") },
    { group: "Projects" as const, entries: projects },
    { group: "Servers" as const, entries: of("Servers", 8) },
    { group: "Preferences" as const, entries: of("Preferences") },
  ].filter((g) => g.entries.length > 0);
}

// ---- Recent ----------------------------------------------------------------------------------------------------------------------

export const RECENT_KEY = "keelson:palette:recent";
export const RECENT_MAX = 6;

/** The ids kept in the browser; anything else stored there (another version, a hand edit) is ignored. */
export function parseRecent(raw: string | null): string[] {
  if (raw === null) return [];
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v.length <= 300).slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

/** `id` moved to the front, once, at most RECENT_MAX kept. Preferences and the shortcuts sheet are not worth remembering. */
export function addRecent(ids: string[], entry: Pick<PaletteEntry, "id" | "group">): string[] {
  if (entry.group === "Preferences") return ids;
  return [entry.id, ...ids.filter((i) => i !== entry.id)].slice(0, RECENT_MAX);
}
