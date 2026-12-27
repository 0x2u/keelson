import Link from "next/link";
import type { ReactNode } from "react";
import type { StatsHistory as History } from "@/contract/types";
import { Card } from "@/components/ui/card";
import { Callout, EmptyState } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { Section } from "@/components/ui/page";
import { SEGMENT, SEGMENTS, segmentTone } from "@/components/ui/segments";
import { RelativeTime } from "@/components/ui/time";
import type { Loaded } from "@/lib/data";
import { formatBytes } from "@/lib/format";
import { RANGES, coverage, niceMax, rangeSeconds, shape, type Coverage, type Range } from "@/lib/history-core";
import type { ServiceMetric } from "@/lib/monitoring-core";
import { cn } from "@/lib/utils";

const WIDTH = 600;
const HEIGHT = 120;

function ago(seconds: number): string {
  if (seconds >= 86400) return `${Math.round(seconds / 86400)} d ago`;
  return seconds >= 3600 ? `${Math.round(seconds / 3600)} h ago` : `${Math.round(seconds / 60)} min ago`;
}

export interface ChartAbout {
  label: string;
  href: string;
}

/** The name of a chart, after what it is about when the page does not say. */
function ChartTitle({ title, about }: { title: string; about?: ChartAbout }) {
  return (
    <span className="min-w-0 text-[13px] font-medium text-fg">
      {about && (
        <>
          <Link href={about.href} className="text-muted hover:text-fg hover:underline">
            {about.label}
          </Link>
          <span className="text-faint"> · </span>
        </>
      )}
      {title}
    </span>
  );
}

/** A chart's place when there is nothing to draw, with why. */
export function NoChart({ title, about, children }: { title: string; about?: ChartAbout; children: ReactNode }) {
  return (
    <div className="flex min-h-48 min-w-0 flex-col justify-between rounded-xl bg-surface p-4 shadow-card">
      <ChartTitle title={title} about={about} />
      <p className="text-[13px] text-muted [overflow-wrap:anywhere]">{children}</p>
    </div>
  );
}

/** One chart in a card: the average line over its area, the pale peak line, three gridlines, the average and the peak in words. */
export function Chart<P extends { time: string }>({
  title,
  about,
  points,
  pick,
  max,
  format,
  from,
  to,
  gap,
  range,
}: {
  title: string;
  /** What the chart is about, on a page that mixes several things. */
  about?: ChartAbout;
  points: P[];
  pick: (p: P) => { avg: number; peak: number };
  max: number;
  format: (v: number) => string;
  from: number;
  to: number;
  gap: number;
  /** Names the range in the chart's description ("24h"); the axis is laid out over [from, to]. */
  range: string;
}) {
  const s = shape(points, pick, from, to, max, WIDTH, HEIGHT, gap);
  const avg = points.reduce((sum, p) => sum + pick(p).avg, 0) / points.length;
  const peak = Math.max(...points.map((p) => pick(p).peak));
  const runs = (str: string) => str.split(" | ");
  return (
    <figure className="min-w-0 rounded-xl bg-surface p-4 shadow-card">
      <figcaption className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <ChartTitle title={title} about={about} />
        <span className="text-xs text-muted tabular">
          avg <span className="font-medium text-fg">{format(avg)}</span> · peak <span className="font-medium text-fg">{format(peak)}</span>
        </span>
      </figcaption>
      <div className="relative mt-4 text-accent">
        <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" role="img" aria-label={`${title}${about ? ` of ${about.label}` : ""} over the last ${range}: average ${format(avg)}, peak ${format(peak)}`} className="h-32 w-full overflow-visible">
          {[0, 0.5, 1].map((f) => (
            <line key={f} x1="0" x2={WIDTH} y1={HEIGHT * f} y2={HEIGHT * f} stroke="var(--line-strong)" strokeDasharray="3 4" vectorEffect="non-scaling-stroke" />
          ))}
          {runs(s.area).map((a, i) => (
            <polygon key={`a${i}`} points={a} fill="currentColor" opacity="0.14" />
          ))}
          {runs(s.peak).map((p, i) => (
            <polyline key={`p${i}`} points={p} fill="none" stroke="currentColor" opacity="0.35" strokeWidth="1" vectorEffect="non-scaling-stroke" />
          ))}
          {runs(s.line).map((l, i) => (
            <polyline key={`l${i}`} points={l} fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          ))}
        </svg>
        <span className="pointer-events-none absolute top-0 left-0 -translate-y-1/2 rounded bg-surface pr-1.5 text-[11px] text-faint tabular">{format(max)}</span>
      </div>
      <div className="mt-2 flex justify-between text-[11px] text-faint">
        <span>{ago((to - from) / 1000)}</span>
        <span>now</span>
      </div>
    </figure>
  );
}

/** The switch between ranges (24h / 7d / 30d by default): links, so the range lives in the address and the page keeps its scroll. */
export function RangeNav<R extends string = Range>({ label, href, range, ranges = RANGES as unknown as readonly R[] }: { label: string; href: (r: R) => string; range: R; ranges?: readonly R[] }) {
  return (
    <nav aria-label={label} className={SEGMENTS}>
      {ranges.map((r) => (
        <Link
          key={r}
          href={href(r)}
          scroll={false}
          aria-current={r === range ? "true" : undefined}
          className={cn(SEGMENT, "tabular", segmentTone(r === range))}
        >
          {r}
        </Link>
      ))}
    </nav>
  );
}

/** Says that a chart is short on data (recording only just began, or began part-way through the range) rather than leaving it to look like a quiet machine. */
export function CoverageNote({ coverage: c }: { coverage: Coverage }) {
  if (c.kind === "starting") {
    return (
      <p className="mb-3 text-xs text-muted">
        Recording started <RelativeTime at={c.since} />: only a few samples so far, the charts fill in as more arrive.
      </p>
    );
  }
  if (c.kind === "partial") {
    return (
      <p className="mb-3 text-xs text-muted">
        Recorded since <RelativeTime at={c.since} />: nothing earlier is available.
      </p>
    );
  }
  return null;
}

/** One measure of a service from its history; `history` has points. `to` is now, in milliseconds. */
export function ServiceChart({ metric, history, range, to, about }: { metric: ServiceMetric; history: History; range: Range; to: number; about?: ChartAbout }) {
  const { points, step_seconds: step } = history;
  const shared = { points, about, from: to - rangeSeconds(range) * 1000, to, gap: step * 3 * 1000, range };
  if (metric === "service_cpu") return <Chart title="CPU" pick={(p) => ({ avg: p.cpu_percent, peak: p.cpu_max })} max={niceMax(Math.max(...points.map((p) => p.cpu_max)), 10)} format={(v) => `${v < 10 ? v.toFixed(1) : Math.round(v)}%`} {...shared} />;
  return <Chart title="Memory" pick={(p) => ({ avg: p.mem_usage, peak: p.mem_max })} max={Math.max(Math.max(...points.map((p) => p.mem_max)) * 1.15, 1 << 20)} format={formatBytes} {...shared} />;
}

/** CPU and memory of a service over a day, a week or a month, from what the agent recorded: across its deployments. */
export async function StatsHistory({ href, range, history, title = "History" }: { href: (r: Range) => string; range: Range; history: Promise<Loaded<History>>; title?: string }) {
  const result = await history;
  const to = Date.now(); // eslint-disable-line react-hooks/purity -- a server component renders once per request
  const from = to - rangeSeconds(range) * 1000;

  let body;
  if (result.error !== undefined) {
    body = (
      <Callout tone="warning" title="The history could not be read">
        {result.error}
      </Callout>
    );
  } else if (result.data.points.length === 0) {
    body = (
      <Card>
        <EmptyState icon={<ICONS.history />} title="No samples yet" description="The agent samples every running container every 30 seconds. A service that has just started shows up after its first sample." />
      </Card>
    );
  } else {
    const { points, step_seconds: step } = result.data;
    body = (
      <>
        <CoverageNote coverage={coverage(points, from, to, step)} />
        <div className="grid gap-4 lg:grid-cols-2">
          <ServiceChart metric="service_cpu" history={result.data} range={range} to={to} />
          <ServiceChart metric="service_memory" history={result.data} range={range} to={to} />
        </div>
      </>
    );
  }

  return (
    <Section title={title} description="CPU is in percent of one core. The pale line is the peak inside each point." actions={<RangeNav label="History range" href={href} range={range} />}>
      {body}
    </Section>
  );
}
