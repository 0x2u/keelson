import type { Metadata } from "next";
import { projectTabPage } from "@/components/projects/project-tab-page";
import { RoutesTab } from "@/components/projects/RoutesTab";
import { projectDocument } from "@/lib/project-pipeline-data";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ project: string }> }): Promise<Metadata> {
  return { title: `Routes · ${(await params).project}` };
}

export default async function ProjectRoutesPage({ params, searchParams }: { params: Promise<{ project: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireSession();
  return projectTabPage(params, searchParams, "routes", async ({ placement, canDeploy }, query) => {
    // The forms start from the file as written; without it (unreadable, or no right to write) the routes are only shown.
    const file = canDeploy ? await projectDocument(placement.server.id, placement.project.name) : undefined;
    const service = typeof query.service === "string" ? query.service : undefined;
    const env = typeof query.env === "string" ? query.env : undefined;
    return <RoutesTab placement={placement} file={file} {...(service && env ? { focus: { service, env } } : {})} />;
  });
}
