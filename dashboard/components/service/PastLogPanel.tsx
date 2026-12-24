"use client";

import { useMemo } from "react";
import { useFollow } from "@/components/kit/follow";
import { LogActions, LogRowLine, highlight, type LogRow } from "@/components/service/log-lines";

/** The lines of a past log, opened on the last one: it says how the container ended. `text` is what was searched for. */
export function PastLogPanel({ rows, text, name, summary, truncated }: { rows: LogRow[]; text: string; name: string; summary: string; truncated: boolean }) {
  const { panel, measure } = useFollow<HTMLDivElement>();
  const pattern = useMemo(() => highlight(text), [text]);
  return (
    <>
      <div className="flex items-center gap-1 border-t px-4 py-1.5">
        <span className="tabular mr-auto text-xs text-faint" role="status">
          {summary}
        </span>
        <LogActions rows={rows} name={name} />
      </div>
      <div
        ref={panel}
        role="log"
        aria-live="off"
        aria-label={`Past log ${name}`}
        tabIndex={0}
        onScroll={measure}
        className="h-[60vh] min-h-72 overflow-auto bg-[#0b0c10] px-3 py-3 font-mono text-[12px] leading-5 outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset"
      >
        {truncated && <p className="mb-2 border-b border-white/10 px-1 pb-2 text-[#8b90a0]">This log was too large to keep whole: its oldest lines, or the end of very long ones, are missing.</p>}
        {rows.length === 0 ? <p className="px-1 text-[#8b90a0]">No line matches.</p> : rows.map((row) => <LogRowLine key={row.id} row={row} pattern={pattern} wrap timestamps />)}
      </div>
    </>
  );
}
