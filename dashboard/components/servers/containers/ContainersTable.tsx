import Link from "next/link";
import { INLINE_LINK, TableCard } from "@/components/layout";
import { Section } from "@/components/servers/ledger";
import { StatusBadge } from "@/components/status";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { Observed, ServiceView } from "@/contract/types";
import { refKey } from "@/lib/agent-core";
import { shortRef, publishedPorts } from "@/lib/format";
import { serverTabHref } from "@/lib/nav-core";
import { containerHref, kindLabel, serviceTitle } from "@/lib/server-containers-core";
import { containerStatus, serviceStatus } from "@/lib/status-core";

/** What the projects' files place on this server, one row per service and environment: its state, what serves, where it answers. */
function ServicesTable({ serverId, services }: { serverId: string; services: ServiceView[] }) {
  return (
    <TableCard>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Service</TableHead>
            <TableHead>State</TableHead>
            <TableHead className="hidden sm:table-cell">Version</TableHead>
            <TableHead className="hidden md:table-cell">Answers at</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {services.map((s) => (
            <TableRow key={refKey(s)}>
              <TableCell>
                <Link href={containerHref(serverId, refKey(s))} className={INLINE_LINK}>
                  {serviceTitle(s)}
                </Link>
                <p className="text-xs text-muted-foreground">{kindLabel(s.kind)}</p>
              </TableCell>
              <TableCell>
                <div className="flex flex-wrap items-center gap-1.5">
                  <StatusBadge view={serviceStatus(s.state)} />
                  {s.stale.length > 0 && <span className="text-xs text-muted-foreground">Redeploy needed</span>}
                </div>
                {s.state_reason && <p className="mt-0.5 text-xs text-muted-foreground">{s.state_reason}</p>}
              </TableCell>
              <TableCell className="hidden font-mono text-xs sm:table-cell">{s.version ? shortRef(s.version) : <span className="font-sans text-muted-foreground">Not deployed</span>}</TableCell>
              <TableCell className="hidden font-mono text-xs md:table-cell">{s.hosts.length > 0 ? s.hosts.join(", ") : <span className="font-sans text-muted-foreground">No host</span>}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableCard>
  );
}

/** The containers Docker holds that no project's file declares: shown, never managed until adopted. */
function ObservedTable({ serverId, observed }: { serverId: string; observed: Observed[] }) {
  return (
    <TableCard>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Container</TableHead>
            <TableHead>State</TableHead>
            <TableHead className="hidden sm:table-cell">Image</TableHead>
            <TableHead className="hidden md:table-cell">Ports</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {observed.map((o) => (
            <TableRow key={o.container}>
              <TableCell>
                <Link href={containerHref(serverId, o.container)} className={INLINE_LINK}>
                  {o.container}
                </Link>
              </TableCell>
              <TableCell>
                <StatusBadge view={containerStatus(o.state)} />
              </TableCell>
              <TableCell className="hidden font-mono text-xs break-all sm:table-cell">{o.image}</TableCell>
              <TableCell className="hidden font-mono text-xs md:table-cell">{publishedPorts(o.ports) || <span className="font-sans text-muted-foreground">None published</span>}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableCard>
  );
}

/** Everything that runs on the server: the services of its projects, and the containers it holds that no file declares. */
export function ContainersTable({ serverId, services, observed }: { serverId: string; services: ServiceView[]; observed: Observed[] }) {
  if (services.length === 0 && observed.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">Nothing runs here yet. No project&apos;s file places a service on this server, and Docker holds no other container.</p>
    );
  }
  return (
    <div className="space-y-8">
      <Section title="Services">{services.length === 0 ? <p className="text-sm text-muted-foreground">No project&apos;s file places a service on this server.</p> : <ServicesTable serverId={serverId} services={services} />}</Section>
      {observed.length > 0 && (
        <Section
          title="Observed"
          action={
            <Link href={serverTabHref(serverId, "observed")} className={INLINE_LINK}>
              Adopt on the Observed tab
            </Link>
          }
        >
          <ObservedTable serverId={serverId} observed={observed} />
        </Section>
      )}
    </div>
  );
}
