import type { Traffic } from "@/contract/types";
import type { Tone } from "@/lib/status-core";
import { errorTone } from "@/lib/traffic-core";

// The Overview's numbers about what visitors get: the traffic of the whole fleet over the last day, hour by hour. Pure: the page
// reads the traffic of each server and hands it here.

const HOUR = 3600_000;
export const HOURS = 24;

/** What one server's proxy served over the last day, or why it says nothing. */
export interface ServerTraffic {
  server: { id: string; name: string };
  traffic?: Traffic;
}

/** One hour of traffic. */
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
