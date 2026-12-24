import type { Ref, ServiceView, Traffic } from "@/contract/types";
import { firstLine } from "@/lib/attention-core";
import { servicesOf, type ServerSnapshot } from "@/lib/fleet-cache-core";
import { canRunServices } from "@/lib/machine-core";
import { serviceHref } from "@/lib/nav-core";
import { serviceStatus, type StatusView, type Tone } from "@/lib/status-core";
import { errorTone } from "@/lib/traffic-core";

// The Overview's numbers about what visitors get: the traffic of the whole fleet over the last day, hour by hour, and each
// application with its own share of it. Pure: the pages read the traffic of each server and hand it here.

const HOUR = 3600_000;
export const HOURS = 24;

/** What one server's proxy served over the last day, or why it says nothing. */
export interface ServerTraffic {
  server: { id: string; name: string };
  traffic?: Traffic;
}

/** One hour of traffic, the fleet's or a service's. */
export interface Hour {
  from: number;
  requests: number;
  errors: number;
  /** The slowest p95 among the proxies that served in the hour, in ms; null without a request. */
  p95: number | null;
  /** What its share of errors is worth, by the same rule as the day's. */
  tone: Tone;
}

export interface TrafficSummary {
  requests: number;
  errors: number;
  errorPercent: number;
  /** The slowest p95 of the proxies over the day, in ms: one figure per proxy cannot be merged into a fleet percentile. */
  p95: number | null;
  p50: number | null;
  /** HOURS hours, oldest first, the last one the current hour. */
  hours: Hour[];
  tone: Tone;
}

export interface FleetTraffic extends TrafficSummary {
  /** Servers whose proxy keeps an access log that the agent reads. */
  reading: number;
  /** Servers that serve services but keep no access log: their visitors are not counted. */
  silent: { id: string; name: string }[];
}

function emptyHours(now: number): Hour[] {
  const start = now - (HOURS - 1) * HOUR - (now % HOUR);
  return Array.from({ length: HOURS }, (_, i) => ({ from: start + i * HOUR, requests: 0, errors: 0, p95: null, tone: "muted" }));
}

/** Adds points (any step) into the hours they fall in; points older than the first hour are left out. */
function addPoints(hours: Hour[], points: Traffic["points"]) {
  const start = hours[0].from;
  for (const p of points) {
    const i = Math.floor((Date.parse(p.time) - start) / HOUR);
    if (i < 0 || i >= hours.length || p.requests === 0) continue;
    hours[i].requests += p.requests;
    hours[i].errors += p.status_5xx;
    hours[i].p95 = Math.max(hours[i].p95 ?? 0, p.p95_ms);
  }
}

function summary(hours: Hour[], parts: { requests: number; status_5xx: number; p95_ms: number; p50_ms: number }[], alertPercent: number): TrafficSummary {
  const requests = parts.reduce((n, t) => n + t.requests, 0);
  const errors = parts.reduce((n, t) => n + t.status_5xx, 0);
  const served = parts.filter((t) => t.requests > 0);
  const errorPercent = requests > 0 ? (errors * 100) / requests : 0;
  return {
    requests,
    errors,
    errorPercent,
    p95: served.length > 0 ? Math.max(...served.map((t) => t.p95_ms)) : null,
    p50: served.length > 0 ? Math.max(...served.map((t) => t.p50_ms)) : null,
    hours: hours.map((h) => ({ ...h, tone: errorTone({ requests: h.requests, error_percent: h.requests > 0 ? (h.errors * 100) / h.requests : 0 }, alertPercent) })),
    tone: errorTone({ requests, error_percent: errorPercent }, alertPercent),
  };
}

/** The traffic of every proxy together over the last day, or null when no server could be asked. */
export function fleetTraffic(servers: readonly ServerTraffic[], now: number): FleetTraffic | null {
  const read = servers.filter((s) => s.traffic !== undefined);
  if (read.length === 0) return null;
  const withLog = read.filter((s) => s.traffic?.source.access_log);
  const hours = emptyHours(now);
  for (const s of withLog) addPoints(hours, s.traffic!.points);
  const alert = Math.min(...read.map((s) => s.traffic!.alert_percent));
  return {
    ...summary(hours, withLog.map((s) => s.traffic!.totals), alert),
    reading: withLog.length,
    silent: read.filter((s) => !s.traffic?.source.access_log).map((s) => s.server),
  };
}

/** The applications: what visitors get. Jobs and databases have no traffic and their page is the project's. */
const APPLICATION_KINDS: Record<string, true> = { container: true, static: true, files: true };
const PROBLEM: Record<string, true> = { down: true, degraded: true, blocked: true, stale: true };

export interface ServiceRow {
  key: string;
  ref: Ref;
  server: { id: string; name: string };
  href: string;
  view: StatusView;
  /** What serves; null when nothing was deployed. */
  version: string | null;
  /** The first name visitors reach it by, and how many more; null when it has none. */
  host: string | null;
  moreHosts: number;
  /** Why it is not fine, in one line; null when it is. */
  cause: string | null;
  at: string | null;
  problem: boolean;
  /** The day of traffic of the hosts that route to it; absent when its proxy keeps no log, or nothing routes to it. */
  traffic?: TrafficSummary;
}

const keyOf = (serverId: string, r: Ref) => `${serverId}|${r.project}/${r.service}@${r.env}`;

/**
 * Every application of the fleet with its state and its day of traffic: what is not fine first, then the busiest, then by
 * name. A server that does not answer shows what it last said, as not answering.
 */
export function serviceRows(snapshots: readonly Pick<ServerSnapshot, "server" | "reach" | "projects">[], traffic: readonly ServerTraffic[] | undefined, now: number): ServiceRow[] {
  const byService = new Map<string, { hours: Hour[]; totals: Traffic["totals"][]; alert: number }>();
  for (const s of traffic ?? []) {
    const t = s.traffic;
    if (!t?.source.access_log) continue;
    for (const h of t.hosts) {
      if (!h.service) continue;
      const key = keyOf(s.server.id, h.service);
      const entry = byService.get(key) ?? { hours: emptyHours(now), totals: [], alert: t.alert_percent };
      addPoints(entry.hours, h.points);
      entry.totals.push(h.totals);
      byService.set(key, entry);
    }
  }
  const reading = new Set((traffic ?? []).filter((s) => s.traffic?.source.access_log).map((s) => s.server.id));

  const rows: ServiceRow[] = [];
  for (const s of snapshots) {
    if (!canRunServices(s.server) || s.reach === "loading") continue;
    for (const svc of servicesOf(s)) {
      if (!Object.hasOwn(APPLICATION_KINDS, svc.kind)) continue;
      const key = keyOf(s.server.id, svc);
      const silent = s.reach === "down";
      const view: StatusView = silent ? { tone: "muted", label: "Not answering" } : serviceStatus(svc.state);
      const t = byService.get(key);
      rows.push({
        key,
        ref: { project: svc.project, service: svc.service, env: svc.env },
        server: s.server,
        href: serviceHref(svc),
        view,
        version: svc.version ?? null,
        host: svc.hosts[0] ?? null,
        moreHosts: Math.max(0, svc.hosts.length - 1),
        cause: silent ? null : causeOf(svc),
        at: svc.updated_at ?? svc.last_deployment?.finished_at ?? null,
        problem: !silent && Object.hasOwn(PROBLEM, svc.state),
        ...(t ? { traffic: summary(t.hours, t.totals, t.alert) } : reading.has(s.server.id) && svc.hosts.length > 0 ? { traffic: summary(emptyHours(now), [], 100) } : {}),
      });
    }
  }
  return rows.sort(
    (a, b) =>
      Number(b.problem) - Number(a.problem) ||
      (b.traffic?.requests ?? -1) - (a.traffic?.requests ?? -1) ||
      `${a.ref.project}/${a.ref.service}@${a.ref.env}`.localeCompare(`${b.ref.project}/${b.ref.service}@${b.ref.env}`),
  );
}

function causeOf(svc: ServiceView): string | null {
  if (!Object.hasOwn(PROBLEM, svc.state)) return null;
  const why = svc.state_reason ?? (svc.last_deployment?.status === "failed" ? svc.last_deployment.error : undefined);
  return why ? firstLine(why, 140) : null;
}
