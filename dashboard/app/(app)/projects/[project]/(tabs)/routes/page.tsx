import type { Metadata } from "next";
import { projectTabPage } from "@/components/projects/project-tab-page";
import { RoutesTab } from "@/components/projects/RoutesTab";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ project: string }> }): Promise<Metadata> {
  return { title: `Routes · ${(await params).project}` };
}

export default function ProjectRoutesPage({ params, searchParams }: { params: Promise<{ project: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  return projectTabPage(params, searchParams, "routes", ({ placement }) => <RoutesTab placement={placement} />);
}
