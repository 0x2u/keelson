import type { ServiceView } from "@/contract/types";
import { refKey } from "@/lib/agent-core";
import { nameOf } from "@/lib/console-core";
import { servicesOf, type ServerSnapshot } from "@/lib/fleet-cache-core";
import { serverTabHref, serviceHref } from "@/lib/nav-core";
import type { SiteCheck } from "@/lib/site-watch-core";

// The monitoring page: which panels an account has on it. A panel is a list (what needs a look, the services, a live log…)
// or a chart, and is about everything the account sees, a server or a service. Until an account changes the page it follows
// the fleet (`defaultBoard`).

/** The panels that list things. */
export const LISTS = {
  alarms: { label: "Needs a look" },
  services: { label: "Services" },
  sites: { label: "Sites, seen from outside" },
  logs: { label: "Live logs" },
  deployments: { label: "Deployments" },
  failures: { label: "Failed requests" },
  jobs: { label: "Jobs and backups" },
} as const;

/** The panels that draw a measure over time. */
export const CHARTS = {
  load: { label: "Load per CPU" },
  memory: { label: "Memory used" },
  disk: { label: "Disk used" },
  requests: { label: "Requests per minute" },
  errors: { label: "Errors (5xx)" },
  latency: { label: "Latency" },
  service_cpu: { label: "CPU" },
  service_memory: { label: "Memory" },
} as const;

export const METRICS = { ...LISTS, ...CHARTS };

export type ListMetric = keyof typeof LISTS;
export type ChartMetric = keyof typeof CHARTS;
export type Metric = ListMetric | ChartMetric;
export type MachineMetric = "load" | "memory" | "disk";
export type TrafficMetric = "requests" | "errors" | "latency";
export type ServiceMetric = "service_cpu" | "service_memory";

export const isList = (m: Metric): m is ListMetric => Object.hasOwn(LISTS, m);

const MACHINE: readonly MachineMetric[] = ["load", "memory", "disk"];
const TRAFFIC: readonly TrafficMetric[] = ["requests", "errors", "latency"];
const SERVICE: readonly ServiceMetric[] = ["service_cpu", "service_memory"];

/** The `server` of a panel about everything the account sees. */
export const EVERYTHING = "*";

export interface Widget {
  metric: Metric;
  /** The id of the server, or EVERYTHING. */
  server: string;
  /** "project/service@env"; absent for a panel about more than a service. */
  service?: string;
  /** How many columns it takes, of the three of a wide screen; one when absent. */
  size?: 2 | 3;
}

/** The most panels a page holds: most are a read of an agent, every minute. */
export const MAX_WIDGETS = 40;
/** The most live logs: each holds a connection, and a browser opens six to a dashboard that is not behind HTTP/2. */
export const MAX_LOGS = 4;

/** What makes a panel itself: the same one is on the page once. */
export const widgetKey = (w: Pick<Widget, "metric" | "server" | "service">): string => `${w.metric}|${w.server}|${w.service ?? ""}`;

/** Something panels can be about, as the page offers it. */
export interface Subject {
  server: string;
  service?: string;
  label: string;
  /** Tells two alike apart: the server of a service. */
  hint?: string;
  href: string;
  metrics: readonly Metric[];
}

export const subjectKey = (s: Pick<Subject, "server" | "service">): string => `${s.server}|${s.service ?? ""}`;

/** A service that has a container here: what the agent samples, and has the log of. */
const contained = (s: ServiceView): boolean => s.kind === "container" && s.enabled && !s.server && !s.build_only;
const routed = (s: ServiceView): boolean => s.hosts.length > 0 && !s.server;
const runs = (s: ServiceView): boolean => s.kind === "job" || (s.kind === "database" && s.database?.backups !== undefined);

/** The lists that have something to list for these services; what needs a look always has, if only that nothing does. */
function listsOf(services: readonly ServiceView[], proxy: boolean): ListMetric[] {
  return [
    ...(services.length > 0 ? (["services"] as const) : []),
    ...(services.some(routed) ? (["sites"] as const) : []),
    "alarms",
    ...(services.some(contained) ? (["logs"] as const) : []),
    ...(services.length > 0 ? (["deployments"] as const) : []),
    ...(proxy && services.some(routed) ? (["failures"] as const) : []),
    ...(services.some(runs) ? (["jobs"] as const) : []),
  ];
}

/**
 * What the panels can be about, from what the account sees: everything, then the servers (not for an account held to some
 * projects, which sees no machine), then the services. An account held to some projects is not told of the proxy, so its
 * routed services speak for it.
 */
export function subjects(snapshots: readonly ServerSnapshot[], limited: boolean): Subject[] {
  if (snapshots.length === 0) return [];
  const machines: Subject[] = [];
  const services: Subject[] = [];
  for (const snapshot of snapshots) {
    const { server, proxy } = snapshot;
    const all = servicesOf(snapshot);
    if (!limited) machines.push({ server: server.id, label: server.name, href: serverTabHref(server.id, "system"), metrics: [...MACHINE, ...(proxy ? TRAFFIC : []), ...listsOf(all, proxy !== undefined)] });
    for (const s of all) {
      const metrics: Metric[] = [...(contained(s) ? (["logs"] as const) : []), ...(routed(s) ? ([...TRAFFIC, "failures"] as const) : []), ...(contained(s) ? SERVICE : [])];
      if (metrics.length === 0) continue;
      services.push({ server: server.id, service: refKey(s), label: nameOf(s), hint: server.name, href: serviceHref(s), metrics });
    }
  }
  const everything: Subject = { server: EVERYTHING, label: "Everything", href: "/", metrics: listsOf(snapshots.flatMap(servicesOf), limited || snapshots.some((s) => s.proxy)) };
  return [everything, ...machines, ...services];
}

/** The panels that start wider than one column. */
const WIDE: Partial<Record<Metric, 2 | 3>> = { logs: 2 };

/** How many charts the page starts with at most: a large fleet chooses. */
const DEFAULT_CHARTS = 24;

/** The page of an account that changed nothing: the lists of everything, then the charts of the servers, or of the services when it sees no machine. */
export function defaultBoard(all: readonly Subject[]): Widget[] {
  const of = (some: readonly Subject[], list: boolean) => some.flatMap((s) => s.metrics.filter((m) => isList(m) === list).map((m) => widgetOf(s, m)));
  const servers = all.filter((s) => s.server !== EVERYTHING && s.service === undefined);
  const lists = of(all.filter((s) => s.server === EVERYTHING), true);
  // The log is two columns wide: with no site to list, what follows it comes first and the row of three is full.
  const log = lists.findIndex((w) => w.metric === "logs");
  if (log === 2) lists.splice(2, 2, ...lists.slice(2, 4).reverse());
  return [...lists, ...of(servers.length > 0 ? servers : all, false).slice(0, DEFAULT_CHARTS)];
}

export const widgetOf = (s: Pick<Subject, "server" | "service">, metric: Metric): Widget => ({
  metric,
  server: s.server,
  ...(s.service === undefined ? {} : { service: s.service }),
  ...(WIDE[metric] ? { size: WIDE[metric] } : {}),
});

/** The panel with its next width: one column, two, three, one again. */
export function resized({ size, ...w }: Widget): Widget {
  return size === undefined ? { ...w, size: 2 } : size === 2 ? { ...w, size: 3 } : w;
}

/** What is followed of a server at most, of the 32 streams its agent serves. */
const MAX_FOLLOWED = 16;

export interface LogSource {
  key: string;
  server: string;
  ref: string;
  label: string;
  /** It has a domain, so it may have visits. */
  visits: boolean;
}

/** The logs that "Live logs" reads as one: the services that have a container now, on every server or on one. `of` counts them all. */
export function logSources(snapshots: readonly ServerSnapshot[], server?: string): { sources: LogSource[]; of: number } {
  const sources: LogSource[] = [];
  let of = 0;
  for (const s of snapshots) {
    if (server !== undefined && s.server.id !== server) continue;
    const here = servicesOf(s).filter((v) => contained(v) && v.version !== undefined && v.state !== "stopped");
    of += here.length;
    sources.push(...here.slice(0, MAX_FOLLOWED).map((v) => ({ key: `${s.server.id}|${refKey(v)}`, server: s.server.id, ref: refKey(v), label: nameOf(v), visits: v.hosts.length > 0 })));
  }
  return { sources, of };
}

/** The sites of the servers the account sees; one held to some projects sees those of its services. */
export function seenSites(sites: readonly SiteCheck[], snapshots: readonly ServerSnapshot[], limited: boolean): SiteCheck[] {
  const projects = new Map(snapshots.map((s) => [s.server.id, new Set(s.projects.map((p) => p.name))]));
  return sites.filter((c) => projects.has(c.serverId) && (!limited || (c.service !== null && projects.get(c.serverId)!.has(c.service.project))));
}

/** What a panel is about, or undefined when that is gone or not this account's: the page then says so in its place. */
export const subjectOf = (w: Pick<Widget, "server" | "service">, all: readonly Subject[]): Subject | undefined => all.find((s) => s.server === w.server && s.service === w.service);

export const logsOf = (board: readonly Widget[]): number => board.filter((w) => w.metric === "logs").length;

const text = (v: unknown, max: number): v is string => typeof v === "string" && v !== "" && v.length <= max;

function parseWidget(v: unknown): Widget | null {
  if (typeof v !== "object" || v === null) return null;
  const { metric, server, service, size } = v as Record<string, unknown>;
  if (typeof metric !== "string" || !Object.hasOwn(METRICS, metric) || !text(server, 100)) return null;
  if (service !== undefined && !text(service, 300)) return null;
  if (size !== undefined && size !== 2 && size !== 3) return null;
  return { metric: metric as Metric, server, ...(service === undefined ? {} : { service }), ...(size === undefined ? {} : { size }) };
}

/** A page from the browser or the database; null when it is not one, or holds too much. The same panel twice is kept once. */
export function parseBoard(v: unknown): Widget[] | null {
  if (!Array.isArray(v) || v.length > MAX_WIDGETS) return null;
  const board = new Map<string, Widget>();
  for (const item of v) {
    const w = parseWidget(item);
    if (!w) return null;
    if (!board.has(widgetKey(w))) board.set(widgetKey(w), w);
  }
  const all = [...board.values()];
  return logsOf(all) > MAX_LOGS ? null : all;
}

/** The page with the panel at `from` put at `to`; the others keep their order. */
export function moved(board: readonly Widget[], from: number, to: number): Widget[] {
  const next = [...board];
  const [w] = next.splice(from, 1);
  if (w) next.splice(Math.max(0, Math.min(to, next.length)), 0, w);
  return next;
}
