import type { Metadata } from "next";
import { CantTell } from "@/components/fleet/Unreachable";
import { DatabasesTable } from "@/components/databases/DatabasesTable";
import { PageHeader } from "@/components/page-header";
import { loadServer } from "@/lib/data";
import { databaseRows } from "@/lib/database-view-core";
import { entityTitle } from "@/lib/metadata";
import { serverCrumbs } from "@/lib/nav-core";
import { serverSnapshot } from "@/lib/server-data";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  return { title: entityTitle("Databases", loadServer(id).name) };
}

/** The databases of one server (the services of kind database of its projects), the ones whose backup needs a look first. */
export default async function ServerDatabasesPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const server = loadServer(id);
  const snapshot = await serverSnapshot(id);
  const rows = databaseRows(snapshot.projects);
  const crumbs = serverCrumbs(server, { label: "Databases" });

  return (
    <>
      <PageHeader title="Databases" breadcrumbs={crumbs} />
      {snapshot.reach !== "up" ? (
        <CantTell servers={[{ id, name: server.name, reason: snapshot.error }]} what="Databases" />
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No databases on this server. A service of kind database in a project&apos;s file is backed up on a schedule and can be restored from here.</p>
      ) : (
        <DatabasesTable serverId={id} rows={rows} canDeploy={snapshot.server.canDeploy} />
      )}
    </>
  );
}
