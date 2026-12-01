import { ChevronRightIcon } from "lucide-react";
import { StatusDot } from "@/components/status";
import type { StepRow } from "@/lib/deployment-view-core";
import { cn } from "@/lib/utils";

/**
 * The steps of a deployment in the order the engine runs them, as a quiet vertical timeline: a node, the step, its time and
 * its status word. A step that failed is open with what the engine said; the ones never reached are muted.
 */
export function DeploymentSteps({ rows, summary }: { rows: StepRow[]; summary?: string }) {
  if (rows.length === 0) return <p className="text-sm text-muted-foreground">No step has been planned yet.</p>;
  const list = (
    <ol aria-label="Steps" className="ml-1">
      {rows.map((s, i) => {
        const failed = s.view.tone === "danger";
        const reached = s.view.label !== "Not started" && s.view.label !== "Skipped";
        return (
          <li key={s.name} data-step={s.name} className="relative flex gap-3 pb-4 last:pb-0">
            {i < rows.length - 1 && <span aria-hidden className="absolute top-4 bottom-0 left-[3px] w-px bg-border" />}
            <span className="relative z-10 mt-[7px] flex h-2 shrink-0 items-start">
              <StatusDot tone={reached ? s.view.tone : "muted"} live={s.view.live} />
            </span>
            <div className="min-w-0 flex-1">
              <div className={cn("flex flex-wrap items-baseline gap-x-3 text-sm", !reached && "text-muted-foreground")}>
                <span className="font-medium">{s.label}</span>
                <span className={cn("text-xs", failed ? "text-destructive-text" : "text-muted-foreground")}>{s.view.label}</span>
                {s.took && <span className="ml-auto text-xs text-muted-foreground tabular-nums">{s.took}</span>}
              </div>
              {failed && !s.detail && <p className="mt-0.5 text-xs text-muted-foreground">No log excerpt was recorded for this step.</p>}
              {s.detail &&
                (failed ? (
                  <pre className="mt-1.5 overflow-x-auto rounded-md border bg-muted/40 px-3 py-2 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words">{s.detail}</pre>
                ) : (
                  <p className="mt-0.5 text-xs break-words text-muted-foreground">{s.detail}</p>
                ))}
            </div>
          </li>
        );
      })}
    </ol>
  );
  // A deployment that went well is one line until the reader asks for the timeline.
  if (summary === undefined) return list;
  return (
    <details className="group/steps">
      <summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 rounded-sm text-sm text-muted-foreground outline-none select-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden">
        <ChevronRightIcon aria-hidden className="size-3.5 transition-transform group-open/steps:rotate-90" />
        {summary}
      </summary>
      <div className="mt-3">{list}</div>
    </details>
  );
}
