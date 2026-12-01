"use client";

import { useRef, useState } from "react";
import { ConnectionState, connectionView } from "@/components/ConnectionState";
import { RelativeTime } from "@/components/relative-time";
import { Meter } from "@/components/servers/ledger";
import { Skeleton } from "@/components/ui/skeleton";
import { useEventStream, usePageVisible } from "@/components/useEventStream";
import type { StatsSample } from "@/contract/types";
import { formatBytes } from "@/lib/format";
import { cn } from "@/lib/utils";

const HISTORY = 60; // about a minute: the agent samples once a second
const EVENTS = ["stats", "end", "error"] as const;

interface Sample extends StatsSample {
  /** Bytes per second since the previous sample. */
  rx_rate: number;
  tx_rate: number;
}

function isStats(data: unknown): data is StatsSample {
  return typeof data === "object" && data !== null && "cpu_percent" in data && "mem_usage" in data;
}

const WIDTH = 240;
const HEIGHT = 40;

/** The last HISTORY samples as a line with a soft fill, drawn in the current text colour. New samples enter from the right. */
function Sparkline({ values, max, label, className }: { values: number[]; max: number; label: string; className?: string }) {
  const top = Math.max(max, 1e-9);
  const offset = HISTORY - values.length;
  const points = values.map((v, i) => {
    const x = ((offset + i) / (HISTORY - 1)) * WIDTH;
    const y = HEIGHT - 2 - (Math.min(v, top) / top) * (HEIGHT - 4);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const first = points[0]?.split(",")[0] ?? "0";
  const lastX = points[points.length - 1]?.split(",")[0] ?? "0";
  return (
    <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" role="img" aria-label={label} className={cn("h-10 w-full", className)}>
      {points.length > 1 && (
        <>
          <polygon points={`${first},${HEIGHT} ${points.join(" ")} ${lastX},${HEIGHT}`} fill="currentColor" opacity="0.06" />
          <polyline points={points.join(" ")} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        </>
      )}
    </svg>
  );
}

/** One reading as a row: its name, the value and a line of detail, and what draws it over the last minute. */
function Reading({ title, value, sub, stale, children }: { title: string; value: string; sub?: string; stale: boolean; children?: React.ReactNode }) {
  return (
    <div className={cn("grid min-h-12 grid-cols-[5.5rem_minmax(0,1fr)] items-center gap-x-4 gap-y-1 px-4 py-2 text-sm sm:grid-cols-[7rem_minmax(0,1fr)_10rem]", stale && "opacity-60")}>
      <dt className="text-muted-foreground">{title}</dt>
      <dd className="min-w-0 tabular">
        {value}
        {sub && <span className="text-muted-foreground"> · {sub}</span>}
      </dd>
      <div className="col-start-2 sm:col-start-3 sm:row-start-1">{children}</div>
    </div>
  );
}

/** The live CPU, memory, network and processes of a service's container, through the dashboard's stream proxy. `service` is "project/service@env". */
export function LiveStats({ serverId, service, running }: { serverId: string; service: string; running: boolean }) {
  const [samples, setSamples] = useState<Sample[]>([]);
  const previous = useRef<Sample | undefined>(undefined);
  const visible = usePageVisible();

  const { status, reconnecting } = useEventStream(
    `/api/servers/${serverId}/services/${encodeURIComponent(service)}/stats`,
    EVENTS,
    (event, data) => {
      if (event !== "stats" || !isStats(data)) return;
      const last = previous.current;
      const seconds = last ? (Date.parse(data.time) - Date.parse(last.time)) / 1000 : 0;
      const rate = (current: number, before: number | undefined) =>
        seconds > 0 && before !== undefined ? Math.max(0, (current - before) / seconds) : 0;
      const next: Sample = {
        ...data,
        rx_rate: rate(data.net_rx_bytes, last?.net_rx_bytes),
        tx_rate: rate(data.net_tx_bytes, last?.net_tx_bytes),
      };
      previous.current = next;
      setSamples((prev) => [...prev, next].slice(-HISTORY));
    },
    ["end"],
    { enabled: visible && running, autoReconnect: true },
  );

  if (!running) {
    return (
      <p className="text-sm text-muted-foreground">No live stats. Stats are sampled while the container runs: start it to see CPU, memory, network and processes.</p>
    );
  }

  const view = connectionView(status, reconnecting, visible);
  const now = samples[samples.length - 1];
  // Values are shown dimmed whenever the stream is not delivering them.
  const stale = status !== "live" || !visible;

  if (!now) {
    return (
      <div className="space-y-3">
        <ConnectionState view={view} subject="Stats stream" />
        <div className="divide-y overflow-hidden rounded-lg border" aria-hidden>
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="flex h-12 items-center px-4">
              <Skeleton className="h-4 w-64 max-w-full" />
            </div>
          ))}
        </div>
        <p className="text-sm text-muted-foreground">
          {status === "disconnected" || status === "ended" ? "No sample was received before the stream stopped." : "Waiting for the first sample."}
        </p>
      </div>
    );
  }

  const cpu = samples.map((s) => s.cpu_percent);
  const mem = samples.map((s) => s.mem_usage);
  const hasLimit = now.mem_limit > 0;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <ConnectionState view={view} subject="Stats stream" />
        {stale && (
          <span className="text-xs text-muted-foreground">
            Showing the last values, sampled <RelativeTime at={now.time} />.
          </span>
        )}
      </div>
      <dl className="divide-y overflow-hidden rounded-lg border bg-card">
        <Reading title="CPU" value={`${now.cpu_percent.toFixed(1)} %`} sub="100 % is one core" stale={stale}>
          <Sparkline values={cpu} max={Math.max(5, Math.max(...cpu) * 1.25)} label="CPU usage, last minute" className="text-foreground/70" />
        </Reading>
        <Reading
          title="Memory"
          value={formatBytes(now.mem_usage)}
          sub={hasLimit ? `${now.mem_percent.toFixed(1)} % of ${formatBytes(now.mem_limit)}` : "No memory limit set"}
          stale={stale}
        >
          {hasLimit ? (
            <Meter used={now.mem_usage} total={now.mem_limit} tone={now.mem_percent >= 95 ? "danger" : now.mem_percent >= 85 ? "warning" : "success"} label="Memory used of the limit" />
          ) : (
            <Sparkline values={mem} max={Math.max(...mem) * 1.25} label="Memory usage, last minute" className="text-foreground/70" />
          )}
        </Reading>
        <Reading title="Network" value={`${formatBytes(now.rx_rate)}/s in, ${formatBytes(now.tx_rate)}/s out`} sub={`total ${formatBytes(now.net_rx_bytes)} in, ${formatBytes(now.net_tx_bytes)} out`} stale={stale} />
        <Reading title="Processes" value={String(now.pids)} sub="PIDs in the container" stale={stale} />
      </dl>
    </div>
  );
}
