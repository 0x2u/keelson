import { Suspense, type ReactNode } from "react";
import { RefreshWhile } from "@/components/databases/RefreshWhile";
import { RecentRuns, RecentRunsSkeleton } from "@/components/jobs/RecentRuns";
import { RunJobButton } from "@/components/jobs/RunJobButton";
import { nextRunText, RefName } from "@/components/jobs/run-text";
import { StatusBadge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { RowLink, Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { RelativeTime } from "@/components/ui/time";
import { refKey } from "@/lib/agent-core";
import { describeSchedule } from "@/lib/cron-describe";
import { JOB_STATES, jobActionLabel, jobHref, runNowBlocked, type JobRow } from "@/lib/job-view-core";

/**
 * The jobs of one server, the ones that need a look first (failed, missed, running): each with its state, its schedule in
 * words, the strip of its recent runs and when it runs next. Run now is gated like every action that changes a server: a
 * read-only server's is disabled and says why, and a job that is switched off or already running says why it cannot start.
 * `history` false leaves the strips out (they read each job's runs from the agent); `edit` adds a row's own control (the
 * project's page puts the pencil of the job's form there).
 */
export function JobsTable({ serverId, rows, canDeploy, inProject, history = true, edit }: { serverId: string; rows: JobRow[]; canDeploy: boolean; inProject?: boolean; history?: boolean; edit?: (row: JobRow) => ReactNode }) {
  return (
    <>
      <RefreshWhile active={rows.some((r) => r.state === "running")} />
      <Card className="overflow-hidden">
        <Table data-testid="jobs-table">
          <THead>
            <TR>
              <TH>Job</TH>
              <TH className="hidden sm:table-cell">State</TH>
              <TH className="hidden md:table-cell">Schedule</TH>
              {history && <TH className="hidden lg:table-cell">Recent runs</TH>}
              <TH className="hidden md:table-cell">Next run</TH>
              <TH className="text-right">
                <span className="sr-only">Actions</span>
              </TH>
            </TR>
          </THead>
          <TBody>
            {rows.map((row) => {
              const view = JOB_STATES[row.state];
              const words = row.schedule ? describeSchedule(row.schedule) : "On demand";
              return (
                <TR key={refKey(row.ref)} data-state={row.state}>
                  <TD className="max-w-44 sm:max-w-80">
                    <RowLink href={jobHref(serverId, row.ref)} aria-label={refKey(row.ref)}>
                      <RefName value={row.ref} inProject={inProject} />
                    </RowLink>
                    <p className="mt-0.5 truncate text-xs text-muted">
                      {jobActionLabel(row.action, row.built)}
                      <span className="md:hidden"> · {words}</span>
                    </p>
                    <div className="mt-2 sm:hidden">
                      <StatusBadge view={view} />
                    </div>
                  </TD>
                  <TD className="hidden sm:table-cell">
                    <div className="grid justify-items-start gap-1">
                      <StatusBadge view={view} />
                      {row.lastRun && <RelativeTime at={row.lastRun.started_at} className="text-xs text-faint" />}
                    </div>
                  </TD>
                  <TD className="hidden max-w-64 md:table-cell">
                    <p className={row.schedule ? "text-fg" : "text-muted"}>{words}</p>
                    {row.schedule && (
                      <p className="mt-0.5 truncate font-mono text-[11.5px] text-faint">
                        {row.schedule}
                        {row.timezone ? ` · ${row.timezone}` : ""}
                      </p>
                    )}
                  </TD>
                  {history && (
                    <TD className="relative z-10 hidden lg:table-cell">
                      <Suspense fallback={<RecentRunsSkeleton />}>
                        <RecentRuns serverId={serverId} service={row.ref} />
                      </Suspense>
                    </TD>
                  )}
                  <TD className="hidden whitespace-nowrap text-muted md:table-cell">{nextRunText({ running: row.state === "running", paused: row.paused, next_run: row.nextRun })}</TD>
                  <TD className="relative z-10 text-right">
                    <div className="flex items-center justify-end gap-1">
                      {edit?.(row)}
                      <RunJobButton serverId={serverId} service={row.ref} blocked={runNowBlocked(row)} canDeploy={canDeploy} size="xs" />
                    </div>
                  </TD>
                </TR>
              );
            })}
          </TBody>
        </Table>
      </Card>
    </>
  );
}
