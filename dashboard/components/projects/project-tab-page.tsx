import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { CantTell } from "@/components/kit/unanswered";
import { ProjectFrame } from "@/components/projects/ProjectFrame";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page";
import type { ProjectTabId } from "@/lib/nav-core";
import { loadProjectContext, type ProjectContext } from "@/lib/project-data";

type Query = Record<string, string | string[] | undefined>;

/**
 * What every tab page of a project does around its own content: find the project on the servers (`?server=` picks the copy
 * when several hold it), a 404 when every server that answered lacks it, an honest "cannot tell" when some did not answer,
 * and the project's head around the content. `render` returns the tab's body.
 */
export async function projectTabPage(params: Promise<{ project: string }>, search: Promise<Query>, active: ProjectTabId, render: (ctx: ProjectContext, query: Query, now: number) => Promise<ReactNode> | ReactNode): Promise<ReactNode> {
  const { project } = await params;
  const query = await search;
  const server = Array.isArray(query.server) ? query.server[0] : query.server;
  const now = Date.now();
  const ctx = await loadProjectContext(project, server);
  if ("missing" in ctx) {
    if (ctx.missing.unanswered.length === 0) notFound();
    return (
      <>
        <PageHeader
          title={project}
        />
        <Card>
          <CantTell servers={ctx.missing.unanswered} what="This project" />
        </Card>
      </>
    );
  }
  return (
    <ProjectFrame project={ctx.project} placement={ctx.placement} connections={ctx.snapshot.connections} active={active}>
      {await render(ctx, query, now)}
    </ProjectFrame>
  );
}
