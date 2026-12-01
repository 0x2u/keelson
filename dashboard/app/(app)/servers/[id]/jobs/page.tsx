import type { Metadata } from "next";
import { CantTell } from "@/components/fleet/Unreachable";
import { JobsTable } from "@/components/jobs/JobsTable";
import { PageHeader } from "@/components/page-header";
import { loadServer } from "@/lib/data";
import { jobRows } from "@/lib/job-view-core";
import { entityTitle } from "@/lib/metadata";
import { serverCrumbs } from "@/lib/nav-core";
import { serverSnapshot } from "@/lib/server-data";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  return { title: entityTitle("Jobs", loadServer(id).name) };
}

/** The scheduled jobs of one server (the services of kind job of its projects), the ones that need a look first. */
export default async function ServerJobsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const server = loadServer(id);
  const snapshot = await serverSnapshot(id);
  const rows = jobRows(snapshot.projects);
  const crumbs = serverCrumbs(server, { label: "Jobs" });

  return (
    <>
      <PageHeader title="Jobs" breadcrumbs={crumbs} />
      {snapshot.reach !== "up" ? (
        <CantTell servers={[{ id, name: server.name, reason: snapshot.error }]} what="Jobs" />
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No jobs on this server. A service of kind job in a project&apos;s file runs a command, a request or a backup on a schedule, and shows up here.</p>
      ) : (
        <JobsTable serverId={id} rows={rows} canDeploy={snapshot.server.canDeploy} />
      )}
    </>
  );
}
