import Link from "next/link";
import { INLINE_LINK, TableCard } from "@/components/layout";
import { RelativeTime } from "@/components/relative-time";
import { StatusDot } from "@/components/status";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ServiceView } from "@/contract/types";
import { shortRef } from "@/lib/format";
import { serviceHref } from "@/lib/nav-core";
import { environmentColumns, serviceRows } from "@/lib/project-view-core";
import type { Placement } from "@/lib/projects-core";
import { serviceStatus } from "@/lib/status-core";

const changedAt = (s: ServiceView): string | undefined => s.updated_at ?? s.last_deployment?.finished_at ?? s.last_deployment?.started_at;

/** What runs where: a service per row, an environment per column, and in each cell the state (a dot, and a word when it is not healthy), the version and when it changed. */
export function ServicesTab({ placement }: { placement: Placement }) {
  const rows = serviceRows(placement);
  const envs = environmentColumns(placement);
  if (rows.length === 0) {
    return <p className="text-sm text-muted-foreground">No services yet. This project&apos;s file declares none: add one in the Configuration tab.</p>;
  }
  return (
    <TableCard>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Service</TableHead>
            {envs.map((e) => (
              <TableHead key={e}>{e}</TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.service}>
              <TableCell>
                <span className="font-medium">{row.service}</span>
                <span className="ml-2 text-xs text-muted-foreground">{row.kind}</span>
              </TableCell>
              {envs.map((env) => {
                const s = row.cells[env];
                if (!s) return <TableCell key={env} className="text-muted-foreground">Not in {env}</TableCell>;
                const view = serviceStatus(s.state);
                return (
                  <TableCell key={env}>
                    <div className="flex flex-wrap items-center gap-x-2">
                      <StatusDot tone={view.tone} live={view.live} />
                      <Link href={serviceHref(s)} className={`${INLINE_LINK} font-mono text-xs`}>
                        {s.version ? shortRef(s.version) : "Not deployed"}
                      </Link>
                      <span className="sr-only">{view.label}</span>
                      {view.tone !== "success" && (
                        <span aria-hidden className={view.tone === "danger" ? "text-destructive-text" : view.tone === "warning" ? "text-warning-text" : "text-muted-foreground"}>
                          {view.label}
                        </span>
                      )}
                      {changedAt(s) && <RelativeTime at={changedAt(s) as string} className="text-xs text-muted-foreground" />}
                    </div>
                    {s.stale.length > 0 && <p className="mt-0.5 text-xs text-warning-text">Redeploy needed</p>}
                    {s.state_reason && (
                      <p title={s.state_reason} className={`mt-0.5 max-w-80 truncate text-xs ${view.tone === "danger" ? "text-destructive-text" : view.tone === "warning" ? "text-warning-text" : "text-muted-foreground"}`}>
                        {s.state_reason}
                      </p>
                    )}
                  </TableCell>
                );
              })}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableCard>
  );
}
