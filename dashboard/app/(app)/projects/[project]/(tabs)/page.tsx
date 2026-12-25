import type { Metadata } from "next";
import { projectTabPage } from "@/components/projects/project-tab-page";
import { ServicesTab } from "@/components/projects/ServicesTab";
import { lastPipelines, projectDocument } from "@/lib/project-pipeline-data";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ project: string }> }): Promise<Metadata> {
  return { title: (await params).project };
}

export default async function ProjectPage({ params, searchParams }: { params: Promise<{ project: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireSession();
  return projectTabPage(params, searchParams, "services", async ({ fleet, project, placement, snapshot, canDeploy }, _query, now) => {
    const [last, file] = await Promise.all([lastPipelines(fleet, placement, now), canDeploy ? projectDocument(placement.server.id, placement.project.name) : undefined]);
    return (
      <ServicesTab
        project={project}
        placement={placement}
        last={last}
        canDeploy={canDeploy}
        file={file}
        connections={snapshot.connections}
      />
    );
  });
}
