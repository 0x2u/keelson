import type { ReactNode } from "react";
import type { Ref } from "@/contract/types";
import { JobBadge } from "@/components/kit/status";
import { RelativeTime } from "@/components/ui/time";
import { cn } from "@/lib/utils";

/** What a job or a backup schedule has to say about its next run; one wording everywhere. `null`: nothing is configured at all. */
export function nextRunText(schedule: { running?: boolean; paused?: boolean; next_run?: string | null } | null | undefined): ReactNode {
  if (!schedule) return "–";
  if (schedule.running) return "Running now";
  if (schedule.paused) return "Paused";
  return schedule.next_run ? <RelativeTime at={schedule.next_run} future /> : "Nothing scheduled";
}

/** Its last run: the outcome and when, or "Never run". */
export function lastRunText(run: { status: string; started_at: string } | null | undefined, className?: string): ReactNode {
  if (!run) return <span className="text-muted">Never run</span>;
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2.5 gap-y-1">
      <JobBadge status={run.status} plain />
      <RelativeTime at={run.started_at} className={className ?? "text-xs text-muted"} />
    </span>
  );
}

/**
 * A service's reference as one name, "project/service@env", with the service standing out: the project and the environment
 * are where it lives, the service is what it is. On the project's own page (`inProject`) the project goes without saying, and
 * so does production.
 */
export function RefName({ value, inProject = false, className }: { value: Ref; inProject?: boolean; className?: string }) {
  return (
    <span className={cn("min-w-0 [overflow-wrap:anywhere]", className)}>
      {!inProject && <span className="font-normal text-faint">{value.project}/</span>}
      {value.service}
      {!(inProject && value.env === "production") && <span className="font-normal text-muted">@{value.env}</span>}
    </span>
  );
}
