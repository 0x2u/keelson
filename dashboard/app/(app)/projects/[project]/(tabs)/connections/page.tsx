import type { Metadata } from "next";
import { UsedConnections } from "@/components/projects/ConnectionsTab";
import { projectTabPage } from "@/components/projects/project-tab-page";
import { serviceHref } from "@/lib/nav-core";
import { connectionsUsed } from "@/lib/project-view-core";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ project: string }> }): Promise<Metadata> {
  return { title: `Connections · ${(await params).project}` };
}

export default function ProjectConnectionsPage({ params, searchParams }: { params: Promise<{ project: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  return projectTabPage(params, searchParams, "connections", ({ placement, snapshot }) => (
    <UsedConnections items={connectionsUsed(placement, snapshot.connections)} serviceHrefOf={(service) => serviceHref(placement.project.services.find((s) => s.service === service) ?? { project: placement.project.name, service, env: "production" })} />
  ));
}
