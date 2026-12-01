import type { Metadata } from "next";
import { ConfigTab } from "@/components/projects/ConfigTab";
import { projectTabPage } from "@/components/projects/project-tab-page";
import { Notice } from "@/components/states";
import { loadProjectFile } from "@/lib/project-data";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ project: string }> }): Promise<Metadata> {
  return { title: `Configuration · ${(await params).project}` };
}

export default function ProjectConfigPage({ params, searchParams }: { params: Promise<{ project: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  return projectTabPage(params, searchParams, "config", async ({ placement, canDeploy }) => {
    const file = await loadProjectFile(placement.server.id, placement.project.name);
    if (!file) return <Notice title="The file could not be read">{placement.server.name} did not give this project&apos;s file. Try again in a moment.</Notice>;
    return <ConfigTab serverId={placement.server.id} project={placement.project.name} doc={file.doc} versions={file.versions} volumes={placement.project.volumes} canEdit={canDeploy} />;
  });
}
