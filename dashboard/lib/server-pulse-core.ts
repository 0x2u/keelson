import type { HostHealth, HostHistory, System, Traffic } from "@/contract/types";
import { formatBytes } from "@/lib/format";
import { formatUptime, loadTone, usageTone } from "@/lib/health-core";
import type { Tone } from "@/lib/status-core";
import { compactCount, errorTone, formatMs, formatPercent, perMinute, trafficGap } from "@/lib/traffic-core";

/** One gauge of a server on the Overview: what it reads, how full it is, and the colour that says whether to look. */
export interface Gauge {
  key: "load" | "memory" | "disk";
  label: string;
  /** What is shown next to the label: "0.42 / 4 CPUs", "3.1 of 7.6 GiB". */
  text: string;
  /** 0 to 100. */
  percent: number;
  tone: Tone;
  /** The last day, as the percentages the line is drawn from; absent without the history. */
  series?: number[];
}

/** The load, the memory and the disk of a machine, from what the agent last reported. A figure the agent could not read has no gauge. */
export function gauges(system: System | undefined, history?: HostHistory): Gauge[] {
  if (system === undefined) return [];
  const { host } = system;
  const out: Gauge[] = [];
  const cpus = history?.cpus || host.cpus || 1;
  const pick = (f: (p: HostHistory["points"][number]) => number | undefined) => history?.points.map(f).filter((v): v is number => typeof v === "number");
  if (host.load) {
    const perCpu = host.load.one / Math.max(1, host.cpus);
    out.push({
      key: "load",
      label: "Load",
      text: `${host.load.one.toFixed(2)} on ${host.cpus} CPU${host.cpus === 1 ? "" : "s"}`,
      percent: Math.min(100, Math.round(perCpu * 100)),
      tone: loadTone(host.load.one, host.cpus),
      series: pick((p) => (p.load === undefined ? undefined : Math.min(100, Math.round((p.load / cpus) * 100)))),
    });
  }
  if (host.memory && host.memory.total > 0) {
    const used = host.memory.total - host.memory.available;
    out.push({
      key: "memory",
      label: "Memory",
      text: `${formatBytes(used)} of ${formatBytes(host.memory.total)}`,
      percent: Math.round((used / host.memory.total) * 100),
      tone: usageTone(used, host.memory.total),
      series: pick((p) => p.mem_percent),
    });
  }
  if (host.disk && host.disk.total > 0) {
    const used = host.disk.total - host.disk.free;
    out.push({
      key: "disk",
      label: "Disk",
      text: `${formatBytes(used)} of ${formatBytes(host.disk.total)}`,
      percent: Math.round((used / host.disk.total) * 100),
      tone: usageTone(used, host.disk.total),
      series: pick((p) => p.disk_percent),
    });
  }
  return out;
}

/** The uptime of the machine in a few words, or undefined when the agent does not say. */
export function uptimeText(system: System | undefined): string | undefined {
  const s = system?.host.uptime_seconds;
  return s === undefined ? undefined : `up ${formatUptime(s)}`;
}

/** The machine's own checks in one badge: the worst level, counted; unknown ones are not a problem. */
export function healthBadge(health: HostHealth | undefined): { tone: Tone; text: string } | undefined {
  if (health === undefined) return undefined;
  const n = (s: "critical" | "warn") => health.checks.filter((c) => c.status === s).length;
  const critical = n("critical");
  const warn = n("warn");
  if (critical > 0) return { tone: "danger", text: `${critical + warn} to do, ${critical} now` };
  if (warn > 0) return { tone: "warning", text: `${warn} to do soon` };
  return { tone: "success", text: "Machine checks fine" };
}

/** What the proxy served over the range, said once for a server: the rate, the share of errors and the slow tail, or why there is nothing. */
export type TrafficLine =
  | { kind: "gap"; title: string; text: string }
  | { kind: "traffic"; requests: string; rate: string; errors: string; latency: string; tone: Tone; series: number[] };

export function trafficLine(t: Traffic): TrafficLine {
  const gap = trafficGap(t);
  if (gap !== undefined) return { kind: "gap", ...gap };
  const rate = perMinute(t.totals.requests, t.step_seconds * Math.max(1, t.points.length));
  return {
    kind: "traffic",
    requests: `${compactCount(t.totals.requests)} requests`,
    rate: `${rate < 10 ? rate.toFixed(1) : Math.round(rate)} / min`,
    errors: `${formatPercent(t.totals.error_percent)} errors`,
    latency: `p95 ${formatMs(t.totals.p95_ms, t.totals.requests)}`,
    tone: errorTone(t.totals, t.alert_percent),
    series: t.points.map((p) => perMinute(p.requests, t.step_seconds)),
  };
}
