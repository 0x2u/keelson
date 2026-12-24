import { HourBars } from "@/components/home/charts";
import { Version } from "@/components/deployments/Version";
import { AppTile } from "@/components/ui/app-tile";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { EmptyState, Skeleton } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { RowLink } from "@/components/ui/table";
import { RelativeTime } from "@/components/ui/time";
import { DEFAULT_ENVIRONMENT } from "@/lib/projects-core";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { serviceRows, type ServerTraffic, type ServiceRow } from "@/lib/home-overview-core";
import { compactCount, formatMs, formatPercent } from "@/lib/traffic-core";
import { cn } from "@/lib/utils";

const ERR_TEXT = { success: "text-fg", warning: "text-warning-text", danger: "text-danger-text", info: "text-fg", muted: "text-fg" } as const;

type Snapshots = Pick<ServerSnapshot, "server" | "reach" | "projects">[];

/** Every application of the fleet with what it serves and its day of traffic. */
export async function Applications({ snapshots, traffic, now }: { snapshots: Snapshots; traffic: Promise<ServerTraffic[]>; now: number }) {
  return <ApplicationsView rows={serviceRows(snapshots, await traffic, now)} loading={false} />;
}

/** The tiles before the traffic came: states and versions now, the traffic as a placeholder. */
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
    <ul className="grid gap-3 sm:grid-cols-2 2xl:grid-cols-3" aria-label="Applications">
      {rows.map((r) => (
        <li key={r.key} className="flex min-w-0">
          <Card interactive className="flex w-full min-w-0 flex-col gap-4 p-4">
            <div className="flex min-w-0 items-center gap-3">
              <AppTile name={r.ref.project} status={{ tone: r.view.tone, label: r.view.label, live: r.view.live }} />
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 items-center gap-2">
                  <RowLink href={r.href} className="truncate text-sm font-semibold">
                    {r.ref.project}
                    <span className="font-normal text-muted"> {r.ref.service}</span>
                  </RowLink>
                  {r.ref.env !== DEFAULT_ENVIRONMENT && <Badge className="h-5 px-2 text-[11px]">{r.ref.env}</Badge>}
                </div>
                <p className={cn("mt-0.5 truncate text-xs", r.cause ? "text-danger-text" : "text-muted")} title={r.cause ?? undefined}>
                  {r.cause
                    ? `${r.view.label}: ${r.cause}`
                    : r.problem || r.view.tone === "muted"
                      ? r.view.label
                      : [r.host ? `${r.host}${r.moreHosts > 0 ? ` +${r.moreHosts}` : ""}` : "No public name", servers > 1 ? r.server.name : null].filter(Boolean).join(" · ")}
                </p>
              </div>
            </div>
            <Traffic row={r} loading={loading} />
            <div className="mt-auto flex min-w-0 items-center justify-between gap-3 text-xs text-faint">
              <span className="min-w-0 truncate">{r.version ? <Version value={r.version} /> : "Not deployed"}</span>
              {r.at && <RelativeTime at={r.at} className="shrink-0 whitespace-nowrap" />}
            </div>
          </Card>
        </li>
      ))}
    </ul>
  );
}

/** What its visitors asked over the day: a bar per hour, then the requests, the errors and the slow end of the answers. */
function Traffic({ row: r, loading }: { row: ServiceRow; loading: boolean }) {
  if (loading) return <Skeleton className="h-12 w-full" />;
  if (!r.traffic) return null;
  return (
    <div>
      <HourBars values={r.traffic.hours.map((h) => h.requests)} tones={r.traffic.hours.map((h) => (h.tone === "success" || h.tone === "muted" ? undefined : h.tone))} height={28} label={`Requests per hour of ${r.ref.service}`} />
      <dl className="mt-2.5 flex gap-5 text-xs">
        <Figure label="requests" value={compactCount(r.traffic.requests)} />
        {r.traffic.requests > 0 && <Figure label="errors" value={formatPercent(r.traffic.errorPercent)} className={ERR_TEXT[r.traffic.tone]} />}
        {r.traffic.p95 !== null && <Figure label="p95" value={formatMs(r.traffic.p95)} />}
      </dl>
    </div>
  );
}

function Figure({ label, value, className }: { label: string; value: string; className?: string }) {
  return (
    <div className="flex items-baseline gap-1">
      <dd className={cn("tabular font-semibold text-fg", className)}>{value}</dd>
      <dt className="text-faint">{label}</dt>
    </div>
  );
}
