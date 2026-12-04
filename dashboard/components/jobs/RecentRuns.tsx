import type { JobRun, Ref } from "@/contract/types";
import { History } from "@/components/ui/data";
import { Skeleton } from "@/components/ui/feedback";
import { serviceRuns } from "@/lib/service-data";
import { jobRunStatus } from "@/lib/status-core";

/** How many runs a list's strip shows. */
export const STRIP_RUNS = 20;

/** What a strip of runs says to a screen reader: how many, and how they went. */
export function historyLabel(runs: readonly Pick<JobRun, "status">[]): string {
  const count = (status: string) => runs.filter((r) => r.status === status).length;
  const parts = [`${count("succeeded")} succeeded`];
  const failed = count("failed");
  const missed = count("missed");
  if (failed > 0) parts.push(`${failed} failed`);
  if (missed > 0) parts.push(`${missed} missed`);
  return `Last ${runs.length} ${runs.length === 1 ? "run" : "runs"}: ${parts.join(", ")}`;
}

/** The record of a job at a glance: its runs as cells, oldest first, each with its outcome and time on hover. `runs` are newest first. */
export function RunHistory({ runs, className }: { runs: readonly JobRun[]; className?: string }) {
  if (runs.length === 0) return <span className="text-xs text-faint">No runs yet</span>;
  const items = [...runs].reverse().map((r) => {
    const view = jobRunStatus(r.status);
    return { tone: view.tone, title: `${view.label} · ${r.started_at.slice(0, 16).replace("T", " ")} UTC` };
  });
  return <History items={items} label={historyLabel(runs)} className={className} />;
}

/** The strip of a job in a list: its recent runs, read on their own so the list shows before them. */
export async function RecentRuns({ serverId, service }: { serverId: string; service: Ref }) {
  const runs = await serviceRuns(serverId, service, STRIP_RUNS);
  if (runs.error !== undefined) {
    return (
      <span className="text-xs text-faint" title={runs.error}>
        Runs could not be read
      </span>
    );
  }
  return <RunHistory runs={runs.data} />;
}

export function RecentRunsSkeleton() {
  return <Skeleton className="h-4 w-36" />;
}
