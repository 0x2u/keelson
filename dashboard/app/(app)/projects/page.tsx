import Link from "next/link";
import type { Metadata } from "next";
import { LiveRefresh } from "@/components/LiveRefresh";
import { PageHeader } from "@/components/page-header";
import { CantTell, UnansweredNotice } from "@/components/fleet/Unreachable";
import { ProjectList } from "@/components/projects/ProjectList";
import { EmptyState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { newProjectHref } from "@/lib/nav-core";
import { loadFleet } from "@/lib/project-data";
import { projectRows } from "@/lib/project-view-core";

export const metadata: Metadata = { title: "Projects" };
export const dynamic = "force-dynamic";

export default async function ProjectsPage() {
  const generatedAt = Date.now(); // eslint-disable-line react-hooks/purity -- a server component renders once per request
  const { projects, unanswered, snapshots } = await loadFleet();
  const rows = projectRows(projects, generatedAt);
  const readOnly = snapshots.filter((s) => s.reach === "up" && !s.server.serves);
  const create = (
    <Button asChild>
      <Link href={newProjectHref()}>
        New project
      </Link>
    </Button>
  );
  return (
    <>
      <PageHeader title="Projects" actions={create} />
      <LiveRefresh generatedAt={generatedAt} slices={["projects", "services", "deployments", "status"]} />
      <div className="space-y-8">
        {rows.length > 0 && <UnansweredNotice servers={unanswered} what="Projects" />}
        {rows.length > 0 ? (
          <ProjectList rows={rows} />
        ) : unanswered.length > 0 ? (
          <Card>
            <CantTell servers={unanswered} what="Projects" />
          </Card>
        ) : (
          <EmptyState title="No projects yet" action={create}>
            {readOnly.length > 0 ? "The servers here only build: they run no project." : "Start from a repository, or from an image. Keelson writes the project's file, checks it with you, and deploys."}
          </EmptyState>
        )}
      </div>
    </>
  );
}
