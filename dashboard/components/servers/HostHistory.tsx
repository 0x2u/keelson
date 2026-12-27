import type { HostHistory as History } from "@/contract/types";
import { ChartsSkeleton } from "@/components/servers/ServerSkeleton";
import { Chart, CoverageNote, NoChart, RangeNav, type ChartAbout } from "@/components/servers/StatsHistory";
import { Card } from "@/components/ui/card";
import { Callout, EmptyState } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { Section } from "@/components/ui/page";
import type { Loaded } from "@/lib/data";
import { formatBytes } from "@/lib/format";
import { coverage, forecastTitle, forecastTone, niceMax, rangeSeconds, withValue, type Range } from "@/lib/history-core";
import { METRICS, type MachineMetric } from "@/lib/monitoring-core";
import { serverTabHref } from "@/lib/nav-core";

const percent = (v: number) => `${v < 10 ? v.toFixed(1) : Math.round(v)}%`;

/** One measure of the machine from its history; `to` is now, in milliseconds. */
export function HostChart({ metric, history, range, to, about }: { metric: MachineMetric; history: History; range: Range; to: number; about?: ChartAbout }) {
  const { points, step_seconds: step, cpus } = history;
  const shared = { about, from: to - rangeSeconds(range) * 1000, to, gap: step * 3 * 1000, range };
  const title = METRICS[metric].label;
  const known = withValue(points, metric === "load" ? "load" : metric === "memory" ? "mem_percent" : "disk_percent");
  if (known.length === 0) return <NoChart title={title} about={about}>Not available on this server.</NoChart>;
  if (metric === "load") {
    const peak = Math.max(...known.map((p) => (p.load_max ?? p.load ?? 0) / cpus));
    return <Chart title={title} points={known} pick={(p) => ({ avg: (p.load ?? 0) / cpus, peak: (p.load_max ?? p.load ?? 0) / cpus })} max={niceMax(peak, 1)} format={(v) => v.toFixed(2)} {...shared} />;
  }
  if (metric === "memory") return <Chart title={title} points={known} pick={(p) => ({ avg: p.mem_percent ?? 0, peak: p.mem_percent_max ?? p.mem_percent ?? 0 })} max={100} format={percent} {...shared} />;
  return <Chart title={title} points={known} pick={(p) => ({ avg: p.disk_percent ?? 0, peak: p.disk_percent_max ?? p.disk_percent ?? 0 })} max={100} format={percent} {...shared} />;
}

/** Load, memory and disk of the machine over a day, a week or a month, from what the agent recorded. */
export async function HostHistory({ serverId, range, history }: { serverId: string; range: Range; history: Promise<Loaded<History>> }) {
  const result = await history;
  const to = Date.now(); // eslint-disable-line react-hooks/purity -- a server component renders once per request
  const from = to - rangeSeconds(range) * 1000;

  let body;
  if (result.error !== undefined) {
    body = (
      <Callout tone="warning" title="The resource history could not be read">
        {result.error}
      </Callout>
    );
  } else if (result.data.points.length === 0) {
    body = (
      <Card>
        <EmptyState icon={<ICONS.history />} title="No samples yet" description="The server samples its resources every 30 seconds and keeps a day: the first points show up about a minute after it starts." />
      </Card>
    );
  } else {
    const { points, step_seconds: step, disk_forecast: forecast } = result.data;
    body = (
      <>
        <CoverageNote coverage={coverage(points, from, to, step)} />
        {forecast && forecastTone(forecast, to) !== undefined && (
          <Callout tone={forecastTone(forecast, to)} title={forecastTitle(forecast, to)} className="mb-4">
            It fills by {formatBytes(forecast.bytes_per_day)} a day, and {formatBytes(forecast.free)} are free.
          </Callout>
        )}
        <div className="grid gap-4 lg:grid-cols-3">
          <HostChart metric="load" history={result.data} range={range} to={to} />
          <HostChart metric="memory" history={result.data} range={range} to={to} />
          <HostChart metric="disk" history={result.data} range={range} to={to} />
        </div>
      </>
    );
  }

  return (
    <Section
      title="Resources over time"
      description="Load is the 1 minute average per CPU: 1.00 means every CPU is busy. Memory leaves out what can be reclaimed. The pale line is the peak inside each point."
      actions={<RangeNav label="Resources range" href={(r) => `${serverTabHref(serverId, "system")}?range=${r}`} range={range} />}
    >
      {body}
    </Section>
  );
}

/** Placeholder with the section's geometry. */
export function HostHistorySkeleton() {
  return <ChartsSkeleton charts={3} />;
}
