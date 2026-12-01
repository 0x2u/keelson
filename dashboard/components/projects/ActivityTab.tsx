import Link from "next/link";
import { INLINE_LINK, TableCard } from "@/components/layout";
import { RelativeTime } from "@/components/relative-time";
import { StatusBadge } from "@/components/status";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { DeploymentSummary } from "@/contract/types";
import { triggerLabel } from "@/lib/labels-core";
import { activityHref, deploymentHref } from "@/lib/nav-core";
import { deploymentStatus } from "@/lib/status-core";

/** The latest deployments of the project on this server, newest first; the whole history, with everything else that happened, is in Activity. */
export function ActivityTab({ project, deployments }: { project: string; deployments: DeploymentSummary[] }) {
  if (deployments.length === 0) {
    return <p className="text-sm text-muted-foreground">Nothing deployed yet. Deployments of this project appear here as they start.</p>;
  }
  return (
    <div className="space-y-4">
      <TableCard>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Service</TableHead>
              <TableHead>Version</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="hidden sm:table-cell">Started by</TableHead>
              <TableHead>When</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {deployments.map((d) => (
              <TableRow key={d.id}>
                <TableCell>
                  <Link href={deploymentHref(d.id)} className={INLINE_LINK}>
                    {d.service}
                    {d.env === "production" ? "" : ` (${d.env})`}
                  </Link>
                </TableCell>
                <TableCell className="font-mono text-xs">{d.version}</TableCell>
                <TableCell>
                  <StatusBadge view={deploymentStatus(d.status, { waitingFor: d.waiting_for, trigger: d.trigger, version: d.version })} />
                </TableCell>
                <TableCell className="hidden sm:table-cell">
                  {triggerLabel(d.trigger)}
                  {d.actor ? ` · ${d.actor}` : ""}
                </TableCell>
                <TableCell>
                  <RelativeTime at={d.finished_at ?? d.started_at ?? d.created_at} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableCard>
      <p className="text-sm text-muted-foreground">
        <Link href={activityHref({ project })} className={INLINE_LINK}>
          Everything that happened to {project}
        </Link>
      </p>
    </div>
  );
}
