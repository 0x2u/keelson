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
  /** How serious the line says it is, when the agent looked. */
  level?: LogLevel;
  text: string;
  /** The container that wrote it, for a service that runs several. */
  replica?: string;
}

/** What marks the text searched for in a line; null for no search. */
export const highlight = (text: string): RegExp | null => (text ? new RegExp(`(${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "i") : null);

export const plainText = (row: LogRow): string => `${row.time ? `${row.time} ` : ""}${row.replica ? `[${replicaLabel(row.replica)}] ` : ""}${row.stderr ? "[stderr] " : ""}${row.text}`;

/** `dated` puts the day before the time, for lines that may be weeks apart. */
export const LogRowLine = memo(function LogRowLine({ row, pattern, wrap, timestamps, dated = false }: { row: LogRow; pattern: RegExp | null; wrap: boolean; timestamps: boolean; dated?: boolean }) {
  const parts = pattern ? row.text.split(pattern) : [row.text];
  return (
    <div className={cn("flex gap-3 rounded-sm px-1 hover:bg-white/[0.04]", !wrap && "w-max min-w-full", row.stderr && "bg-[#e8b56b]/[0.07]")}>
      {timestamps && (
        <span className="shrink-0 text-term-faint select-none" title={row.time}>
          {row.time ? (dated ? row.time.slice(5, 19).replace("T", " ") : row.time.slice(11, 23)) : "\u00a0".repeat(dated ? 14 : 12)}
        </span>
      )}
      {row.replica && (
        <span className="min-w-[1ch] shrink-0 text-term-faint select-none" title={row.replica}>
          <span className="sr-only">Replica </span>
          {replicaLabel(row.replica)}
        </span>
      )}
      <span className={cn(wrap ? "break-all whitespace-pre-wrap" : "whitespace-pre", row.level === "error" ? "text-term-danger" : row.stderr || row.level === "warn" ? "text-term-warning" : "text-term-fg")}>
        {row.stderr && <span className="sr-only">stderr: </span>}
        {parts.map((part, i) =>
          i % 2 === 1 ? (
            <mark key={i} className="rounded-[3px] bg-term-mark px-px text-white">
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
