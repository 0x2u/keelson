import Link from "next/link";
import { RelativeTime } from "@/components/relative-time";
import { StatusBadge, StatusDot } from "@/components/status";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TableCard, INLINE_LINK } from "@/components/layout";
import { deploymentHref, environmentsHref, projectHref } from "@/lib/nav-core";
import type { ProjectRow } from "@/lib/project-view-core";

/** One row per project: where it stands, its environments with their state, what was deployed last. A project with one service opens that service. */
export function ProjectList({ rows }: { rows: ProjectRow[] }) {
  return (
    <TableCard>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Project</TableHead>
            <TableHead>State</TableHead>
            <TableHead>Environments</TableHead>
            <TableHead className="hidden md:table-cell">Latest deployment</TableHead>
            <TableHead className="hidden lg:table-cell">Servers</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => (
            <TableRow key={r.name} data-project={r.name}>
              <TableCell>
                <Link href={r.href} className={INLINE_LINK}>
                  {r.name}
                </Link>
                <p className="text-xs text-muted-foreground">
                  {r.services} service{r.services === 1 ? "" : "s"}
                  {r.repo ? ` · ${r.repo}` : ""}
                  {r.href !== projectHref(r.name) && (
                    <>
                      {" · "}
                      <Link href={projectHref(r.name)} className={INLINE_LINK}>
                        project page
                      </Link>
                    </>
                  )}
                </p>
              </TableCell>
              <TableCell>
                <StatusBadge view={r.state} />
                {r.stale > 0 && <p className="text-xs text-warning-text">{r.stale} to redeploy</p>}
                {r.issues > 0 && <p className="text-xs text-warning-text">{r.issues} issue{r.issues === 1 ? "" : "s"} in its file</p>}
              </TableCell>
              <TableCell>
                <ul className="flex flex-wrap gap-x-3 gap-y-1 text-sm" aria-label={`Environments of ${r.name}`}>
                  {r.envs.map((e) => (
                    <li key={e.name} className="flex items-center gap-1.5" title={e.view.warning ?? e.view.label}>
                      <StatusDot tone={e.view.tone} live={e.view.live} />
                      <span>{e.name}</span>
                      <span className="sr-only">: {e.view.label}</span>
                      {e.view.warning && <span className="text-xs text-warning-text">{e.view.warning}</span>}
                    </li>
                  ))}
                  {r.previews > 0 && (
                    <li className="text-xs text-muted-foreground">
                      <Link href={environmentsHref(r.name)} className={INLINE_LINK}>
                        +{r.previews} preview{r.previews === 1 ? "" : "s"}
                      </Link>
                    </li>
                  )}
                </ul>
              </TableCell>
              <TableCell className="hidden md:table-cell">
                {r.latest ? (
                  <div className="flex flex-wrap items-center gap-x-2">
                    <Link href={deploymentHref(r.latest.id)} className={INLINE_LINK}>
                      {r.latest.service}
                      {r.latest.env === "production" ? "" : ` (${r.latest.env})`}
                    </Link>
                    <StatusBadge view={r.latest.view} />
                    <RelativeTime at={r.latest.at} className="text-xs text-muted-foreground" />
                  </div>
                ) : (
                  <span className="text-muted-foreground">Never deployed</span>
                )}
              </TableCell>
              <TableCell className="hidden text-muted-foreground lg:table-cell">{r.servers.join(", ")}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableCard>
  );
}
