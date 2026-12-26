import { Suspense, type ReactNode } from "react";
import { RefreshWhile } from "@/components/databases/RefreshWhile";
import { RestoreTestStatus, RestoreTestStatusSkeleton } from "@/components/databases/RestoreTestStatus";
import { RunJobButton } from "@/components/jobs/RunJobButton";
import { nextRunText, RefName } from "@/components/jobs/run-text";
import { BackupBadge } from "@/components/kit/status";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { RowLink, Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { RelativeTime } from "@/components/ui/time";
import { refKey } from "@/lib/agent-core";
import { describeSchedule } from "@/lib/cron-describe";
import { addressOf, databaseHref, destinationLabel, engineLabel, hostingLabel, retentionText, type DatabaseRow } from "@/lib/database-view-core";

const DETAIL_MAX = 140;

/**
 * The databases of one server, the ones whose backup needs a look first (failed, overdue, none, paused): each with its
 * engine, whether the platform manages it, where it is, how its backups stand (schedule, destination, last and next) and how
 * its latest restore test ended. Back up now is gated like every action that changes a server; restoring needs the list of
 * backups, so it lives on the database's own page. `tests` false leaves the restore tests out (one call to the agent each);
 * `edit` adds a row's own control (the project's page puts the pencil of the backups' form there).
 */
export function DatabasesTable({ serverId, rows, canDeploy, inProject, tests = true, edit }: { serverId: string; rows: DatabaseRow[]; canDeploy: boolean; inProject?: boolean; tests?: boolean; edit?: (row: DatabaseRow) => ReactNode }) {
  return (
    <>
      <RefreshWhile active={rows.some((r) => r.state === "running")} />
      <Card className="overflow-hidden">
        <Table data-testid="databases-table">
          <THead>
            <TR>
              <TH>Database</TH>
              <TH className="hidden sm:table-cell">Backups</TH>
              <TH className="hidden md:table-cell">Last backup</TH>
              <TH className="hidden lg:table-cell">Next backup</TH>
              {tests && <TH className="hidden xl:table-cell">Restore test</TH>}
              <TH className="text-right">
                <span className="sr-only">Actions</span>
              </TH>
            </TR>
          </THead>
          <TBody>
            {rows.map((row) => {
              const { ref, database: db, state, detail } = row;
              const backups = db.backups;
              const run = backups?.last_run;
              const address = addressOf(db);
              const badge = <BackupBadge state={state} />;
              return (
                <TR key={refKey(ref)} data-state={state} className="align-top">
                  <TD className="max-w-44 sm:max-w-80">
                    <RowLink href={databaseHref(serverId, ref)} aria-label={refKey(ref)}>
                      <RefName value={ref} inProject={inProject} />
                    </RowLink>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      <Badge tone="accent">{engineLabel(db)}</Badge>
                      <Badge tone="outline">{hostingLabel(db)}</Badge>
                    </div>
                    {address && (
                      <p className="mt-1.5 truncate font-mono text-[11.5px] text-faint" title={address}>
                        {address}
                      </p>
                    )}
                    <div className="mt-2 sm:hidden">{badge}</div>
                  </TD>
                  <TD className="hidden max-w-72 sm:table-cell">
                    <div className="grid justify-items-start gap-1.5">
                      {badge}
                      {detail && (
                        <p className="text-xs text-danger-text [overflow-wrap:anywhere]" title={detail}>
                          {detail.length > DETAIL_MAX ? `${detail.slice(0, DETAIL_MAX - 3)}…` : detail}
                        </p>
                      )}
                      {backups && (
                        <p className="text-xs text-muted">
                          {backups.schedule ? describeSchedule(backups.schedule) : "On demand"}
                          {backups.destinations.length > 0 && (
                            <>
                              {" · "}
                              {backups.destinations.map(destinationLabel).join(", ")}
                            </>
                          )}
                        </p>
                      )}
                      {backups && <p className="text-xs text-faint">{retentionText(backups)}</p>}
                    </div>
                  </TD>
                  <TD className="hidden whitespace-nowrap md:table-cell">
                    {run ? <RelativeTime at={run.finished_at ?? run.started_at} className="text-muted" /> : <span className="text-muted">{backups ? "No backup yet" : "–"}</span>}
                  </TD>
                  <TD className="hidden whitespace-nowrap text-muted lg:table-cell">
                    {nextRunText(backups ? { running: run?.status === "running", paused: backups.paused, next_run: backups.next_run } : null)}
                  </TD>
                  {tests && (
                    <TD className="relative z-10 hidden xl:table-cell">
                      <Suspense fallback={<RestoreTestStatusSkeleton />}>
                        <RestoreTestStatus serverId={serverId} service={ref} />
                      </Suspense>
                    </TD>
                  )}
                  <TD className="relative z-10 text-right">
                    <div className="flex items-center justify-end gap-1">
                      {edit?.(row)}
                      {backups && <RunJobButton serverId={serverId} service={ref} kind="backup" blocked={run?.status === "running" ? "A backup is already running." : null} canDeploy={canDeploy} size="xs" />}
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
