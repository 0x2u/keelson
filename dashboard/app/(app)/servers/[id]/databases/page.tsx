import type { Metadata } from "next";
import { DatabasesTable } from "@/components/databases/DatabasesTable";
import { MySQLCard } from "@/components/databases/MySQLCard";
import { OffsiteCallout } from "@/components/databases/OffsiteCallout";
import { PostgresCard } from "@/components/databases/PostgresCard";
import { LiveRefresh } from "@/components/kit/live";
import { CantTell } from "@/components/kit/unanswered";
import { ServerHeader } from "@/components/servers/ServerHeader";
import { Card } from "@/components/ui/card";
import { Stat, STAT_GROUP } from "@/components/ui/data";
import { EmptyState } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { PageBody, Section } from "@/components/ui/page";
import { RelativeTime } from "@/components/ui/time";
import { refKey } from "@/lib/agent-core";
import { loadServer } from "@/lib/data";
import { databaseRows, isProblem } from "@/lib/database-view-core";
import { entityTitle } from "@/lib/metadata";
import { localBackups } from "@/lib/offsite-core";
import { managedMySQL, managedPostgres, serverSnapshot } from "@/lib/server-data";
import { requireSession } from "@/lib/session";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  return { title: entityTitle("Databases", loadServer(id).name) };
}

/** The databases of one server (the services of kind database of its projects), the ones whose backup needs a look first. */
export default async function ServerDatabasesPage({ params }: { params: Promise<{ id: string }> }) {
  await requireSession({ role: "read" });
  const { id } = await params;
  const server = loadServer(id);
  const snapshot = await serverSnapshot(id);
  const rows = databaseRows(snapshot.projects);
  const look = rows.filter((r) => isProblem(r.state)).length;
  const managed = rows.filter((r) => r.database.managed).length;
  const runs = (engine: string) => rows.some((r) => r.database.managed && r.database.engine === engine);
  const [postgres, mysql] = await Promise.all([runs("postgres") ? managedPostgres(id) : null, runs("mysql") ? managedMySQL(id) : null]);
  const backedUp = rows.filter((r) => r.state === "ok").length;
  const local = localBackups(rows.map((r) => r.service));
  const buckets = snapshot.connections.filter((c) => c.type === "s3" && c.defined && c.missing.length === 0).map((c) => c.name);
  const next = rows
    .filter((r) => r.database.backups?.next_run && !r.database.backups.paused)
    .sort((a, b) => Date.parse(a.database.backups?.next_run as string) - Date.parse(b.database.backups?.next_run as string))[0];

  return (
    <>
      <LiveRefresh servers={[id]} slices={["status", "projects", "services"]} />
      <ServerHeader serverId={id} />
      <PageBody>
        {snapshot.reach !== "up" ? (
          <Card>
            <CantTell servers={[{ id, name: server.name, reason: snapshot.error }]} what="Its databases" />
          </Card>
        ) : rows.length === 0 ? (
          <Card>
            <EmptyState
              icon={<ICONS.database />}
              title="No databases on this server"
              description="A service of kind database in a project's file is backed up on a schedule, can be restored and tested from here, and shows up in this list."
            />
          </Card>
        ) : (
          <>
            <div className={STAT_GROUP} role="group" aria-label="Database summary">
              <Stat label="Databases" value={rows.length} hint={`${managed} managed, ${rows.length - managed} external`} />
              <Stat label="Need a look" value={look} tone={look > 0 ? "danger" : "success"} hint={look > 0 ? `${look === 1 ? "A backup" : "Backups"} failed, overdue, paused or missing` : "Every backup is in order"} />
              <Stat label="Backed up" value={backedUp} unit={`of ${rows.length}`} tone={backedUp === rows.length ? "success" : undefined} hint="Last backup succeeded" />
              <Stat
                label="Next backup"
                value={next?.database.backups?.next_run ? <RelativeTime at={next.database.backups.next_run} future /> : "–"}
                hint={next ? <span className="font-mono [overflow-wrap:anywhere]">{refKey(next.ref)}</span> : "Nothing scheduled"}
              />
            </div>
            {local.length > 0 && <OffsiteCallout server={{ id, name: server.name }} databases={local.map(refKey)} buckets={buckets} canDeploy={snapshot.server.canDeploy} />}
            <Section title="Databases" description="Those whose backup needs a look first. Open one to restore it, test a restore or prove its key.">
              <DatabasesTable serverId={id} rows={rows} canDeploy={snapshot.server.canDeploy} />
            </Section>
            {postgres?.exists && (
              <Section title="Managed PostgreSQL" description="The server Keelson runs for the managed databases.">
                <PostgresCard serverId={id} postgres={postgres} canDeploy={snapshot.server.canDeploy} />
              </Section>
            )}
            {mysql?.exists && (
              <Section title="Managed MySQL" description="The server Keelson runs for the managed databases that use MySQL.">
                <MySQLCard serverId={id} mysql={mysql} canDeploy={snapshot.server.canDeploy} />
              </Section>
            )}
          </>
        )}
      </PageBody>
    </>
  );
}
