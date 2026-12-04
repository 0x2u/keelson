"use client";

import { useRef, useState } from "react";
import { StreamState, streamView, useEventStream, usePageVisible } from "@/components/kit/live";
import { Meter, Sparkline, Stat, STAT_GROUP } from "@/components/ui/data";
import { Skeleton } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { RelativeTime } from "@/components/ui/time";
import type { StatsSample } from "@/contract/types";
import { formatBytes } from "@/lib/format";
import { cn } from "@/lib/utils";

/** About a minute: the agent samples once a second. */
const HISTORY = 60;
const EVENTS = ["stats", "end", "error"] as const;
const TERMINAL = ["end"] as const;

interface Sample extends StatsSample {
  /** Bytes per second since the previous sample. */
  rx_rate: number;
  tx_rate: number;
}

function isStats(data: unknown): data is StatsSample {
  return typeof data === "object" && data !== null && "cpu_percent" in data && "mem_usage" in data;
}

/** The live CPU, memory, network and processes of a container, through the dashboard's stream proxy, as tiles with the last minute drawn under each. */
export function LiveStats({ url, running, subject }: { url: string; running: boolean; subject: string }) {
  const [samples, setSamples] = useState<Sample[]>([]);
  const previous = useRef<Sample | undefined>(undefined);
  const visible = usePageVisible();

  const { status, reconnecting } = useEventStream(
    url,
    EVENTS,
    (event, data) => {
      if (event !== "stats" || !isStats(data)) return;
      const last = previous.current;
      const seconds = last ? (Date.parse(data.time) - Date.parse(last.time)) / 1000 : 0;
      const rate = (current: number, before: number | undefined) => (seconds > 0 && before !== undefined ? Math.max(0, (current - before) / seconds) : 0);
      const next: Sample = { ...data, rx_rate: rate(data.net_rx_bytes, last?.net_rx_bytes), tx_rate: rate(data.net_tx_bytes, last?.net_tx_bytes) };
      previous.current = next;
      setSamples((prev) => [...prev, next].slice(-HISTORY));
    },
    TERMINAL,
    { enabled: visible && running, autoReconnect: true },
  );

  if (!running) {
    return (
      <div className="flex items-center gap-3 rounded-xl bg-surface px-5 py-4 text-[13px] text-muted shadow-card">
        <ICONS.cpu className="size-4 text-faint" aria-hidden />
        No live stats. Stats are sampled while the container runs: start it to see CPU, memory, network and processes.
      </div>
    );
  }

  const view = streamView(status, reconnecting, visible);
  const now = samples[samples.length - 1];
  // Values are dimmed whenever the stream is not delivering them.
  const stale = status !== "live" || !visible;

  const head = (
    <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1">
      <StreamState view={view} subject={`Stats of ${subject}`} />
      {now && stale && (
        <span className="text-xs text-faint">
          Showing the last values, sampled <RelativeTime at={now.time} />.
        </span>
      )}
      {!now && <span className="text-xs text-faint">{status === "disconnected" || status === "ended" ? "No sample was received before the stream stopped." : "Waiting for the first sample."}</span>}
    </div>
  );

  if (!now) {
    return (
      <div>
        {head}
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4" aria-hidden>
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-36 rounded-xl" />
          ))}
        </div>
      </div>
    );
  }

  const cpu = samples.map((s) => s.cpu_percent);
  const mem = samples.map((s) => s.mem_usage);
  const net = samples.map((s) => s.rx_rate + s.tx_rate);
  const hasLimit = now.mem_limit > 0;
  const memTone = now.mem_percent >= 95 ? "danger" : now.mem_percent >= 85 ? "warning" : undefined;

  return (
    <div>
      {head}
      <div className={cn(STAT_GROUP, "transition-opacity", stale && "opacity-60")}>
        <Stat
          label="CPU"
          value={now.cpu_percent.toFixed(1)}
          unit="%"
          hint="100 % is one core"
          chart={<Sparkline values={cpu} max={Math.max(5, Math.max(...cpu) * 1.25)} tone="accent" label="CPU usage, last minute" />}
        />
        <Stat
          label="Memory"
          tone={memTone}
          value={formatBytes(now.mem_usage)}
          hint={hasLimit ? `${now.mem_percent.toFixed(1)} % of ${formatBytes(now.mem_limit)}` : "No memory limit set"}
          chart={
            <div className="grid gap-2">
              {hasLimit && <Meter value={now.mem_usage} max={now.mem_limit} size="sm" label="Memory used of the limit" className="mx-4 w-auto" />}
              <Sparkline values={mem} max={Math.max(...mem) * 1.25} tone="info" label="Memory usage, last minute" />
            </div>
          }
        />
        <Stat
          label="Network"
          value={`${formatBytes(now.rx_rate + now.tx_rate)}/s`}
          hint={
            <>
              {formatBytes(now.rx_rate)}/s in · {formatBytes(now.tx_rate)}/s out
              <span className="block text-faint">
                total {formatBytes(now.net_rx_bytes)} in, {formatBytes(now.net_tx_bytes)} out
              </span>
            </>
          }
          chart={<Sparkline values={net} tone="success" label="Network throughput, last minute" />}
        />
        <Stat label="Processes" value={String(now.pids)} hint="PIDs in the container" />
      </div>
    </div>
  );
}
