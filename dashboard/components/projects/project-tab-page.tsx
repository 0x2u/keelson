import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { CantTell } from "@/components/fleet/Unreachable";
import { ProjectFrame } from "@/components/projects/ProjectFrame";
import type { ProjectTabId } from "@/lib/nav-core";
import { loadProjectContext, type ProjectContext } from "@/lib/project-data";

type Search = Promise<Record<string, string | string[] | undefined>>;

/**
 * What every tab page of a project does around its own content: find the project on the servers (a 404 when every server that
 * answered lacks it, an honest "cannot tell" when some did not answer), and put the content in the project's frame.
 */
export async function projectTabPage(params: Promise<{ project: string }>, search: Search, active: ProjectTabId, render: (ctx: ProjectContext, query: Record<string, string | string[] | undefined>, now: number) => Promise<ReactNode> | ReactNode): Promise<ReactNode> {
  const { project } = await params;
  const query = await search;
  const server = Array.isArray(query.server) ? query.server[0] : query.server;
  const generatedAt = Date.now();
  const ctx = await loadProjectContext(project, server);
  if ("missing" in ctx) {
    if (ctx.missing.unanswered.length === 0) notFound();
    return <CantTell servers={ctx.missing.unanswered} what="This project" />;
  }
  return (
    <ProjectFrame project={ctx.project} placement={ctx.placement} connections={ctx.snapshot.connections} active={active} generatedAt={generatedAt}>
      {await render(ctx, query, generatedAt)}
    </ProjectFrame>
  );
}
