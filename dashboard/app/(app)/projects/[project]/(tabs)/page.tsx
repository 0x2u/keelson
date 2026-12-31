import type { Metadata } from "next";
import { LastChanges, SitesNow } from "@/components/kit/beside";
import { projectTabPage } from "@/components/projects/project-tab-page";
import { ServicesTab } from "@/components/projects/ServicesTab";
import { WithAside } from "@/components/ui/page";
import { runsMysql } from "@/lib/managed-database-core";
import { hasRuntime } from "@/lib/new-project-wizard-core";
import { loadCapabilities } from "@/lib/project-data";
import { lastPipelines, projectDocument } from "@/lib/project-pipeline-data";
import { requireSession } from "@/lib/session";
import { knownTarget } from "@/lib/volume-backup-data";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ project: string }> }): Promise<Metadata> {
  return { title: (await params).project };
}

export default async function ProjectPage({ params, searchParams }: { params: Promise<{ project: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireSession({ role: "read", project: (await params).project });
  return projectTabPage(params, searchParams, "services", async ({ fleet, project, placement, snapshot, canDeploy, canEdit }, _query, now) => {
    const id = placement.server.id;
    const [last, file, capabilities, backupTarget] = await Promise.all([
      lastPipelines(fleet, placement, now),
      canEdit ? projectDocument(id, placement.project.name) : undefined,
      loadCapabilities(id),
      canEdit ? knownTarget(id, snapshot.projects) : undefined,
    ]);
    return (
      <WithAside
        aside={
          <>
            <LastChanges snapshots={fleet.snapshots} now={now} about={(r) => r.project === project.name} />
            <SitesNow snapshots={fleet.snapshots} limited={false} project={project.name} />
          </>
        }
      >
        <ServicesTab
          project={project}
          placement={placement}
          last={last}
          canDeploy={canDeploy}
          file={file}
          connections={snapshot.connections}
          imageUpdates={capabilities.some((c) => c.family === "trigger" && c.name === "image_update")}
          redis={hasRuntime(capabilities, "service_address")}
          mysql={runsMysql(capabilities)}
          {...(backupTarget ? { backupTarget } : {})}
        />
      </WithAside>
    );
  });
}
