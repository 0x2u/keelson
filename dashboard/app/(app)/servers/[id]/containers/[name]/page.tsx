import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { LiveRefresh } from "@/components/kit/live";
import { ContainerBadge, ServiceStateBadge } from "@/components/kit/status";
import { ImageRef } from "@/components/kit/version";
import { AdoptDialog } from "@/components/servers/observed/AdoptDialog";
import { ObservedFacts } from "@/components/servers/observed/ObservedFacts";
import { ContainerControls } from "@/components/service/ContainerControls";
import { ServiceLive } from "@/components/service/ServiceLive";
import { ServingCard } from "@/components/service/ServingCard";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { MetaItem, PageBody, PageHeader, Section } from "@/components/ui/page";
import { RelativeTime } from "@/components/ui/time";
import { refKey } from "@/lib/agent-core";
import { loadServer } from "@/lib/data";
import { publishedPorts } from "@/lib/format";
import { entityMetadata, routeName } from "@/lib/metadata";
import { serverCrumbs, serverTabHref, serviceHref } from "@/lib/nav-core";
import { adoptTargets, notAdoptable } from "@/lib/observed-core";
import { loadCapabilities } from "@/lib/project-data";
import { findContainer, keepsAContainer, kindLabel, serviceTitle } from "@/lib/server-containers-core";
import { serverSnapshot } from "@/lib/server-data";
import { healthProbe } from "@/lib/service-view-core";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

type Params = Promise<{ id: string; name: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { id, name } = await params;
  return entityMetadata(routeName(name), loadServer(id).name, "Container");
}

/**
 * One container of the server: a service's (its state, start/restart/stop, live readings and log) or an observed one's (what
 * Docker says of it, and the way to adopt it). `name` is the service's reference ("project/service@env") or the observed
 * container's name.
 */
export default async function ContainerPage({ params }: { params: Params }) {
  await requireSession({ role: "read" });
  const { id, name: raw } = await params;
  const name = decodeURIComponent(raw);
  const server = loadServer(id);
  const snapshot = await serverSnapshot(id);
  const found = findContainer(snapshot, name);
  if (!found) notFound();
  const listCrumb = { label: "Services", href: serverTabHref(id, "containers") };

  if (found.kind === "observed") {
    const o = found.observed;
    const reason = notAdoptable(o);
    const ports = publishedPorts(o.ports);
    return (
      <>
        <LiveRefresh servers={[id]} slices={["observed", "projects"]} />
        <PageHeader
          crumbs={serverCrumbs(server, listCrumb, { label: o.container })}
          title={o.container}
          status={
            <>
              <ContainerBadge state={o.state} />
              <Badge tone="outline">Not managed</Badge>
            </>
          }
          meta={
            <>
              <ImageRef value={o.image} />
              {ports && <MetaItem>{ports}</MetaItem>}
              <MetaItem>
                created <RelativeTime at={o.created} />
              </MetaItem>
            </>
          }
          actions={reason === undefined ? <AdoptDialog serverId={id} container={o.container} targets={adoptTargets(snapshot.projects)} canDeploy={snapshot.server.canDeploy} /> : undefined}
        />
        <PageBody>
          <Callout
            tone="muted"
            title="Keelson shows this container and does not manage it"
            actions={
              <Button variant="ghost" size="sm" asChild>
                <Link href={serverTabHref(id, "observed")}>All observed containers</Link>
              </Button>
            }
          >
            {reason ?? "No project's file declares it, so Keelson cannot start, stop or deploy it, and it has no logs here."}
          </Callout>
          <Section title="What Docker says">
            <ObservedFacts container={o} />
          </Section>
        </PageBody>
      </>
    );
  }

  const s = found.service;
  const capabilities = await loadCapabilities(id);
  const title = serviceTitle(s);
  const keeps = keepsAContainer(s.kind);
  return (
    <>
      <LiveRefresh servers={[id]} slices={["services", "deployments", "projects"]} />
      <PageHeader
        crumbs={serverCrumbs(server, listCrumb, { label: title })}
        title={title}
        status={
          <>
            <ServiceStateBadge state={s.state} />
            <Badge tone="outline">{kindLabel(s.kind)}</Badge>
          </>
        }
        description={s.state_reason && s.state !== "live" ? s.state_reason : undefined}
        meta={
          <>
            {s.version && <ImageRef value={s.version} serving={s.state === "live"} />}
            <MetaItem>
              Declared by{" "}
              <Link href={serviceHref(s)} className="font-medium text-fg hover:underline hover:underline-offset-4">
                {s.project}/{s.service}
              </Link>{" "}
              in {s.env}
            </MetaItem>
            {!snapshot.server.canDeploy && <Badge tone="muted">Read-only</Badge>}
          </>
        }
        actions={keeps ? <ContainerControls serverId={id} service={s} canDeploy={snapshot.server.canDeploy} /> : undefined}
      />
      <PageBody>
        <Callout
          tone="muted"
          icon={<ICONS.service />}
          actions={
            <Button variant="secondary" size="sm" asChild>
              <Link href={serviceHref(s)}>Open the service</Link>
            </Button>
          }
        >
          Declared by the file of {s.project}. Deploy, roll back or promote it from its service page.
        </Callout>
        <Section title="Serving">
          <ServingCard service={s} probe={healthProbe(s.health, capabilities)} serverId={id} canDeploy={snapshot.server.canDeploy} />
        </Section>
        {keeps ? (
          <Section title="Live" description="CPU, memory and network over the last minute, and the container's log as it is written.">
            <ServiceLive key={s.updated_at} serverId={id} service={refKey(s)} running={s.state !== "stopped" && s.version !== undefined} />
          </Section>
        ) : (
          <Callout tone="muted" title="No container of its own">
            A {kindLabel(s.kind).toLowerCase()} service keeps no container running, so there are no live logs or readings to show here.
          </Callout>
        )}
      </PageBody>
    </>
  );
}
