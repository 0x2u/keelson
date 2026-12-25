import type { Metadata } from "next";
import { projectTabPage } from "@/components/projects/project-tab-page";
import { ResourcesTab } from "@/components/projects/ResourcesTab";
import { loadSecrets } from "@/lib/project-data";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ project: string }> }): Promise<Metadata> {
  return { title: `Resources · ${(await params).project}` };
}

export default async function ProjectResourcesPage({ params, searchParams }: { params: Promise<{ project: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireSession({ role: "read", project: (await params).project });
  return projectTabPage(params, searchParams, "resources", async ({ project, placement }) => <ResourcesTab project={project} placement={placement} secrets={await loadSecrets(placement.server.id, placement.project.name)} />);
}
