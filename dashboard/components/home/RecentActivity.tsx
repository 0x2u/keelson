import Link from "next/link";
import { Version } from "@/components/deployments/Version";
import { StatusText } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { ICONS } from "@/components/ui/icons";
import { RelativeTime } from "@/components/ui/time";
import { firstLine } from "@/lib/attention-core";
import type { RecentEvent } from "@/lib/home-core";
import { deploymentStatus, jobRunStatus } from "@/lib/status-core";
import { cn } from "@/lib/utils";

/** The last deployments and failed job runs of the day: what, its state, when; the error line under a failure. */
export function RecentActivity({ events }: { events: RecentEvent[] }) {
  return (
    <Card className="overflow-hidden">
      <ul className="divide-y" data-testid="recent">
        {events.map((e) => {
          const view = e.kind === "deployment" ? deploymentStatus(e.status, { waitingFor: e.waitingFor, trigger: e.trigger, version: e.version }) : jobRunStatus(e.status);
          const Icon = e.kind === "job" ? ICONS.job : e.trigger === "rollback" ? ICONS.rollback : e.trigger === "promotion" ? ICONS.promote : ICONS.deployment;
          return (
            <li key={e.id} data-kind={e.kind} className="relative flex items-start gap-3 px-5 py-3 transition-colors hover:bg-raised/50">
              <Icon className={cn("mt-0.5 size-4 shrink-0", view.tone === "danger" ? "text-danger-text" : "text-faint")} aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[13px]">
                  <Link href={e.href} className="truncate font-medium text-fg outline-none after:absolute after:inset-0 hover:text-accent-text focus-visible:underline">
                    {e.kind === "job" ? `Job ${e.subject}` : e.subject}
                  </Link>
                  {e.version !== undefined && (
                    <span className="relative z-10 inline-flex min-w-0">
                      <Version value={e.version} />
                    </span>
                  )}
                </p>
                <p className="mt-0.5 truncate text-xs text-faint" title={e.detail}>
                  {e.server.name}
                  {e.detail && <span className={cn(view.tone === "danger" ? "text-danger-text" : "text-muted")}> · {firstLine(e.detail)}</span>}
                </p>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1">
                <StatusText view={view} />
                <RelativeTime at={e.at} className="relative z-10 rounded-sm text-xs whitespace-nowrap text-faint outline-none focus-visible:ring-2 focus-visible:ring-accent" />
              </div>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
