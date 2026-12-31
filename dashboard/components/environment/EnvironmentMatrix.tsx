import Link from "next/link";
import { Fragment } from "react";
import { PromoteButton } from "@/components/environment/PromoteDialog";
import { VersionChip } from "@/components/kit/version";
import { StatusDot } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { ICONS } from "@/components/ui/icons";
import { TBody, TD, TH, THead, TR, Table } from "@/components/ui/table";
import { RelativeTime } from "@/components/ui/time";
import { unitKey, type Unit } from "@/lib/console-core";
import { DRIFT_TEXT, type EnvironmentMatrix as Matrix, type MatrixCell } from "@/lib/environment-matrix-core";
import { splitRef } from "@/lib/image-ref-core";
import { deploymentHref, projectHref } from "@/lib/nav-core";
import { serviceStatus } from "@/lib/status-core";
import { cn } from "@/lib/utils";

/** What the chip says of a version: the tag of an image, and a plain version ("16", "v1.4.2") as it is. */
function chipOf(version: string): { tag?: string; digest?: string } {
  const { repository, tag, digest } = splitRef(version);
  return repository === version && !version.includes("/") ? { tag: version } : { tag, digest };
}

function Cell({ cell, unit, showServer }: { cell: MatrixCell; unit?: Unit; showServer: boolean }) {
  if (cell.drift === "missing") {
    return (
      <span className="text-faint">
        —<span className="sr-only"> {DRIFT_TEXT.missing}</span>
      </span>
    );
  }
  const view = cell.state ? serviceStatus(cell.state) : undefined;
  const chip = <VersionChip {...(cell.version ? chipOf(cell.version) : { tag: "not deployed" })} className={cn(cell.drift === "differs" && "shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--warning)_45%,transparent)]")} />;
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-2">
        {view && <StatusDot tone={view.tone} live={view.live} label={view.label} />}
        {cell.deploymentId ? (
          <Link href={deploymentHref(cell.deploymentId)} title={cell.version} className="rounded-md outline-none hover:opacity-80 focus-visible:ring-2 focus-visible:ring-accent">
            {chip}
          </Link>
        ) : (
          chip
        )}
        {cell.server && showServer && <span className="text-xs text-faint">{cell.server.name}</span>}
      </div>
      {cell.drift === "differs" && <p className="mt-1 text-xs text-warning-text">{DRIFT_TEXT.differs}</p>}
      {/* Which change that version is, where there is room to say it. */}
      {cell.version && unit?.changedAt && (
        <p className="mt-1 line-clamp-2 text-xs text-muted [overflow-wrap:anywhere] max-wide:hidden">
          {unit.commit && <span className="text-fg">{unit.commit.title} · </span>}
          <RelativeTime at={unit.changedAt} />
          {unit.changedBy && ` by ${unit.changedBy}`}
        </p>
      )}
    </div>
  );
}

/**
 * What runs where: each project's services in rows, environments in columns. A cell that is not what production runs says
 * so, and its row offers the promotion that would align it. `units` are the services, by their key.
 */
export function EnvironmentMatrix({ matrix, units, canDeploy }: { matrix: Matrix; units: ReadonlyMap<string, Unit>; canDeploy: Record<string, boolean> }) {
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
              <tr className="bg-sunken">
                <th scope="colgroup" colSpan={matrix.envs.length + 2} className="py-2 pr-4 pl-4 text-left">
                  <Link href={projectHref(project)} className="text-xs font-medium text-muted hover:text-fg">
                    {project}
                  </Link>
                </th>
              </tr>
              {matrix.rows
                .filter((r) => r.project === project)
                .map((row) => (
                  <TR key={`${row.project}/${row.service}`} data-drift={row.differs || undefined}>
                    <TD>
                      <Link href={row.href} className="font-medium whitespace-nowrap text-fg hover:underline hover:underline-offset-4">
                        {row.service}
                      </Link>
                    </TD>
                    {row.cells.map((c) => (
                      <TD key={c.env}>
                        <Cell cell={c} unit={c.server && units.get(unitKey(c.server.id, { project: row.project, service: row.service, env: c.env }))} showServer={servers.size > 1} />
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
