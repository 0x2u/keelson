import type { Metadata } from "next";
import { EnvironmentsTab } from "@/components/projects/EnvironmentsTab";
import { projectTabPage } from "@/components/projects/project-tab-page";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ project: string }> }): Promise<Metadata> {
  return { title: `Environments · ${(await params).project}` };
}

export default function ProjectEnvironmentsPage({ params, searchParams }: { params: Promise<{ project: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  return projectTabPage(params, searchParams, "environments", ({ placement, project, canDeploy }, _query, now) => <EnvironmentsTab placement={placement} project={project} now={now} canDeploy={canDeploy} />);
}
