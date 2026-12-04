"use client";

import { ChevronRightIcon } from "lucide-react";
import { useId, useState } from "react";
import type { JobRun } from "@/contract/types";
import { JobBadge } from "@/components/kit/status";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/code";
import { RelativeTime } from "@/components/ui/time";
import { duration } from "@/lib/format";
import { triggerLabel } from "@/lib/labels-core";
import { runAnchor } from "@/lib/run-core";
import { cn } from "@/lib/utils";

/**
 * Runs of a job (or of a database's backups and restores), newest first, each with its output on demand and an anchor
 * (#run-<id>) a toast can link to. `openFirst` shows the newest run's output at once; `highlight` (the id from ?run=) marks
 * one run and opens its output.
 */
export function JobRunList({ runs, openFirst = false, highlight }: { runs: JobRun[]; openFirst?: boolean; highlight?: string }) {
  return (
    <ul className="divide-y">
      {runs.map((r, index) => (
        // Keyed by whether it is marked too: a toast's link to another run (?run=) opens that one's output.
        <RunItem key={`${r.id}:${r.id === highlight}`} run={r} marked={r.id === highlight} startOpen={r.id === highlight || (openFirst && index === 0 && highlight === undefined)} />
      ))}
    </ul>
  );
}

function RunItem({ run, marked, startOpen }: { run: JobRun; marked: boolean; startOpen: boolean }) {
  const panel = useId();
  const [open, setOpen] = useState(startOpen && Boolean(run.output));
  const output = run.output;
  return (
    <li
      id={runAnchor(run.id)}
      data-highlighted={marked || undefined}
      className={cn("scroll-mt-32 transition-colors target:bg-accent-soft", marked && "bg-accent-soft/60 shadow-[inset_3px_0_0_var(--accent)]")}
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-5 py-3 text-[13px]">
        <JobBadge status={run.status} />
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted">
          <RelativeTime at={run.started_at} className="text-fg" />
          <span className="tabular">{run.finished_at ? duration(run.started_at, run.finished_at) : "In progress"}</span>
          <Badge tone="outline">{triggerLabel(run.trigger)}</Badge>
        </span>
        {run.detail && <span className="min-w-0 basis-full text-danger-text [overflow-wrap:anywhere] sm:basis-auto">{run.detail}</span>}
        {output && (
          <Button type="button" variant="ghost" size="xs" className="ml-auto" aria-expanded={open} aria-controls={panel} onClick={() => setOpen((o) => !o)}>
            <ChevronRightIcon aria-hidden className={cn("transition-transform", open && "rotate-90")} />
            Output
          </Button>
        )}
      </div>
      {output && open && (
        <div id={panel} className="relative mx-5 mb-4 animate-fade-in overflow-hidden rounded-lg bg-sunken shadow-[inset_0_0_0_1px_var(--line-strong)]">
          <pre className="max-h-80 overflow-auto px-4 py-3 pr-12 font-mono text-[12px] leading-5 break-all whitespace-pre-wrap text-fg">{output}</pre>
          <div className="absolute top-1.5 right-1.5">
            <CopyButton value={output} label="Copy output" />
          </div>
        </div>
      )}
    </li>
  );
}
