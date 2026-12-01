import Link from "next/link";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { CantTell } from "@/components/fleet/Unreachable";
import { INLINE_LINK, TableCard } from "@/components/layout";
import { AdoptDialog } from "@/components/servers/observed/AdoptDialog";
import { ContainerBadge } from "@/components/status";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { publishedPorts } from "@/lib/format";
import { canRunServices } from "@/lib/machine-core";
import { entityMetadata } from "@/lib/metadata";
import { serverHref } from "@/lib/nav-core";
import { adoptTargets, notAdoptable } from "@/lib/observed-core";
import { containerHref } from "@/lib/server-containers-core";
import { serverSnapshot } from "@/lib/server-data";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const { server } = await serverSnapshot(id);
  return entityMetadata("Observed", server.name);
}

/**
 * The containers Docker holds on this server that no project's file declares. Keelson shows them and does not manage them:
 * adopting one writes a service from its real state into a project's file, and from then on the file decides what runs.
 */
export default async function ObservedPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const snapshot = await serverSnapshot(id);
  if (!canRunServices(snapshot.server)) redirect(serverHref(id));
  if (snapshot.reach !== "up") return <CantTell servers={[{ id, name: snapshot.server.name, reason: snapshot.error }]} what="The containers it observes" />;
  if (snapshot.observed.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">Nothing observed. Every container on this server is declared by a project&apos;s file.</p>
    );
  }
  const targets = adoptTargets(snapshot.projects);
  return (
    <div className="space-y-3">
      <p className="max-w-prose text-sm text-muted-foreground">
        Keelson shows these containers and does not manage them. Adopt one to write it into a project&apos;s file; until then it cannot be started, stopped or deployed from here.
      </p>
      <TableCard>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Container</TableHead>
              <TableHead>State</TableHead>
              <TableHead className="hidden md:table-cell">Image</TableHead>
              <TableHead className="hidden sm:table-cell">Ports</TableHead>
              <TableHead className="text-right">
                <span className="sr-only">Adopt</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {snapshot.observed.map((o) => {
              const reason = notAdoptable(o);
              return (
                <TableRow key={o.container}>
                  <TableCell>
                    <Link href={containerHref(id, o.container)} className={INLINE_LINK}>
                      {o.container}
                    </Link>
                  </TableCell>
                  <TableCell>
                    <ContainerBadge state={o.state} />
                  </TableCell>
                  <TableCell className="hidden font-mono text-xs break-all md:table-cell">{o.image}</TableCell>
                  <TableCell className="hidden font-mono text-xs sm:table-cell">{publishedPorts(o.ports) || <span className="font-sans text-muted-foreground">None published</span>}</TableCell>
                  <TableCell className="max-w-44 text-right whitespace-normal">
                    {reason !== undefined ? <span className="text-xs text-muted-foreground">{reason}</span> : snapshot.server.canDeploy ? <AdoptDialog serverId={id} container={o.container} targets={targets} /> : <span className="text-xs text-muted-foreground">Read-only</span>}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </TableCard>
    </div>
  );
}
