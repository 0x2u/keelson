"use client";

import { CopyIcon, DownloadIcon } from "lucide-react";
import { memo } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/overlay";
import type { LogLevel } from "@/contract/types";
import { replicaLabel } from "@/lib/replicas-core";
import { cn } from "@/lib/utils";

// The lines of a container's log, the same whether it still runs or was replaced.

export interface LogRow {
  id: number;
  time: string;
  stderr: boolean;
  /** A request to the service, and not something it wrote. */
  visit?: boolean;
  /** How serious the line says it is, when the agent looked. */
  level?: LogLevel;
  text: string;
  /** The container that wrote it, for a service that runs several. */
  replica?: string;
  /** The service that wrote it, where several are read as one log; `ms` is its time, to put them in order. */
  source?: string;
  ms?: number;
}

/** A colour of its own for each service, near enough the text's to be read on both themes. */
function hue(source: string): string {
  let h = 0;
  for (const c of source) h = (h * 31 + c.charCodeAt(0)) % 360;
  return `color-mix(in oklab, var(--term-fg) 50%, hsl(${h} 85% 50%))`;
}

/** What marks the text searched for in a line; null for no search. */
export const highlight = (text: string): RegExp | null => (text ? new RegExp(`(${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "i") : null);

export const plainText = (row: LogRow): string => `${row.time ? `${row.time} ` : ""}${row.source ? `${row.source} ` : ""}${row.replica ? `[${replicaLabel(row.replica)}] ` : ""}${row.stderr ? "[stderr] " : ""}${row.visit ? "[visit] " : ""}${row.text}`;

/** `dated` puts the day before the time, for lines that may be weeks apart. */
export const LogRowLine = memo(function LogRowLine({ row, pattern, wrap, timestamps, dated = false }: { row: LogRow; pattern: RegExp | null; wrap: boolean; timestamps: boolean; dated?: boolean }) {
  const parts = pattern ? row.text.split(pattern) : [row.text];
  return (
    <div className={cn("flex gap-3 rounded-sm px-1 hover:bg-term-hover", !wrap && "w-max min-w-full", row.stderr && "bg-warning-soft/40")}>
      {timestamps && (
        <span className="shrink-0 text-term-faint select-none" title={row.time}>
          {row.time ? (dated ? row.time.slice(5, 19).replace("T", " ") : row.time.slice(11, 23)) : "\u00a0".repeat(dated ? 14 : 12)}
        </span>
      )}
      {row.source && (
        <span className="w-24 shrink-0 truncate select-none sm:w-36" style={{ color: hue(row.source) }} title={row.source}>
          {row.source}
        </span>
      )}
      {row.replica && (
        <span className="min-w-[1ch] shrink-0 text-term-faint select-none" title={row.replica}>
          <span className="sr-only">Replica </span>
          {replicaLabel(row.replica)}
        </span>
      )}
      {row.visit && <span className="shrink-0 text-term-faint select-none">visit</span>}
      <span className={cn(wrap ? "break-all whitespace-pre-wrap" : "whitespace-pre", row.level === "error" ? "text-term-danger" : row.stderr || row.level === "warn" ? "text-term-warning" : "text-term-fg")}>
        {row.stderr && <span className="sr-only">stderr: </span>}
        {parts.map((part, i) =>
          i % 2 === 1 ? (
            <mark key={i} className="rounded-sm bg-term-mark px-px text-fg">
              {part}
            </mark>
          ) : (
            part
          ),
        )}
      </span>
    </div>
  );
});

/** Copy and download of the lines shown; `name` names the file. */
export function LogActions({ rows, name }: { rows: readonly LogRow[]; name: string }) {
  const count = `${rows.length} ${rows.length === 1 ? "line" : "lines"}`;

  async function copyAll() {
    try {
      await navigator.clipboard.writeText(rows.map(plainText).join("\n"));
      toast.success(`Copied ${count}`);
    } catch {
      toast.error("Could not copy: the browser refused clipboard access");
    }
  }

  function download() {
    const blob = new Blob([rows.map(plainText).join("\n"), "\n"], { type: "text/plain" });
    const href = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = href;
    link.download = `${name.replace(/[^\w.@-]+/g, "-")}-logs.txt`;
    link.click();
    URL.revokeObjectURL(href);
    toast.success(`Downloaded ${count} as ${link.download}`);
  }

  return (
    <>
      <Tooltip content="Copy the shown lines">
        <Button type="button" size="icon-xs" variant="ghost" onClick={copyAll} disabled={rows.length === 0} aria-label="Copy the shown lines">
          <CopyIcon />
        </Button>
      </Tooltip>
      <Tooltip content="Download the shown lines">
        <Button type="button" size="icon-xs" variant="ghost" onClick={download} disabled={rows.length === 0} aria-label="Download the shown lines as a text file">
          <DownloadIcon />
        </Button>
      </Tooltip>
    </>
  );
}
