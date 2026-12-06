import Link from "next/link";
import { HourBars } from "@/components/home/charts";
import { Version } from "@/components/deployments/Version";
import { StatusDot } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { EmptyState, Skeleton } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { TBody, TD, TH, THead, TR, Table } from "@/components/ui/table";
import { RelativeTime } from "@/components/ui/time";
import { DEFAULT_ENVIRONMENT } from "@/lib/projects-core";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { serviceRows, type ServerTraffic, type ServiceRow } from "@/lib/home-overview-core";
import { compactCount, formatMs, formatPercent } from "@/lib/traffic-core";
import { cn } from "@/lib/utils";

const ERR_TEXT = { success: "text-muted", warning: "text-warning-text", danger: "text-danger-text", info: "text-muted", muted: "text-faint" } as const;

type Snapshots = Pick<ServerSnapshot, "server" | "reach" | "projects">[];

/** Every application of the fleet with what it serves and its day of traffic. */
export async function Applications({ snapshots, traffic, now }: { snapshots: Snapshots; traffic: Promise<ServerTraffic[]>; now: number }) {
  return <ApplicationsView rows={serviceRows(snapshots, await traffic, now)} loading={false} />;
}

/** The table before the traffic came: states and versions now, the traffic columns as placeholders. */
export function ApplicationsLoading({ snapshots, now }: { snapshots: Snapshots; now: number }) {
  return <ApplicationsView rows={serviceRows(snapshots, undefined, now)} loading />;
}

function ApplicationsView({ rows, loading }: { rows: ServiceRow[]; loading: boolean }) {
  if (rows.length === 0) {
    return (
      <Card>
        <EmptyState icon={<ICONS.service />} title="No application yet" description="A container or a site you deploy shows here with its traffic." />
      </Card>
    );
  }
  const servers = new Set(rows.map((r) => r.server.id)).size;
  return (
    <Card className="overflow-hidden">
      <Table>
        <THead>
          <TR>
            <TH className="pl-5">Application</TH>
            <TH className="hidden md:table-cell">Version</TH>
            <TH className="hidden sm:table-cell">Requests, 24 h</TH>
            <TH className="hidden text-right lg:table-cell">Errors</TH>
            <TH className="hidden text-right lg:table-cell">p95</TH>
            <TH className="pr-5 text-right">Changed</TH>
          </TR>
        </THead>
        <TBody>
          {rows.map((r) => (
            <TR key={r.key} className="group relative">
              <TD className="py-3 pl-5">
                <div className="flex min-w-0 items-center gap-2.5">
                  <StatusDot tone={r.view.tone} label={r.view.label} />
                  <Link href={r.href} className="truncate text-[13px] font-medium text-fg outline-none after:absolute after:inset-0 group-hover:text-accent-text focus-visible:underline">
                    {r.ref.project}
                    <span className="text-faint">/</span>
                    {r.ref.service}
                  </Link>
                  {r.ref.env !== DEFAULT_ENVIRONMENT && <span className="shrink-0 rounded-sm bg-raised px-1.5 text-[11px] leading-5 text-muted">{r.ref.env}</span>}
                </div>
                <div className={cn("mt-0.5 truncate pl-[18px] text-xs", r.cause ? "text-danger-text" : "text-faint")} title={r.cause ?? undefined}>
                  {r.cause
                    ? `${r.view.label}: ${r.cause}`
                    : r.problem || r.view.tone === "muted"
                      ? r.view.label
                      : [r.host ? `${r.host}${r.moreHosts > 0 ? ` +${r.moreHosts}` : ""}` : "No public name", servers > 1 ? r.server.name : null].filter(Boolean).join(" · ")}
                </div>
              </TD>
              <TD className="hidden max-w-48 md:table-cell">{r.version ? <Version value={r.version} /> : <span className="text-xs text-faint">Not deployed</span>}</TD>
              <TD className="hidden w-52 sm:table-cell">
                {loading ? (
                  <Skeleton className="h-5 w-40" />
                ) : r.traffic ? (
                  <div className="flex items-center gap-3">
                    <HourBars values={r.traffic.hours.map((h) => h.requests)} tones={r.traffic.hours.map((h) => (h.errors > 0 ? "danger" : undefined))} height={20} className="w-28" label={`Requests per hour of ${r.ref.service}`} />
                    <span className="tabular w-12 text-right text-[13px] text-fg">{compactCount(r.traffic.requests)}</span>
                  </div>
                ) : (
                  <span className="text-xs text-faint" title="No route sends visitors to it, or its server's proxy keeps no access log">–</span>
                )}
              </TD>
              <TD className={cn("hidden text-right tabular text-[13px] lg:table-cell", r.traffic ? ERR_TEXT[r.traffic.tone] : "text-faint")}>{!loading && r.traffic && r.traffic.requests > 0 ? formatPercent(r.traffic.errorPercent) : "–"}</TD>
              <TD className="hidden text-right tabular text-[13px] text-muted lg:table-cell">{!loading && r.traffic && r.traffic.p95 !== null ? formatMs(r.traffic.p95) : "–"}</TD>
              <TD className="pr-5 text-right text-xs whitespace-nowrap text-faint">{r.at ? <RelativeTime at={r.at} /> : "–"}</TD>
            </TR>
          ))}
        </TBody>
      </Table>
    </Card>
  );
}
