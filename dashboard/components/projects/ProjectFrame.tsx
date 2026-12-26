import { ExternalLinkIcon } from "lucide-react";
import type { ReactNode } from "react";
import { MayLink } from "@/components/kit/access";
import { LiveRefresh } from "@/components/kit/live";
import { ServiceStateBadge } from "@/components/kit/status";
import { tabBadges } from "@/components/projects/project-model";
import { ServerPicker } from "@/components/projects/ServerPicker";
import { ProjectTabBadges } from "@/components/shell/scope";
import { AppTile } from "@/components/ui/app-tile";
import { StatusBadge } from "@/components/ui/badge";
import { MetaItem, PageHeader } from "@/components/ui/page";
import type { ConnectionView } from "@/contract/types";
import { projectTabHref, serverHref, type ProjectTabId } from "@/lib/nav-core";
import type { FleetProject, Placement } from "@/lib/projects-core";

const LINK = "rounded-sm text-muted transition-colors hover:text-fg";

/**
 * The head of every tab of a project: its state over every server that holds it, where it runs and what it is built from,
 * and, when several servers hold it, which one's copy the page shows. It feeds the header's tabs their counts and dots.
 */
export function ProjectFrame({ project, placement, connections, active, children }: { project: FleetProject; placement: Placement; connections: readonly ConnectionView[]; active: ProjectTabId; children: ReactNode }) {
  const source = placement.project.source;
  const github = source?.repo && (source.provider === undefined || source.provider === "github");
  const badges = tabBadges(placement, connections);
  return (
    <>
      <PageHeader
        icon={<AppTile name={project.name} size="lg" />}
        title={project.name}
        status={project.enabled ? <ServiceStateBadge state={project.state} /> : <StatusBadge view={{ tone: "muted", label: "Disabled" }} />}
        meta={
          <>
            <MetaItem>
              {project.placements.map((pl, i) => (
                <span key={pl.server.id}>
                  {i > 0 && <span className="text-faint"> + </span>}
                  <MayLink href={serverHref(pl.server.id)} className={LINK}>
                    {pl.server.name}
                  </MayLink>
                </span>
              ))}
            </MetaItem>
            {source?.repo && (
              <MetaItem>
                {github ? (
                  <a href={`https://github.com/${source.repo}`} target="_blank" rel="noreferrer" className={`${LINK} inline-flex items-center gap-1 font-mono text-xs`}>
                    {source.repo}
                    <ExternalLinkIcon className="size-3" aria-hidden />
                  </a>
                ) : (
                  <span className="font-mono text-xs">{source.repo}</span>
                )}
                {source.branch && <span className="font-mono text-xs text-faint"> · {source.branch}</span>}
              </MetaItem>
            )}
            {source?.dir && (
              <MetaItem>
                <span className="font-mono text-xs">{source.dir}</span>
              </MetaItem>
            )}
            {!source?.repo && !source?.dir && <MetaItem>Runs images</MetaItem>}
          </>
        }
        actions={<ServerPicker project={project} current={placement.server.id} hrefOf={(id) => `${projectTabHref(project.name, active)}?server=${encodeURIComponent(id)}`} />}
      />
      <ProjectTabBadges counts={badges.counts} attention={badges.attention} />
      <LiveRefresh servers={project.placements.map((pl) => pl.server.id)} slices={["projects", "services", "deployments", "connections"]} />
      {children}
    </>
  );
}
