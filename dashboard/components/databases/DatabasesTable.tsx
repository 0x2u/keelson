import { RefreshWhile } from "@/components/databases/RefreshWhile";
import { InlineLink } from "@/components/layout";
import { RelativeTime } from "@/components/relative-time";
import { ResourceBody, ResourceCell, ResourceHead, ResourceHeadCell, ResourceRow, ResourceTable } from "@/components/resource-table";
import { RunJobButton } from "@/components/RunJobButton";
import { nextRunText } from "@/components/run-text";
import { BackupBadge } from "@/components/status";
import { refKey } from "@/lib/agent-core";
import { addressOf, databaseHref, engineLabel, isProblem, retentionText, type DatabaseRow } from "@/lib/database-view-core";

const DETAIL_MAX = 140;

/**
 * The databases of one server, the ones whose backup needs a look first (failed, overdue, none, paused). Back up now is gated
 * like every action that changes a server; restoring needs the list of backups, so it lives on the database's own page.
 */
export function DatabasesTable({ serverId, rows, canDeploy }: { serverId: string; rows: DatabaseRow[]; canDeploy: boolean }) {
  const look = rows.filter((r) => isProblem(r.state)).length;
  return (
    <div className="space-y-4">
      <RefreshWhile active={rows.some((r) => r.state === "running")} />
      <p className="text-sm text-muted-foreground" role="group" aria-label="Database summary">
        {rows.length === 1 ? "1 database" : `${rows.length} databases`}
        {look > 0 ? `, ${look} with a backup that needs a look` : ""}
      </p>
      <ResourceTable data-testid="databases-table">
        <ResourceHead>
          <ResourceHeadCell>Database</ResourceHeadCell>
          <ResourceHeadCell>Backup</ResourceHeadCell>
          <ResourceHeadCell from="md">Last backup</ResourceHeadCell>
          <ResourceHeadCell from="lg">Next backup</ResourceHeadCell>
          <ResourceHeadCell className="text-right">
            <span className="sr-only">Actions</span>
          </ResourceHeadCell>
        </ResourceHead>
        <ResourceBody>
          {rows.map(({ ref, database: db, state, detail }) => {
            const backups = db.backups;
            const run = backups?.last_run;
            const address = addressOf(db);
            return (
              <ResourceRow key={refKey(ref)} state={state}>
                <ResourceCell className="max-w-48 sm:max-w-72">
                  <InlineLink href={databaseHref(serverId, ref)} className="block truncate">
                    {refKey(ref)}
                  </InlineLink>
                  <p className="truncate font-mono text-xs text-muted-foreground" title={address}>
                    {engineLabel(db)}
                    {address ? ` · ${address}` : ""}
                  </p>
                </ResourceCell>
                <ResourceCell label="Backup">
                  <div className="space-y-1">
                    <BackupBadge state={state} />
                    {detail && (
                      <p className="max-w-64 text-xs break-words text-muted-foreground" title={detail}>
                        {detail.length > DETAIL_MAX ? `${detail.slice(0, DETAIL_MAX - 3)}…` : detail}
                      </p>
                    )}
                    {backups && <p className="text-xs text-muted-foreground">{retentionText(backups)}</p>}
                  </div>
                </ResourceCell>
                <ResourceCell from="md" label="Last backup">
                  {run ? <RelativeTime at={run.finished_at ?? run.started_at} className="text-muted-foreground" /> : <span className="text-muted-foreground">{backups ? "No backup yet" : "–"}</span>}
                </ResourceCell>
                <ResourceCell from="lg" label="Next backup" className="text-muted-foreground">
                  {nextRunText(backups ? { running: run?.status === "running", paused: backups.paused, next_run: backups.next_run } : null)}
                </ResourceCell>
                <ResourceCell className="sm:text-right">
                  <div className="flex flex-wrap items-center gap-1 sm:justify-end">
                    {backups && <RunJobButton serverId={serverId} service={ref} kind="backup" disabled={run?.status === "running"} canDeploy={canDeploy} size="xs" />}
                  </div>
                </ResourceCell>
              </ResourceRow>
            );
          })}
        </ResourceBody>
      </ResourceTable>
    </div>
  );
}
