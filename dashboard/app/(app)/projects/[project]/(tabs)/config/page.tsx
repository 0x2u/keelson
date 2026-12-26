import type { Metadata } from "next";
import { ProjectConfigPanel } from "@/components/config/ConfigPanels";
import { ReviewCard } from "@/components/projects/ReviewCard";
import { projectTabPage } from "@/components/projects/project-tab-page";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { PageBody } from "@/components/ui/page";
import { loadProjectFile, loadProjectReview } from "@/lib/project-data";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ project: string }> }): Promise<Metadata> {
  return { title: `Configuration · ${(await params).project}` };
}

/** The project's file as text: edited with the agent's live check, its versions, and the deletion of the project. */
export default async function ProjectConfigPage({ params, searchParams }: { params: Promise<{ project: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireSession({ role: "read", project: (await params).project });
  return projectTabPage(params, searchParams, "config", async ({ placement, canEdit }, query) => {
    const [file, review] = await Promise.all([loadProjectFile(placement.server.id, placement.project.name), loadProjectReview(placement.server.id, placement.project.name)]);
    // `?line=` opens the file where a service starts (the project page links each service there).
    const line = Number(Array.isArray(query.line) ? query.line[0] : query.line) || undefined;
    return (
      <PageBody>
        {review && <ReviewCard items={review} serverId={placement.server.id} project={placement.project.name} canEdit={canEdit} />}
        {file ? (
          <ProjectConfigPanel serverId={placement.server.id} project={placement.project.name} doc={file.doc} versions={file.versions} volumes={placement.project.volumes} canEdit={canEdit} line={line} />
        ) : (
          <Card>
            <EmptyState icon={<ICONS.config />} title="The file could not be read" description={`${placement.server.name} did not give this project's file. Try again in a moment.`} />
          </Card>
        )}
      </PageBody>
    );
  });
}
