import type { Metadata } from "next";
import { UsedConnections } from "@/components/projects/ConnectionsTab";
import { projectTabPage } from "@/components/projects/project-tab-page";
import { serviceLink } from "@/components/projects/project-model";
import { connectionsUsed } from "@/lib/project-view-core";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ project: string }> }): Promise<Metadata> {
  return { title: `Connections · ${(await params).project}` };
}

export default async function ProjectConnectionsPage({ params, searchParams }: { params: Promise<{ project: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireSession({ role: "read", project: (await params).project });
  return projectTabPage(params, searchParams, "connections", ({ project, placement, snapshot }) => (
    <UsedConnections
      items={connectionsUsed(placement, snapshot.connections)}
      server={placement.server.name}
      serviceHrefOf={(service) => serviceLink(placement.project.services.find((s) => s.service === service && s.env === "production") ?? placement.project.services.find((s) => s.service === service) ?? { project: placement.project.name, service, env: "production" }, project, placement.server.id)}
    />
  ));
}
