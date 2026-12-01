import Link from "next/link";
import { PromoteButton } from "@/components/environment/PromoteDialog";
import { INLINE_LINK, TableCard } from "@/components/layout";
import { StatusDot } from "@/components/status";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { DRIFT_TEXT, type EnvironmentMatrix as Matrix } from "@/lib/environment-matrix-core";
import { shortRef } from "@/lib/format";
import { deploymentHref, projectHref } from "@/lib/nav-core";
import { serviceStatus } from "@/lib/status-core";

/**
 * Project × service in rows, environments in columns: which version runs where. A cell that is not what production runs
 * says so in a plain line ("differs from production"), and its row offers the promotion that would align it as a text button.
 */
export function EnvironmentMatrix({ matrix, canDeploy }: { matrix: Matrix; canDeploy: Record<string, boolean> }) {
  // A server's name says nothing in every cell when one server holds everything.
  const servers = new Set(matrix.rows.flatMap((r) => r.cells.flatMap((c) => (c.server ? [c.server.id] : []))));
  return (
    <TableCard>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Service</TableHead>
            {matrix.envs.map((e) => (
              <TableHead key={e}>{e}</TableHead>
            ))}
            <TableHead>
              <span className="sr-only">Promote</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {matrix.rows.map((row) => (
            <TableRow key={`${row.project}/${row.service}`} data-drift={row.differs || undefined}>
              <TableCell>
                <Link href={row.href} className={INLINE_LINK}>
                  {row.service}
                </Link>
                <Link href={projectHref(row.project)} className="ml-2 rounded-sm text-xs text-muted-foreground hover:text-foreground hover:underline">
                  {row.project}
                </Link>
              </TableCell>
              {row.cells.map((c) => {
                const view = c.state ? serviceStatus(c.state) : undefined;
                return (
                  <TableCell key={c.env}>
                    {c.drift === "missing" ? (
                      <span className="text-muted-foreground">
                        —<span className="sr-only"> {DRIFT_TEXT.missing}</span>
                      </span>
                    ) : (
                      <>
                        <div className="flex flex-wrap items-center gap-x-2">
                          {view && (
                            <>
                              <StatusDot tone={view.tone} live={view.live} />
                              <span className="sr-only">{view.label}</span>
                            </>
                          )}
                          {c.deploymentId ? (
                            <Link href={deploymentHref(c.deploymentId)} className={`${INLINE_LINK} font-mono text-xs`}>
                              {c.version ? shortRef(c.version) : "not deployed"}
                            </Link>
                          ) : (
                            <span className="font-mono text-xs">{c.version ? shortRef(c.version) : "not deployed"}</span>
                          )}
                          {c.server && servers.size > 1 && <span className="text-xs text-muted-foreground">{c.server.name}</span>}
                        </div>
                        {c.drift === "differs" && <p className="mt-0.5 text-xs text-warning-text">{DRIFT_TEXT.differs}</p>}
                      </>
                    )}
                  </TableCell>
                );
              })}
              <TableCell className="text-right">
                {row.promotions.slice(0, 3).map((p) => (
                  <div key={`${p.from}-${p.to}`}>
                    <PromoteButton serverId={p.server.id} source={{ project: row.project, service: row.service, env: p.from }} version={p.fromVersion} target={{ env: p.to, version: p.toVersion }} canDeploy={canDeploy[p.server.id] ?? false} />
                  </div>
                ))}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableCard>
  );
}
