import Link from "next/link";
import { StatusText } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { ICONS } from "@/components/ui/icons";
import { RelativeTime } from "@/components/ui/time";
import { firstLine } from "@/lib/attention-core";
import { splitRef } from "@/lib/image-ref-core";
import type { RecentEvent } from "@/lib/home-core";
import { deploymentStatus, jobRunStatus } from "@/lib/status-core";
import { cn } from "@/lib/utils";

/** An image reference by its tag (or short digest); anything else as it is. */
function readableVersion(v: string): string {
  if (!/[/:@]/.test(v)) return v;
  const { tag, digest } = splitRef(v);
  return tag ?? (digest ? `@${digest}` : v);
}

/** The last deployments and failed job runs of the day, compact for a side column: what, its state; the version and when under it. */
export function RecentActivity({ events }: { events: RecentEvent[] }) {
  return (
    <Card className="overflow-hidden">
      <ul className="divide-y" data-testid="recent">
        {events.map((e) => {
          const view = e.kind === "deployment" ? deploymentStatus(e.status, { waitingFor: e.waitingFor, trigger: e.trigger, version: e.version }) : jobRunStatus(e.status);
          const Icon = e.kind === "job" ? ICONS.job : e.trigger === "rollback" ? ICONS.rollback : e.trigger === "promotion" ? ICONS.promote : ICONS.deployment;
          return (
            <li key={e.id} data-kind={e.kind} className="relative flex items-start gap-3 px-4 py-2.5 transition-colors hover:bg-raised/50">
              <Icon className={cn("mt-0.5 size-3.5 shrink-0", view.tone === "danger" ? "text-danger-text" : "text-faint")} aria-hidden />
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-3">
                  <Link href={e.href} className="truncate text-[13px] font-medium text-fg outline-none after:absolute after:inset-0 hover:text-accent-text focus-visible:underline">
                    {e.kind === "job" ? `Job ${e.subject}` : e.subject}
                  </Link>
                  <StatusText view={view} className="shrink-0 text-xs" />
                </div>
                <p className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-faint">
                  {e.version !== undefined && <span className="truncate font-mono text-muted" title={e.version}>{readableVersion(e.version)}</span>}
                  {e.version !== undefined && <span aria-hidden>·</span>}
                  <RelativeTime at={e.at} className="shrink-0 whitespace-nowrap" />
                </p>
                {e.detail && (
                  <p className={cn("mt-0.5 truncate text-xs", view.tone === "danger" ? "text-danger-text" : "text-muted")} title={e.detail}>
                    {firstLine(e.detail)}
                  </p>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
