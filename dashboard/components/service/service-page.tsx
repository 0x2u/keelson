import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { LiveRefresh } from "@/components/kit/live";
import { ServiceStateBadge } from "@/components/kit/status";
import { CantTell } from "@/components/kit/unanswered";
import { VersionTag } from "@/components/kit/version";
import { tabBadges } from "@/components/projects/project-model";
import { hasMetrics, serviceTabHref, type ServiceTab } from "@/components/service/nav";
import { ProjectTabBadges } from "@/components/shell/scope";
import { Badge, StatusDot } from "@/components/ui/badge";
import { ICONS } from "@/components/ui/icons";
import { AppTile } from "@/components/ui/app-tile";
import { MetaItem, PageHeader } from "@/components/ui/page";
import { PillLinks, TabLinks } from "@/components/ui/tabs";
import type { Ref, ServiceView } from "@/contract/types";
import { serviceCrumbs } from "@/lib/nav-core";
import { findEnvironment, loadProjectContext, snapshotOf, type ProjectContext } from "@/lib/project-data";
import { DEFAULT_ENVIRONMENT, type Placement, type ProjectEnvironment } from "@/lib/projects-core";
import { kindLabel } from "@/lib/server-containers-core";
import { serviceStatus } from "@/lib/status-core";
import { cn } from "@/lib/utils";

type Query = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);

export interface ServiceContext {
  query: Query;
  generatedAt: number;
  serverId: string;
  snapshot: ProjectContext["snapshot"];
  placement: Placement;
  view: ServiceView;
  ref: Ref;
  canDeploy: boolean;
  canEdit: boolean;
  /** The environments of the service across the project: the ones the switch offers. */
  having: ProjectEnvironment[];
  chosen: ProjectEnvironment;
}

/**
 * What every tab of a service does around its own content: find the service in the environment `?env=` names (production when
 * none is), a 404 when it is not there, an honest "cannot tell" when a server did not answer, and put the content under the
 * service's header, its tabs and its environment switch. A tab gives its content and, when it has them, the header's actions.
 */
export async function servicePage(
  params: Promise<{ project: string; service: string }>,
  search: Promise<Query>,
  tab: ServiceTab,
  render: (ctx: ServiceContext) => Promise<{ actions?: ReactNode; children: ReactNode }> | { actions?: ReactNode; children: ReactNode },
): Promise<ReactNode> {
  const { project, service } = await params;
  const query = await search;
  const generatedAt = Date.now();
  const server = first(query.server);
  const lookup = await loadProjectContext(project, server);
  if ("missing" in lookup) {
    if (lookup.missing.unanswered.length === 0) notFound();
    return <CantTell servers={lookup.missing.unanswered} what="This service" />;
  }
  const { fleet, project: fp } = lookup;

  // The same service has one page per environment, `?env=`; production is the one that opens when none is named.
  // A server that only builds it is no place it runs: its page opens by its address, and is not offered beside the others.
  const all = fp.environments.filter((e) => e.services.some((s) => s.service === service));
  const running = all.filter((e) => e.services.some((s) => s.service === service && !s.build_only));
  const having = running.length > 0 ? running : all;
  const wanted = first(query.env);
  const chosen = wanted ? findEnvironment(fp, wanted, server) : (having.find((e) => e.env.name === DEFAULT_ENVIRONMENT) ?? having[0]);
  const view = chosen?.services.find((s) => s.service === service);
  if (!chosen || !view) notFound();

  const serverId = chosen.server.id;
  const snapshot = snapshotOf(fleet, serverId);
  const placement = fp.placements.find((p) => p.server.id === serverId);
  if (!snapshot || !placement) notFound();
  const ref = { project, service, env: view.env };

  const ctx: ServiceContext = { query, generatedAt, serverId, snapshot, placement, view, ref, canDeploy: snapshot.server.canDeploy, canEdit: snapshot.server.canDeploy && lookup.canEditFiles, having, chosen };
  const { actions, children } = await render(ctx);

  const status = serviceStatus(view.state);
  const cause = view.state_reason && status.tone !== "success" ? view.state_reason : undefined;
  const hrefFor = (env: string, to: ServiceTab) => serviceTabHref({ project, service, env }, to, server);
  const multiServer = new Set(having.map((e) => e.server.id)).size > 1;
  const environments = having.map((e) => {
    const s = e.services.find((x) => x.service === service) as ServiceView;
    const tone = serviceStatus(s.state).tone;
    return {
      href: hrefFor(e.env.name, tab),
      label: multiServer ? (
        <>
          {e.env.name}
          <span className="font-normal text-faint">{e.server.name}</span>
        </>
      ) : (
        e.env.name
      ),
      active: e === chosen,
      dot: <StatusDot tone={tone} label={serviceStatus(s.state).label} className="size-1.5" />,
    };
  });

  return (
    <>
      <ProjectTabBadges {...tabBadges(placement, snapshot.connections)} />
      <LiveRefresh servers={[serverId]} slices={["services", "deployments", "projects"]} />
      <PageHeader
        crumbs={serviceCrumbs(ref)}
        icon={<AppTile name={ref.project} size="lg" />}
        title={view.service}
        status={
          <>
            <ServiceStateBadge state={view.state} />
            {view.kind !== "container" && <Badge tone="outline">{kindLabel(view.kind)}</Badge>}
          </>
        }
        description={cause && <span className={cn(status.tone === "danger" ? "text-danger-text" : status.tone === "warning" ? "text-warning-text" : "text-muted")}>{cause}</span>}
        meta={
          <>
            <MetaItem>{view.env}</MetaItem>
            <MetaItem>{snapshot.server.name}</MetaItem>
            {view.version && (
              <span className="inline-flex items-center">
                <VersionTag image={view.version} serving={view.state === "live"} />
              </span>
            )}
            {!snapshot.server.canDeploy && <Badge tone="muted">Read-only</Badge>}
          </>
        }
        actions={actions}
      />
      <div className="mb-8 flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <TabLinks
          label="Service"
          tabs={[
            { href: hrefFor(view.env, "overview"), label: "Overview", icon: <ICONS.overview />, active: tab === "overview" },
            ...(hasMetrics(view) ? [{ href: hrefFor(view.env, "metrics"), label: "Metrics", icon: <ICONS.activity />, active: tab === "metrics" }] : []),
            ...(view.kind === "container" ? [{ href: hrefFor(view.env, "logs"), label: "Logs", icon: <ICONS.logs />, active: tab === "logs" }] : []),
            { href: hrefFor(view.env, "configuration"), label: "Configuration", icon: <ICONS.config />, active: tab === "configuration" },
          ]}
        />
        {environments.length > 1 && <PillLinks label="Environment" items={environments} />}
      </div>
      {children}
    </>
  );
}
