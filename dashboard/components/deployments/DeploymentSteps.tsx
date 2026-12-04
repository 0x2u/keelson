import { CheckIcon, ChevronRightIcon, CircleDashedIcon, LoaderCircleIcon, XIcon } from "lucide-react";
import type { StepRow } from "@/lib/deployment-view-core";
import type { Tone } from "@/lib/status-core";
import { cn } from "@/lib/utils";

const NODE: Record<Tone, string> = {
  success: "bg-success-soft text-success-text",
  danger: "bg-danger-soft text-danger-text",
  warning: "bg-warning-soft text-warning-text",
  info: "bg-info-soft text-info-text",
  muted: "bg-raised text-faint",
};

function NodeIcon({ tone, live, reached }: { tone: Tone; live?: boolean; reached: boolean }) {
  if (!reached) return <CircleDashedIcon className="size-3.5" />;
  if (live) return <LoaderCircleIcon className="size-3.5 animate-spin" />;
  if (tone === "success") return <CheckIcon className="size-3.5" strokeWidth={2.5} />;
  if (tone === "danger") return <XIcon className="size-3.5" strokeWidth={2.5} />;
  return <span className="size-1.5 rounded-full bg-current" />;
}

/**
 * The steps of a deployment in the order the engine runs them: a node, the step, its status and duration. A failed step is
 * open with what the engine said; the ones never reached are muted. With `summary`, a deployment that went well is one line
 * until the reader opens it.
 */
export function DeploymentSteps({ rows, summary }: { rows: StepRow[]; summary?: string }) {
  if (rows.length === 0) return <p className="text-[13px] text-muted">No step has been planned yet.</p>;
  const list = (
    <ol aria-label="Steps">
      {rows.map((s, i) => {
        const failed = s.view.tone === "danger";
        const reached = s.view.label !== "Not started" && s.view.label !== "Skipped";
        return (
          <li key={s.name} data-step={s.name} className="relative flex gap-3.5 pb-5 last:pb-0">
            {i < rows.length - 1 && <span aria-hidden className={cn("absolute top-8 bottom-1 left-[13px] w-px", reached ? "bg-line-strong" : "border-l border-dashed border-line-strong")} />}
            <span className={cn("relative z-[1] flex size-[27px] shrink-0 items-center justify-center rounded-full shadow-[inset_0_0_0_1px_var(--line)]", NODE[reached ? s.view.tone : "muted"])}>
              <NodeIcon tone={s.view.tone} live={s.view.live} reached={reached} />
            </span>
            <div className="min-w-0 flex-1 pt-1">
              <div className={cn("flex flex-wrap items-baseline gap-x-3 text-[13px]", !reached && "text-faint")}>
                <span className="font-medium">{s.label}</span>
                <span className={cn("text-xs", failed ? "text-danger-text" : "text-muted")}>{s.view.label}</span>
                {s.took && <span className="ml-auto font-mono text-xs text-faint tabular">{s.took}</span>}
              </div>
              {failed && !s.detail && <p className="mt-1 text-xs text-muted">No log excerpt was recorded for this step.</p>}
              {s.detail &&
                (failed ? (
                  <pre className="mt-2 overflow-x-auto rounded-lg bg-danger-soft px-3 py-2.5 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap text-fg shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--danger)_25%,transparent)]">{s.detail}</pre>
                ) : (
                  <p className="mt-1 text-xs break-words text-muted">{s.detail}</p>
                ))}
            </div>
          </li>
        );
      })}
    </ol>
  );
  if (summary === undefined) return list;
  return (
    <details className="group/steps">
      <summary className="flex w-fit cursor-pointer list-none items-center gap-2 rounded-md text-[13px] text-muted outline-none select-none hover:text-fg focus-visible:ring-2 focus-visible:ring-accent [&::-webkit-details-marker]:hidden">
        <span className="flex size-5 items-center justify-center rounded-full bg-success-soft text-success-text">
          <CheckIcon className="size-3" strokeWidth={3} />
        </span>
        {summary}
        <ChevronRightIcon aria-hidden className="size-3.5 transition-transform group-open/steps:rotate-90" />
      </summary>
      <div className="mt-4">{list}</div>
    </details>
  );
}
