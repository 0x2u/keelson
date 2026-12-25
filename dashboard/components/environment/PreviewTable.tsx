import Link from "next/link";
import { VersionChip } from "@/components/kit/version";
import { DeletePreviewButton } from "@/components/projects/PreviewControls";
import { StatusBadge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { ICONS } from "@/components/ui/icons";
import { TBody, TD, TH, THead, TR, Table } from "@/components/ui/table";
import { RelativeTime } from "@/components/ui/time";
import type { PreviewRow } from "@/lib/environment-matrix-core";
import { shortRef } from "@/lib/format";
import { projectTabHref } from "@/lib/nav-core";
import { environmentState, servingVersion } from "@/lib/projects-core";
import { cn } from "@/lib/utils";

/** The previews of every project, those that expire first on top: when each goes, and the way to take it down now. */
export function PreviewTable({ rows, now, canDeploy }: { rows: PreviewRow[]; now: number; canDeploy: Record<string, boolean> }) {
  return (
    <Card>
      <Table className="min-w-[40rem]">
        <THead>
          <TR>
            <TH>Preview</TH>
            <TH>State</TH>
            <TH>Version</TH>
            <TH>Expires</TH>
            <TH>
              <span className="sr-only">Actions</span>
            </TH>
          </TR>
        </THead>
        <TBody>
          {rows.map((r) => {
            const version = servingVersion(r.env);
            return (
              <TR key={`${r.env.server.id}-${r.project}-${r.env.env.name}`}>
                <TD>
                  <div className="flex items-start gap-2.5">
                    <ICONS.preview className="mt-0.5 size-4 shrink-0 text-faint" aria-hidden />
                    <div className="min-w-0">
                      <p>
                        <Link href={projectTabHref(r.project, "environments")} className="font-medium text-fg hover:underline hover:underline-offset-4">
                          {r.project}
                        </Link>
                        <span className="text-muted"> · {r.env.env.name}</span>
                      </p>
                      {r.env.env.domain && (
                        <a href={`https://${r.env.env.domain}`} target="_blank" rel="noreferrer" className="font-mono text-xs text-muted hover:underline hover:underline-offset-4">
                          {r.env.env.domain}
                        </a>
                      )}
                    </div>
                  </div>
                </TD>
                <TD>
                  <StatusBadge view={environmentState(r.env, now)} />
                </TD>
                <TD>{version ? <VersionChip tag={shortRef(version)} /> : <span className="text-faint">—</span>}</TD>
                <TD className={cn("text-[13px]", r.expiry.tone === "soon" || r.expiry.tone === "expired" ? "text-warning-text" : "text-muted")}>
                  {r.expiry.at ? (
                    <>
                      <RelativeTime at={r.expiry.at} future />
                      {r.expiry.tone === "expired" && " (to be removed)"}
                      {r.expiry.tone === "soon" && " (soon)"}
                    </>
                  ) : (
                    "Does not expire"
                  )}
                </TD>
                <TD className="text-right">
                  <DeletePreviewButton serverId={r.env.server.id} project={r.project} name={r.env.env.name} canDeploy={canDeploy[r.env.server.id] ?? false} />
                </TD>
              </TR>
            );
          })}
        </TBody>
      </Table>
    </Card>
  );
}
