import type { Metadata } from "next";
import { ActivityTab } from "@/components/projects/ActivityTab";
import { projectTabPage } from "@/components/projects/project-tab-page";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ project: string }> }): Promise<Metadata> {
  return { title: `Activity · ${(await params).project}` };
}

export default function ProjectActivityPage({ params, searchParams }: { params: Promise<{ project: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  return projectTabPage(params, searchParams, "activity", ({ snapshot, placement }) => <ActivityTab project={placement.project.name} serverId={placement.server.id} deployments={snapshot.deployments.filter((d) => d.project === placement.project.name)} />);
}
