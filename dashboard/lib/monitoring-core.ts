import type { ServiceView } from "@/contract/types";
import { refKey } from "@/lib/agent-core";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { serverTabHref, serviceHref } from "@/lib/nav-core";

// The monitoring page: which charts an account has on it. A chart is a measure of something: a server's machine, what a
// server's proxy served, or one service. Until an account changes the page it follows the fleet (`defaultBoard`).

/** What a chart can show, and what it is about. `traffic` is a whole server's, or one service's. */
export const METRICS = {
  load: { label: "Load per CPU", about: "machine" },
  memory: { label: "Memory used", about: "machine" },
  disk: { label: "Disk used", about: "machine" },
  requests: { label: "Requests per minute", about: "traffic" },
  errors: { label: "Errors (5xx)", about: "traffic" },
  latency: { label: "Latency", about: "traffic" },
  service_cpu: { label: "CPU", about: "service" },
  service_memory: { label: "Memory", about: "service" },
} as const satisfies Record<string, { label: string; about: "machine" | "traffic" | "service" }>;

export type Metric = keyof typeof METRICS;
export type MachineMetric = "load" | "memory" | "disk";
export type TrafficMetric = "requests" | "errors" | "latency";
export type ServiceMetric = "service_cpu" | "service_memory";

const MACHINE: readonly MachineMetric[] = ["load", "memory", "disk"];
const TRAFFIC: readonly TrafficMetric[] = ["requests", "errors", "latency"];
const SERVICE: readonly ServiceMetric[] = ["service_cpu", "service_memory"];

export interface Widget {
  metric: Metric;
  /** The id of the server. */
  server: string;
  /** "project/service@env"; absent for a chart about the server. */
  service?: string;
  /** Takes the whole row. */
  wide?: boolean;
}

/** The most charts a page holds: each is a read of an agent, every minute. */
export const MAX_WIDGETS = 40;

/** What makes a chart itself: the same one is on the page once. */
export const widgetKey = (w: Pick<Widget, "metric" | "server" | "service">): string => `${w.metric}|${w.server}|${w.service ?? ""}`;

/** Something charts can be about, as the page offers it. */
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

/** A service that has a container here: what the agent samples. */
const sampled = (s: ServiceView): boolean => s.kind === "container" && s.enabled && !s.server && !s.build_only;

/**
 * What the charts can be about, from what the account sees: the servers first (not for an account held to some projects,
 * which sees no machine), then the services.
 */
export function subjects(snapshots: readonly ServerSnapshot[], limited: boolean): Subject[] {
  const machines: Subject[] = [];
  const services: Subject[] = [];
  for (const { server, projects, proxy } of snapshots) {
    if (!limited) machines.push({ server: server.id, label: server.name, href: serverTabHref(server.id, "system"), metrics: proxy ? [...MACHINE, ...TRAFFIC] : MACHINE });
    for (const s of projects.flatMap((p) => p.services)) {
      const metrics = [...(s.hosts.length > 0 && !s.server ? TRAFFIC : []), ...(sampled(s) ? SERVICE : [])];
      if (metrics.length === 0) continue;
      services.push({ server: server.id, service: refKey(s), label: `${s.project} / ${s.service}${s.env === "production" ? "" : ` (${s.env})`}`, hint: server.name, href: serviceHref(s), metrics });
    }
  }
  return [...machines, ...services];
}

/** How many charts the page starts with at most: a large fleet chooses. */
const DEFAULT_LIMIT = 24;

/** The page of an account that changed nothing: every measure of every server, or of every service when it sees no machine. */
export function defaultBoard(all: readonly Subject[]): Widget[] {
  const servers = all.filter((s) => s.service === undefined);
  return (servers.length > 0 ? servers : all).flatMap((s) => s.metrics.map((metric) => widgetOf(s, metric))).slice(0, DEFAULT_LIMIT);
}

export const widgetOf = (s: Pick<Subject, "server" | "service">, metric: Metric): Widget => ({ metric, server: s.server, ...(s.service === undefined ? {} : { service: s.service }) });

/** What a chart is about, or undefined when that is gone or not this account's: the page then says so in its place. */
export const subjectOf = (w: Pick<Widget, "server" | "service">, all: readonly Subject[]): Subject | undefined => all.find((s) => s.server === w.server && s.service === w.service);

const text = (v: unknown, max: number): v is string => typeof v === "string" && v !== "" && v.length <= max;

function parseWidget(v: unknown): Widget | null {
  if (typeof v !== "object" || v === null) return null;
  const { metric, server, service, wide } = v as Record<string, unknown>;
  if (typeof metric !== "string" || !Object.hasOwn(METRICS, metric) || !text(server, 100)) return null;
  const { about } = METRICS[metric as Metric];
  if (service !== undefined && !text(service, 300)) return null;
  if (about === "machine" ? service !== undefined : about === "service" && service === undefined) return null;
  return { metric: metric as Metric, server, ...(service === undefined ? {} : { service }), ...(wide === true ? { wide: true } : {}) };
}

/** A page of charts from the browser or the database; null when it is not one. The same chart twice is kept once. */
export function parseBoard(v: unknown): Widget[] | null {
  if (!Array.isArray(v) || v.length > MAX_WIDGETS) return null;
  const board = new Map<string, Widget>();
  for (const item of v) {
    const w = parseWidget(item);
    if (!w) return null;
    if (!board.has(widgetKey(w))) board.set(widgetKey(w), w);
  }
  return [...board.values()];
}

/** The page with the chart at `from` put at `to`; the others keep their order. */
export function moved(board: readonly Widget[], from: number, to: number): Widget[] {
  const next = [...board];
  const [w] = next.splice(from, 1);
  if (w) next.splice(Math.max(0, Math.min(to, next.length)), 0, w);
  return next;
}
