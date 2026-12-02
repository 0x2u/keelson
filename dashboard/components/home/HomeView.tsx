import Link from "next/link";
import type { ReactNode } from "react";
import { ProjectMatrix } from "@/components/home/ProjectMatrix";
import { LiveRefresh } from "@/components/LiveRefresh";
import { FOCUS_RING } from "@/components/layout";
import { PageHeader } from "@/components/page-header";
import { RelativeTime } from "@/components/relative-time";
import { StatusBadge } from "@/components/status";
import { Button } from "@/components/ui/button";
import { filterHref, parseFilter } from "@/lib/activity-core";
import { cantTell, firstLine } from "@/lib/attention-core";
import { GetStarted } from "@/components/home/GetStarted";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { homeMatrix, recentEvents, type RecentEvent } from "@/lib/home-core";
import { getStarted, type StartedInput } from "@/lib/get-started-core";
import { deploymentStatus, jobRunStatus } from "@/lib/status-core";
import { cn } from "@/lib/utils";

const linkClass = cn("rounded-sm font-medium text-brand-text underline-offset-4 hover:underline", FOCUS_RING);
const nameLink = cn("rounded-sm font-medium underline-offset-4 hover:underline", FOCUS_RING);

/** The activity feed over the last day: what the "Recent activity" section summarises. */
const DAY = parseFilter({ window: "24h" });

function Section({ id, title, action, children }: { id: string; title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="space-y-3">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id={id} className="text-sm font-medium">
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function RecentRow({ e }: { e: RecentEvent }) {
  const view = e.kind === "deployment" ? deploymentStatus(e.status, { waitingFor: e.waitingFor, trigger: e.trigger, version: e.version }) : jobRunStatus(e.status);
  return (
    <li className="flex items-baseline gap-x-3 py-2 text-sm">
      <div className="min-w-0 flex-1 truncate" title={e.detail}>
        <Link href={e.href} className={nameLink}>
          {e.kind === "job" ? `Job ${e.subject}` : e.subject}
        </Link>
        {e.detail && <span className="text-muted-foreground"> {firstLine(e.detail)}</span>}
      </div>
      <StatusBadge view={view} />
      <RelativeTime at={e.at} className="w-20 shrink-0 text-right whitespace-nowrap text-muted-foreground" />
    </li>
  );
}

/**
 * The home page: the projects x environments matrix, with what is wrong said in the cell that has it, and the last events
 * under it. A server that does not answer shows as such in the cells of its projects.
 */
export function HomeView({ snapshots, now, generatedAt, setup }: { snapshots: ServerSnapshot[]; now: number; generatedAt: number; setup: Pick<StartedInput, "secured" | "github" | "backedUp"> }) {
  const matrix = homeMatrix(snapshots, now);
  const events = recentEvents(snapshots, now, 5);
  const silent = snapshots.filter((s) => s.reach === "down").map((s) => ({ name: s.server.name, ...(s.error ? { error: s.error } : {}) }));
  // A new installation gets the list of steps. Servers that exist but do not answer are a different message: the page cannot say whether there is a project.
  const started = silent.length > 0 && matrix.rows.length === 0 ? null : getStarted({ servers: snapshots.length, projects: matrix.rows.length, ...setup });

  return (
    <>
      <PageHeader
        title="Home"
        actions={
          <>
            <LiveRefresh generatedAt={generatedAt} />
            {started === null && (
              <>
                <Button asChild>
                  <Link href="/projects/new">New project</Link>
                </Button>
                <Button asChild variant="outline">
                  <Link href="/servers/new">Add server</Link>
                </Button>
              </>
            )}
          </>
        }
      />
      {started !== null ? (
        <GetStarted steps={started} />
      ) : (
        <div className="space-y-10">
          {matrix.rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {silent.length > 0 ? `${cantTell(silent)}. ` : "No projects yet. "}
              <Link href="/projects/new" className={linkClass}>
                New project
              </Link>
            </p>
          ) : (
            <ProjectMatrix matrix={matrix} />
          )}

          {events.length > 0 && (
            <Section
              id="recent"
              title="Recent activity"
              action={
                <span className="flex items-center gap-4">
                  <Link href={filterHref(DAY, { failed: true })} className={cn(linkClass, "text-sm")}>
                    Failures only
                  </Link>
                  <Link href={filterHref(DAY)} className={cn(linkClass, "text-sm")}>
                    All activity
                  </Link>
                </span>
              }
            >
              <ul className="divide-y border-y" data-testid="recent">
                {events.map((e) => (
                  <RecentRow key={e.id} e={e} />
                ))}
              </ul>
            </Section>
          )}
        </div>
      )}
    </>
  );
}
