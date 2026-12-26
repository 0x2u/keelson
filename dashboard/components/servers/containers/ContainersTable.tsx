import type { Observed, ServiceView } from "@/contract/types";
import { ContainerBadge, ServiceStateBadge } from "@/components/kit/status";
import { ImageRef } from "@/components/kit/version";
import { Version } from "@/components/servers/parts";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { PageBody, Section, TextLink } from "@/components/ui/page";
import { RowLink, TBody, TD, TH, THead, TR, Table } from "@/components/ui/table";
import { refKey } from "@/lib/agent-core";
import { publishedPorts } from "@/lib/format";
import { serverTabHref } from "@/lib/nav-core";
import { containerHref, kindLabel, serviceTitle } from "@/lib/server-containers-core";

/** What the projects' files place on this server, one row per service and environment: its state, what serves, where it answers. */
function ServicesTable({ serverId, services }: { serverId: string; services: ServiceView[] }) {
  return (
    <Card>
      <Table>
        <THead>
          <TR>
            <TH>Service</TH>
            <TH>State</TH>
            <TH className="hidden sm:table-cell">Version</TH>
            <TH className="hidden md:table-cell">Answers at</TH>
          </TR>
        </THead>
        <TBody>
          {services.map((s) => (
            <TR key={refKey(s)}>
              <TD>
                <RowLink href={containerHref(serverId, refKey(s))}>{serviceTitle(s)}</RowLink>
                <p className="text-xs text-faint">{kindLabel(s.kind)}</p>
              </TD>
              <TD className="max-w-80">
                <div className="flex flex-wrap items-center gap-1.5">
                  <ServiceStateBadge state={s.state} plain />
                  {s.stale.length > 0 && <Badge tone="warning">Redeploy needed</Badge>}
                </div>
                {s.state_reason && <p className="mt-0.5 truncate text-xs text-muted" title={s.state_reason}>{s.state_reason}</p>}
              </TD>
              <TD className="relative z-10 hidden sm:table-cell">
                <Version value={s.version} />
              </TD>
              <TD className="hidden font-mono text-xs md:table-cell">{s.hosts.length > 0 ? s.hosts.join(", ") : <span className="font-sans text-faint">No host</span>}</TD>
            </TR>
          ))}
        </TBody>
      </Table>
    </Card>
  );
}

/** The containers Docker holds that no project's file declares: shown, never managed until adopted. */
function ObservedTable({ serverId, observed }: { serverId: string; observed: Observed[] }) {
  return (
    <Card>
      <Table>
        <THead>
          <TR>
            <TH>Container</TH>
            <TH>State</TH>
            <TH className="hidden sm:table-cell">Image</TH>
            <TH className="hidden md:table-cell">Ports</TH>
          </TR>
        </THead>
        <TBody>
          {observed.map((o) => (
            <TR key={o.container}>
              <TD>
                <RowLink href={containerHref(serverId, o.container)} className="font-mono text-[13px]">
                  {o.container}
                </RowLink>
              </TD>
              <TD>
                <ContainerBadge state={o.state} plain />
              </TD>
              <TD className="relative z-10 hidden max-w-72 sm:table-cell">
                <ImageRef value={o.image} copy={false} />
              </TD>
              <TD className="hidden font-mono text-xs md:table-cell">{publishedPorts(o.ports) || <span className="font-sans text-faint">None published</span>}</TD>
            </TR>
          ))}
        </TBody>
      </Table>
    </Card>
  );
}

/** What stays up on the server: the services of its projects, and the containers it holds that no file declares. */
export function ContainersTable({ serverId, services, observed }: { serverId: string; services: ServiceView[]; observed: Observed[] }) {
  if (services.length === 0 && observed.length === 0) {
    return (
      <Card>
        <EmptyState icon={<ICONS.container />} title="Nothing runs here yet" description="No project's file places a service on this server, and Docker holds no other container." />
      </Card>
    );
  }
  return (
    <PageBody>
      <Section title="Services" description="What the projects' files keep running or serve here." actions={<TextLink href={serverTabHref(serverId, "jobs")}>Jobs have their own page</TextLink>}>
        {services.length === 0 ? (
          <Card>
            <EmptyState size="row" icon={<ICONS.service />} title="No project's file places a service on this server." />
          </Card>
        ) : (
          <ServicesTable serverId={serverId} services={services} />
        )}
      </Section>
      {observed.length > 0 && (
        <Section title="Observed" description="Containers no project's file declares." actions={<TextLink href={serverTabHref(serverId, "observed")}>Adopt on the Observed tab</TextLink>}>
          <ObservedTable serverId={serverId} observed={observed} />
        </Section>
      )}
    </PageBody>
  );
}
