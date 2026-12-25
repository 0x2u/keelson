import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { CantTell } from "@/components/kit/unanswered";
import { ContainerBadge } from "@/components/kit/status";
import { ImageRef } from "@/components/kit/version";
import { AdoptDialog } from "@/components/servers/observed/AdoptDialog";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { Section } from "@/components/ui/page";
import { RowLink, TBody, TD, TH, THead, TR, Table } from "@/components/ui/table";
import { publishedPorts } from "@/lib/format";
import { canRunServices } from "@/lib/machine-core";
import { entityMetadata } from "@/lib/metadata";
import { serverHref } from "@/lib/nav-core";
import { adoptTargets, notAdoptable } from "@/lib/observed-core";
import { containerHref } from "@/lib/server-containers-core";
import { serverSnapshot } from "@/lib/server-data";
import { requireSession } from "@/lib/session";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  await requireSession({ role: "read" });
  const { id } = await params;
  const { server } = await serverSnapshot(id);
  return entityMetadata("Observed", server.name);
}

/**
 * The containers Docker holds on this server that no project's file declares. Keelson shows them and does not manage them:
 * adopting one writes a service from its real state into a project's file, and from then on the file decides what runs.
 */
export default async function ObservedPage({ params }: { params: Promise<{ id: string }> }) {
  await requireSession({ role: "read" });
  const { id } = await params;
  const snapshot = await serverSnapshot(id);
  if (!canRunServices(snapshot.server)) redirect(serverHref(id));
  const description = "Keelson shows these containers and does not manage them. Adopt one to write it into a project's file; until then it cannot be started, stopped or deployed from here.";
  if (snapshot.reach !== "up") {
    return (
      <Section title="Observed containers" description={description}>
        <Card>
          <CantTell servers={[{ id, name: snapshot.server.name, reason: snapshot.error }]} what="The containers it observes" />
        </Card>
      </Section>
    );
  }
  if (snapshot.observed.length === 0) {
    return (
      <Card>
        <EmptyState icon={<ICONS.container />} title="Nothing observed" description="Every container on this server is declared by a project's file." />
      </Card>
    );
  }
  const targets = adoptTargets(snapshot.projects);
  return (
    <Section title="Observed containers" description={description}>
      <Card>
        <Table>
          <THead>
            <TR>
              <TH>Container</TH>
              <TH>State</TH>
              <TH className="hidden md:table-cell">Image</TH>
              <TH className="hidden sm:table-cell">Ports</TH>
              <TH className="text-right">
                <span className="sr-only">Adopt</span>
              </TH>
            </TR>
          </THead>
          <TBody>
            {snapshot.observed.map((o) => {
              const reason = notAdoptable(o);
              return (
                <TR key={o.container}>
                  <TD>
                    <RowLink href={containerHref(id, o.container)} className="font-mono text-[13px]">
                      {o.container}
                    </RowLink>
                  </TD>
                  <TD>
                    <ContainerBadge state={o.state} plain />
                  </TD>
                  <TD className="relative z-10 hidden max-w-72 md:table-cell">
                    <ImageRef value={o.image} copy={false} />
                  </TD>
                  <TD className="hidden font-mono text-xs sm:table-cell">{publishedPorts(o.ports) || <span className="font-sans text-faint">None published</span>}</TD>
                  <TD className="relative z-10 max-w-52 text-right">
                    {reason !== undefined ? <span className="text-xs text-muted">{reason}</span> : <AdoptDialog serverId={id} container={o.container} targets={targets} canDeploy={snapshot.server.canDeploy} />}
                  </TD>
                </TR>
              );
            })}
          </TBody>
        </Table>
      </Card>
    </Section>
  );
}
