import Link from "next/link";
import { Fragment } from "react";
import { PromoteButton } from "@/components/environment/PromoteDialog";
import { VersionChip } from "@/components/kit/version";
import { StatusDot } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { ICONS } from "@/components/ui/icons";
import { TBody, TD, TH, THead, TR, Table } from "@/components/ui/table";
import { DRIFT_TEXT, type EnvironmentMatrix as Matrix, type MatrixCell } from "@/lib/environment-matrix-core";
import { shortRef } from "@/lib/format";
import { deploymentHref, projectHref } from "@/lib/nav-core";
import { serviceStatus } from "@/lib/status-core";
import { cn } from "@/lib/utils";

function Cell({ cell, showServer }: { cell: MatrixCell; showServer: boolean }) {
  if (cell.drift === "missing") {
    return (
      <span className="text-faint">
        —<span className="sr-only"> {DRIFT_TEXT.missing}</span>
      </span>
    );
  }
  const view = cell.state ? serviceStatus(cell.state) : undefined;
  const chip = <VersionChip tag={cell.version ? shortRef(cell.version) : "not deployed"} className={cn(cell.drift === "differs" && "shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--warning)_45%,transparent)]")} />;
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-2">
        {view && <StatusDot tone={view.tone} live={view.live} label={view.label} />}
        {cell.deploymentId ? (
          <Link href={deploymentHref(cell.deploymentId)} className="rounded-md outline-none hover:opacity-80 focus-visible:ring-2 focus-visible:ring-accent">
            {chip}
          </Link>
        ) : (
          chip
        )}
        {cell.server && showServer && <span className="text-xs text-faint">{cell.server.name}</span>}
      </div>
      {cell.drift === "differs" && <p className="mt-1 text-xs text-warning-text">{DRIFT_TEXT.differs}</p>}
    </div>
  );
}

/**
 * What runs where: each project's services in rows, environments in columns. A cell that is not what production runs says
 * so, and its row offers the promotion that would align it.
 */
export function EnvironmentMatrix({ matrix, canDeploy }: { matrix: Matrix; canDeploy: Record<string, boolean> }) {
  // A server's name says nothing in every cell when one server holds everything.
  const servers = new Set(matrix.rows.flatMap((r) => r.cells.flatMap((c) => (c.server ? [c.server.id] : []))));
  const projects = [...new Set(matrix.rows.map((r) => r.project))];
  return (
    <Card>
      <Table className="min-w-[40rem]">
        <THead>
          <TR>
            <TH>Service</TH>
            {matrix.envs.map((e) => (
              <TH key={e}>
                <span className="inline-flex items-center gap-1.5">
                  <ICONS.environment className="size-3.5" aria-hidden />
                  {e}
                </span>
              </TH>
            ))}
            <TH>
              <span className="sr-only">Promote</span>
            </TH>
          </TR>
        </THead>
        <TBody>
          {projects.map((project) => (
            <Fragment key={project}>
              <tr className="border-b bg-raised/40">
                <th scope="colgroup" colSpan={matrix.envs.length + 2} className="py-2 pr-5 pl-5 text-left">
                  <Link href={projectHref(project)} className="inline-flex items-center gap-2 text-xs font-semibold text-muted hover:text-fg">
                    <ICONS.project className="size-3.5" aria-hidden />
                    {project}
                  </Link>
                </th>
              </tr>
              {matrix.rows
                .filter((r) => r.project === project)
                .map((row) => (
                  <TR key={`${row.project}/${row.service}`} data-drift={row.differs || undefined}>
                    <TD>
                      <Link href={row.href} className="font-medium whitespace-nowrap text-fg hover:text-accent-text">
                        {row.service}
                      </Link>
                    </TD>
                    {row.cells.map((c) => (
                      <TD key={c.env}>
                        <Cell cell={c} showServer={servers.size > 1} />
                      </TD>
                    ))}
                    <TD className="text-right">
                      <div className="flex flex-col items-end gap-1">
                        {row.promotions.slice(0, 3).map((p) => (
                          <PromoteButton key={`${p.from}-${p.to}`} serverId={p.server.id} source={{ project: row.project, service: row.service, env: p.from }} version={p.fromVersion} target={{ env: p.to, version: p.toVersion }} canDeploy={canDeploy[p.server.id] ?? false} />
                        ))}
                      </div>
                    </TD>
                  </TR>
                ))}
            </Fragment>
          ))}
        </TBody>
      </Table>
    </Card>
  );
}
