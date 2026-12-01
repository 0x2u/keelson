import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { CantTell } from "@/components/fleet/Unreachable";
import { LiveRefresh } from "@/components/LiveRefresh";
import { PageHeader } from "@/components/page-header";
import { ServiceNav, serviceTabHref, type ServiceTab } from "@/components/projects/ServiceNav";
import { StatusBadge } from "@/components/status";
import type { Ref, ServiceView } from "@/contract/types";
import { serviceCrumbs } from "@/lib/nav-core";
import { findEnvironment, loadProjectContext, snapshotOf, type ProjectContext } from "@/lib/project-data";
import { DEFAULT_ENVIRONMENT, type Placement, type ProjectEnvironment } from "@/lib/projects-core";
import { serviceStatus } from "@/lib/status-core";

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
  /** The environments of the service across the project: the ones the switch offers. */
  having: ProjectEnvironment[];
  chosen: ProjectEnvironment;
}

/**
 * What every tab page of a service does around its own content: find the service in the environment `?env=` names (production
 * when none is), a 404 when it is not there, an honest "cannot tell" when a server did not answer, and put the content under
 * the service's header and tabs. A tab gives its content and, when it has them, the actions the header carries.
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
  const having = fp.environments.filter((e) => e.services.some((s) => s.service === service));
  const wanted = first(query.env);
  const chosen = wanted ? findEnvironment(fp, wanted, server) : (having.find((e) => e.env.name === DEFAULT_ENVIRONMENT) ?? having[0]);
  const view = chosen?.services.find((s) => s.service === service);
  if (!chosen || !view) notFound();

  const serverId = chosen.server.id;
  const snapshot = snapshotOf(fleet, serverId);
  const placement = fp.placements.find((p) => p.server.id === serverId);
  if (!snapshot || !placement) notFound();
  const ref = { project, service, env: view.env };

  const ctx: ServiceContext = { query, generatedAt, serverId, snapshot, placement, view, ref, canDeploy: snapshot.server.canDeploy, having, chosen };
  const { actions, children } = await render(ctx);

  const status = serviceStatus(view.state);
  const hrefFor = (env: string, to: ServiceTab) => serviceTabHref({ project, service, env }, to, server);
  const environments = having.map((e) => ({ key: `${e.server.id}-${e.env.name}`, label: e.env.name, href: hrefFor(e.env.name, tab), current: e === chosen }));
  const cause = view.state_reason && status.tone !== "success" ? view.state_reason : undefined;

  return (
    <>
      <PageHeader
        title={view.service}
        breadcrumbs={serviceCrumbs(ref)}
        status={<StatusBadge view={status} />}
        description={
          <>
            <span>
              {view.kind} · {snapshot.server.name}
            </span>
            {cause && <span className={`mt-0.5 block ${status.tone === "danger" ? "text-destructive-text" : status.tone === "warning" ? "text-warning-text" : ""}`}>{cause}</span>}
          </>
        }
        actions={actions}
      />
      <LiveRefresh generatedAt={generatedAt} servers={[serverId]} slices={["services", "deployments", "projects"]} />
      <ServiceNav active={tab} tabs={{ overview: hrefFor(view.env, "overview"), configuration: hrefFor(view.env, "configuration") }} environments={environments} />
      {children}
    </>
  );
}
