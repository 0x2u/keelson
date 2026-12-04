import { ChevronRightIcon } from "lucide-react";
import Link from "next/link";
import { Version } from "@/components/deployments/Version";
import { StatusBadge, StatusDot } from "@/components/ui/badge";
import type { Job } from "@/lib/pipeline-core";
import { cn } from "@/lib/utils";

/**
 * The jobs of a pipeline side by side, in the order they run: what each did, where, how long. Each one opens its steps and
 * its log below; the one shown is marked.
 */
export function PipelineJobs({ jobs, current, hrefOf }: { jobs: readonly Job[]; current?: string; hrefOf: (job: Job) => string }) {
  return (
    <ol aria-label="Jobs" className="flex flex-col items-stretch gap-2 md:flex-row md:items-center">
      {jobs.map((job, i) => {
        const active = job.key === current;
        return (
          <li key={job.key} className="flex min-w-0 flex-1 flex-col items-stretch gap-2 md:flex-row md:items-center">
            {i > 0 && <ChevronRightIcon aria-hidden className="mx-auto size-4 shrink-0 rotate-90 text-faint md:rotate-0" />}
            <Link
              href={hrefOf(job)}
              aria-current={active ? "step" : undefined}
              scroll={false}
              className={cn(
                "block min-w-0 flex-1 rounded-lg border bg-surface px-4 py-3 transition-colors hover:border-line-strong",
                active && "border-accent shadow-[0_0_0_1px_var(--accent)]",
                !job.reached && "opacity-70",
              )}
            >
              <span className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-2 text-[13px] font-medium text-fg">
                  <StatusDot tone={job.view.tone} live={job.view.live} label={job.view.label} />
                  {job.label}
                </span>
                {job.took && <span className="text-xs text-muted tabular">{job.took}</span>}
              </span>
              <span className="mt-1 block truncate text-xs text-muted">{job.where}</span>
            </Link>
          </li>
        );
      })}
    </ol>
  );
}

/** What a job is, beside its log: where it ran, how it ended, what it made, why it stopped. */
export function JobHeader({ job }: { job: Job }) {
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-[15px] font-semibold text-fg">{job.label}</h2>
        <StatusBadge view={job.view} />
        {job.took && <span className="text-xs text-muted tabular">{job.took}</span>}
      </div>
      <p className="text-[13px] text-muted">
        {job.key === "transfer" ? "From " : "On "}
        <span className="text-fg">{job.where}</span>
      </p>
      {job.output && (
        <p className="flex min-w-0 flex-wrap items-center gap-2 text-[13px] text-muted">
          {job.key === "rollout" ? "Serves" : job.key === "transfer" ? "Moved" : "Made"} <Version value={job.output} />
        </p>
      )}
      {job.note && <p className={cn("text-[13px]", job.view.tone === "danger" ? "text-danger-text" : "text-muted")}>{job.note}</p>}
    </div>
  );
}
