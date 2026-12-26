import type { ReactNode } from "react";
import { Meter } from "@/components/ui/data";
import type { ServerRow } from "@/lib/servers-view-core";
import { formatBytes } from "@/lib/format";
import type { Tone } from "@/lib/status-core";
import { cn } from "@/lib/utils";

/** The bar at the top of a pane of the console: what it holds, and its own switches at the right. */
export function PaneBar({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("flex min-h-10 shrink-0 items-center gap-3 border-b bg-surface px-3", className)}>{children}</div>;
}

const FIGURE: Record<Tone, string> = { success: "text-muted", warning: "text-warning-text", danger: "text-danger-text", info: "text-muted", muted: "text-faint" };

interface Level {
  id: string;
  label: string;
  figure: string;
  detail: string;
  percent: number;
  /** Where normal ends, on the same scale. */
  limit: number;
  tone: Tone;
}

/** The levels of a machine, each with where its normal range ends (lib/health-core): nothing for one it does not say. */
export function levelsOf(row: Pick<ServerRow, "load" | "memory" | "disk">): Level[] {
  const { load, memory, disk } = row;
  const used = disk ? disk.total - disk.free : 0;
  const full = disk ? Math.round((used / Math.max(1, disk.total)) * 100) : 0;
  return [
    ...(load ? [{ id: "load", label: "Load", figure: load.one.toFixed(2), detail: `${load.one.toFixed(2)} on ${load.cpus} CPU${load.cpus === 1 ? "" : "s"}`, percent: Math.min(100, load.perCpu * 50), limit: 50, tone: load.tone }] : []),
    ...(memory ? [{ id: "memory", label: "Memory", figure: `${memory.percent}%`, detail: `${formatBytes(memory.used)} of ${formatBytes(memory.total)}`, percent: memory.percent, limit: 85, tone: memory.tone }] : []),
    ...(disk ? [{ id: "disk", label: "Disk", figure: `${full}%`, detail: `${formatBytes(disk.free)} free of ${formatBytes(disk.total)}`, percent: full, limit: 85, tone: disk.tone }] : []),
  ];
}

/** The levels of a machine in a line, for the head of its rows. */
export function LevelStrip({ row, className }: { row: Pick<ServerRow, "load" | "memory" | "disk">; className?: string }) {
  return (
    <div className={cn("flex items-center gap-5", className)}>
      {levelsOf(row).map((l) => (
        <div key={l.id} className="flex items-center gap-2" title={`${l.label}: ${l.detail}`}>
          <span className="narrow text-xs text-faint">{l.label}</span>
          <Meter value={Math.round(l.percent)} tone={l.tone} limit={l.limit} size="sm" label={`${l.label}: ${l.detail}`} className="w-16" />
          <span className={cn("w-9 text-right text-xs tabular", FIGURE[l.tone])}>{l.figure}</span>
        </div>
      ))}
    </div>
  );
}

/** The same one under the other, with the figure in full. */
export function LevelList({ row }: { row: Pick<ServerRow, "load" | "memory" | "disk"> }) {
  return (
    <div className="grid gap-3">
      {levelsOf(row).map((l) => (
        <div key={l.id}>
          <div className="mb-1.5 flex items-baseline justify-between gap-3 text-[13px]">
            <span className="text-muted">{l.label}</span>
            <span className={cn("tabular", l.tone === "warning" || l.tone === "danger" ? FIGURE[l.tone] : "text-fg")}>{l.detail}</span>
          </div>
          <Meter value={Math.round(l.percent)} tone={l.tone} limit={l.limit} label={`${l.label}: ${l.detail}`} />
        </div>
      ))}
    </div>
  );
}
