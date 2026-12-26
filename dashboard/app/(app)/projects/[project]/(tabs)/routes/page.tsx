import type { Metadata } from "next";
import { projectTabPage } from "@/components/projects/project-tab-page";
import { RoutesTab } from "@/components/projects/RoutesTab";
import { loadCapabilities } from "@/lib/project-data";
import { projectDocument } from "@/lib/project-pipeline-data";
import { requireSession } from "@/lib/session";
import { siteChecks } from "@/lib/site-watch";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ project: string }> }): Promise<Metadata> {
  return { title: `Routes · ${(await params).project}` };
}

export default async function ProjectRoutesPage({ params, searchParams }: { params: Promise<{ project: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireSession({ role: "read", project: (await params).project });
  return projectTabPage(params, searchParams, "routes", async ({ placement, canEdit }, query) => {
    // The forms start from the file as written; without it (unreadable, or no right to write) the routes are only shown.
    const file = canEdit ? await projectDocument(placement.server.id, placement.project.name) : undefined;
    const passwords = file ? (await loadCapabilities(placement.server.id)).some((c) => c.family === "route_feature" && c.name === "access.basic_auth" && c.state === "I") : false;
    const service = typeof query.service === "string" ? query.service : undefined;
    const env = typeof query.env === "string" ? query.env : undefined;
    const sites = siteChecks().filter((c) => c.serverId === placement.server.id);
    return <RoutesTab placement={placement} file={file} passwords={passwords} sites={sites} {...(service && env ? { focus: { service, env } } : {})} />;
  });
}
