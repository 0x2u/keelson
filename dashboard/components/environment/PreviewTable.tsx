import Link from "next/link";
import { DeletePreviewButton } from "@/components/projects/PreviewControls";
import { INLINE_LINK, TableCard } from "@/components/layout";
import { RelativeTime } from "@/components/relative-time";
import { StatusBadge } from "@/components/status";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { shortRef } from "@/lib/format";
import type { PreviewRow } from "@/lib/environment-matrix-core";
import { projectTabHref } from "@/lib/nav-core";
import { environmentState, servingVersion } from "@/lib/projects-core";

/** The previews of every project, those that expire first on top: when each goes, and the way to take it down now. */
export function PreviewTable({ rows, now, canDeploy }: { rows: PreviewRow[]; now: number; canDeploy: Record<string, boolean> }) {
  return (
    <TableCard>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Preview</TableHead>
            <TableHead>State</TableHead>
            <TableHead>Version</TableHead>
            <TableHead>Expires</TableHead>
            <TableHead>
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => (
            <TableRow key={`${r.env.server.id}-${r.project}-${r.env.env.name}`}>
              <TableCell>
                <Link href={projectTabHref(r.project, "environments")} className={INLINE_LINK}>
                  {r.project}
                </Link>
                <span className="text-muted-foreground"> · {r.env.env.name}</span>
                {r.env.env.domain && <p className="font-mono text-xs text-muted-foreground">{r.env.env.domain}</p>}
              </TableCell>
              <TableCell>
                <StatusBadge view={environmentState(r.env, now)} />
              </TableCell>
              <TableCell className="font-mono text-xs">{servingVersion(r.env) ? shortRef(servingVersion(r.env) as string) : "—"}</TableCell>
              <TableCell className={r.expiry.tone === "soon" || r.expiry.tone === "expired" ? "text-warning-text" : undefined}>
                {r.expiry.at ? (
                  <>
                    <RelativeTime at={r.expiry.at} future />
                    {r.expiry.tone === "expired" && " (to be removed)"}
                    {r.expiry.tone === "soon" && " (soon)"}
                  </>
                ) : (
                  <span className="text-muted-foreground">Does not expire</span>
                )}
              </TableCell>
              <TableCell className="text-right">
                <DeletePreviewButton serverId={r.env.server.id} project={r.project} name={r.env.env.name} canDeploy={canDeploy[r.env.server.id] ?? false} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableCard>
  );
}
