import type { ReactNode } from "react";
import { LiveRefresh } from "@/components/LiveRefresh";
import { PageHeader } from "@/components/page-header";
import { ServerPicker } from "@/components/projects/ServerPicker";
import { ProjectTabs } from "@/components/projects/ProjectTabs";
import { StatusBadge } from "@/components/status";
import type { ConnectionView } from "@/contract/types";
import { projectCrumbs, projectTabHref, type ProjectTabId } from "@/lib/nav-core";
import { projectTabsOf } from "@/lib/project-view-core";
import type { FleetProject, Placement } from "@/lib/projects-core";
import { serviceStatus } from "@/lib/status-core";

/** The frame every tab of a project sits in: the header (state, then server and what it is built from in one muted line), the server that is shown when several hold the project, the tab bar. */
export function ProjectFrame({ project, placement, connections, active, generatedAt, children }: { project: FleetProject; placement: Placement; connections: readonly ConnectionView[]; active: ProjectTabId; generatedAt: number; children: ReactNode }) {
  const source = placement.project.source;
  // The server picker below already names the servers when several hold the project.
  const line = [project.placements.length < 2 ? placement.server.name : undefined, source?.repo ? `${source.repo}${source.branch ? ` (${source.branch})` : ""}` : undefined].filter(Boolean).join(" · ");
  return (
    <>
      <PageHeader
        title={project.name}
        breadcrumbs={projectCrumbs(project.name)}
        status={<StatusBadge view={project.enabled ? serviceStatus(project.state) : { tone: "muted", label: "Disabled" }} />}
        description={line || undefined}
      />
      <LiveRefresh generatedAt={generatedAt} servers={[placement.server.id]} slices={["projects", "services", "deployments", "connections"]} />
      <ServerPicker servers={project.placements.map((p) => p.server)} current={placement.server.id} hrefOf={(id) => `${projectTabHref(project.name, active)}?server=${encodeURIComponent(id)}`} />
      <ProjectTabs project={project.name} tabs={projectTabsOf(placement, connections)} />
      {children}
    </>
  );
}
