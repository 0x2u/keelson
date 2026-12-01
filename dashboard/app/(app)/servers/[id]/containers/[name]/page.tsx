import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { ServiceContainerControls } from "@/components/servers/containers/ServiceContainerControls";
import { ObservedFacts } from "@/components/servers/observed/ObservedFacts";
import { ServiceLive } from "@/components/projects/ServiceLive";
import { ServiceFacts } from "@/components/projects/ServiceFacts";
import { INLINE_LINK } from "@/components/layout";
import { Section } from "@/components/servers/ledger";
import { PageHeader } from "@/components/page-header";
import { StatusBadge } from "@/components/status";
import { AdoptDialog } from "@/components/servers/observed/AdoptDialog";
import { loadCapabilities } from "@/lib/capabilities";
import { loadServer } from "@/lib/data";
import { entityMetadata, routeName } from "@/lib/metadata";
import { refKey } from "@/lib/agent-core";
import { containerHref, findContainer, keepsAContainer, serviceTitle } from "@/lib/server-containers-core";
import { serverCrumbs, serverTabHref, serviceHref } from "@/lib/nav-core";
import { adoptTargets, notAdoptable } from "@/lib/observed-core";
import { healthProbe } from "@/lib/service-view-core";
import { serverSnapshot } from "@/lib/server-data";
import { containerStatus, serviceStatus } from "@/lib/status-core";

export async function generateMetadata({ params }: { params: Promise<{ id: string; name: string }> }): Promise<Metadata> {
  const { id, name } = await params;
  return entityMetadata(routeName(name), loadServer(id).name, "Container");
}

/**
 * One container of the server: a service's (state, controls, live logs and readings) or an observed one's (what Docker says
 * of it, and the way to adopt it). `name` is the service's reference ("project/service@env") or the observed container's name.
 */
export default async function ContainerPage({ params }: { params: Promise<{ id: string; name: string }> }) {
  const { id, name: raw } = await params;
  const name = decodeURIComponent(raw);
  const server = loadServer(id);
  const snapshot = await serverSnapshot(id);
  const found = findContainer(snapshot, name);
  if (!found) notFound();
  const listCrumb = { label: "Containers", href: `/servers/${encodeURIComponent(id)}/containers` };

  if (found.kind === "observed") {
    const o = found.observed;
    const reason = notAdoptable(o);
    return (
      <>
        <PageHeader
          breadcrumbs={serverCrumbs(server, listCrumb, { label: o.container })}
          title={o.container}
          status={<StatusBadge view={containerStatus(o.state)} />}
          description={<span className="font-mono text-xs">{o.image}</span>}
          actions={reason === undefined && snapshot.server.canDeploy ? <AdoptDialog serverId={id} container={o.container} targets={adoptTargets(snapshot.projects)} /> : undefined}
        />
        <div className="space-y-6">
          <p className="max-w-prose text-sm text-muted-foreground">
            Keelson shows this container and does not manage it. {reason ?? "No project's file declares it, so Keelson cannot start, stop or deploy it, and it has no logs here."}{" "}
            <Link href={serverTabHref(id, "observed")} className={INLINE_LINK}>
              See all observed containers
            </Link>
          </p>
          <ObservedFacts container={o} />
        </div>
      </>
    );
  }

  const s = found.service;
  const capabilities = (await loadCapabilities())?.capabilities ?? [];
  return (
    <>
      <PageHeader
        breadcrumbs={serverCrumbs(server, listCrumb, { label: serviceTitle(s) })}
        title={serviceTitle(s)}
        status={<StatusBadge view={serviceStatus(s.state)} />}
        description={
          <>
            Declared by the file of {s.project}.{" "}
            <Link href={serviceHref(s)} className={INLINE_LINK}>
              Open the service
            </Link>{" "}
            to deploy, roll back or promote it.
          </>
        }
        actions={keepsAContainer(s.kind) ? <ServiceContainerControls serverId={id} service={s} canDeploy={snapshot.server.canDeploy} /> : undefined}
      />
      <div className="space-y-8">
        <ServiceFacts service={s} probe={healthProbe(s.health, capabilities)} />
        {keepsAContainer(s.kind) ? (
          <Section title="Live">
            <ServiceLive serverId={id} service={refKey(s)} running={s.state !== "stopped" && s.version !== undefined} />
          </Section>
        ) : (
          <p className="max-w-prose text-sm text-muted-foreground">
            No container of its own: a {s.kind} service keeps no container running, so there are no live logs or readings to show here.{" "}
            <Link href={containerHref(id, name)} className={INLINE_LINK}>
              Reload
            </Link>
          </p>
        )}
      </div>
    </>
  );
}
