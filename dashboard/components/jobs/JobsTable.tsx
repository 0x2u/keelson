import { RefreshWhile } from "@/components/databases/RefreshWhile";
import { InlineLink } from "@/components/layout";
import { ResourceBody, ResourceCell, ResourceHead, ResourceHeadCell, ResourceRow, ResourceTable } from "@/components/resource-table";
import { RunJobButton } from "@/components/RunJobButton";
import { lastRunText, nextRunText } from "@/components/run-text";
import { StatusBadge } from "@/components/status";
import { refKey } from "@/lib/agent-core";
import { describeSchedule } from "@/lib/cron-describe";
import { JOB_STATES, jobActionLabel, jobHref, runNowBlocked, type JobRow } from "@/lib/job-view-core";

/**
 * The jobs of one server, the ones that need a look first (failed, missed, running). Run now is gated like every action
 * that changes a server: a read-only server's is disabled and says why, and a job that is switched off or already running
 * says why it cannot start.
 */
export function JobsTable({ serverId, rows, canDeploy }: { serverId: string; rows: JobRow[]; canDeploy: boolean }) {
  return (
    <>
      <RefreshWhile active={rows.some((r) => r.state === "running")} />
      <ResourceTable data-testid="jobs-table">
        <ResourceHead>
          <ResourceHeadCell>Job</ResourceHeadCell>
          <ResourceHeadCell>State</ResourceHeadCell>
          <ResourceHeadCell from="md">Schedule</ResourceHeadCell>
          <ResourceHeadCell from="sm">Last run</ResourceHeadCell>
          <ResourceHeadCell from="lg">Next run</ResourceHeadCell>
          <ResourceHeadCell className="text-right">
            <span className="sr-only">Actions</span>
          </ResourceHeadCell>
        </ResourceHead>
        <ResourceBody>
          {rows.map((row) => {
            const blocked = runNowBlocked(row);
            return (
              <ResourceRow key={refKey(row.ref)} state={row.state}>
                <ResourceCell className="max-w-48 sm:max-w-72">
                  <InlineLink href={jobHref(serverId, row.ref)} className="block truncate">
                    {refKey(row.ref)}
                  </InlineLink>
                  <p className="truncate text-xs text-muted-foreground">{jobActionLabel(row.action)}</p>
                </ResourceCell>
                <ResourceCell label="State">
                  <StatusBadge view={JOB_STATES[row.state]} />
                </ResourceCell>
                <ResourceCell from="md" label="Schedule">
                  {row.schedule ? (
                    <>
                      <p>{describeSchedule(row.schedule)}</p>
                      <p className="font-mono text-xs text-muted-foreground">
                        {row.schedule}
                        {row.timezone ? ` (${row.timezone})` : ""}
                      </p>
                    </>
                  ) : (
                    <span className="text-muted-foreground">On demand</span>
                  )}
                </ResourceCell>
                <ResourceCell from="sm" label="Last run">
                  {lastRunText(row.lastRun)}
                </ResourceCell>
                <ResourceCell from="lg" label="Next run" className="text-muted-foreground">
                  {nextRunText({ running: row.state === "running", paused: row.paused, next_run: row.nextRun })}
                </ResourceCell>
                <ResourceCell className="sm:text-right">
                  <div className="flex flex-wrap items-center gap-1 sm:justify-end" title={blocked ?? undefined}>
                    <RunJobButton serverId={serverId} service={row.ref} disabled={blocked !== null} canDeploy={canDeploy} size="xs" />
                  </div>
                </ResourceCell>
              </ResourceRow>
            );
          })}
        </ResourceBody>
      </ResourceTable>
    </>
  );
}
