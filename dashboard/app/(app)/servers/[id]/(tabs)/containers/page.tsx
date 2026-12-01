import type { Metadata } from "next";
import { ContainersTable } from "@/components/servers/containers/ContainersTable";
import { loadServer } from "@/lib/data";
import { entityMetadata } from "@/lib/metadata";
import { serverServices } from "@/lib/server-containers-core";
import { serverSnapshot } from "@/lib/server-data";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  return entityMetadata("Containers", loadServer(id).name);
}

/** What runs on the server: the services its projects' files place on it, and the containers no file declares. Reads the snapshot and nothing else. */
export default async function ContainersPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const snapshot = await serverSnapshot(id);
  return <ContainersTable serverId={id} services={serverServices(snapshot.projects)} observed={snapshot.observed} />;
}
