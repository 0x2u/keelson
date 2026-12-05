import type { Traffic, TrafficRange, TrafficTotals } from "@/contract/types";
import type { Tone } from "@/lib/status-core";

// What the proxy served, as the pages show it (from GET /v2/traffic): the ranges, the numbers in words, and how worrying an
// error rate is next to the alert threshold of the server.

export const TRAFFIC_RANGES: readonly TrafficRange[] = ["1h", "24h", "7d", "30d"];

export function parseTrafficRange(v: string | string[] | undefined): TrafficRange {
  return TRAFFIC_RANGES.find((r) => r === v) ?? "24h";
}

const SECONDS: Record<TrafficRange, number> = { "1h": 3600, "24h": 24 * 3600, "7d": 7 * 24 * 3600, "30d": 30 * 24 * 3600 };
export const trafficRangeSeconds = (r: TrafficRange) => SECONDS[r];

/** Requests per minute over a step of `stepSeconds`. */
export const perMinute = (requests: number, stepSeconds: number) => (stepSeconds > 0 ? (requests * 60) / stepSeconds : 0);

/** A count in a few characters: 2.5, 950, 9.5k, 12k, 1.2M (a rate under 10 keeps a decimal). */
export function compactCount(n: number): string {
  if (n < 10) return String(Math.round(n * 10) / 10);
  if (n < 1000) return String(Math.round(n));
  if (n < 1_000_000) return `${n < 10_000 ? (n / 1000).toFixed(1) : Math.round(n / 1000)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

/** A latency: "4 ms", "120 ms", "1.4 s"; a dash when nothing was served. */
export function formatMs(ms: number, requests = 1): string {
  if (requests === 0) return "–";
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

/** A share in percent: one decimal under 10. */
export const formatPercent = (p: number) => `${p < 10 ? p.toFixed(1) : Math.round(p)}%`;

/** How an error rate reads next to the server's threshold: danger at or above it, warning above half of it. */
export function errorTone(t: Pick<TrafficTotals, "requests" | "error_percent">, alertPercent: number): Tone {
  if (t.requests === 0) return "muted";
  if (t.error_percent >= alertPercent) return "danger";
  if (t.error_percent >= alertPercent / 2) return "warning";
  return "success";
}

/** Why there is no traffic to show, or undefined when there is some (or the access log is read and simply quiet). */
export function trafficGap(t: Traffic): { title: string; text: string } | undefined {
  if (!t.source.access_log)
    return {
      title: "The proxy keeps no access log",
      text: "Traffic comes from the access log of the proxy. Set platform.proxy.access_log in the server's file (for a Caddy in a container, a directory mounted at the same path for Caddy and the agent, such as /var/log/caddy/access.log), and the agent starts counting the requests.",
    };
  if (!t.source.reading) return { title: "The access log is not read", text: `${t.source.access_log}: ${t.source.error ?? "the agent cannot open it"}.` };
  if (t.points.length === 0) return { title: "No request yet", text: `The agent reads ${t.source.access_log}; the first requests show here within a minute.` };
  return undefined;
}
