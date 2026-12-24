import Link from "next/link";
import type { ReactNode } from "react";
import { HourBars, TrendLine } from "@/components/home/charts";
import type { OverviewStats } from "@/components/home/overview-core";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/feedback";
import { fleetTraffic, type FleetTraffic, type ServerTraffic } from "@/lib/home-overview-core";
import { serverTabHref } from "@/lib/nav-core";
import type { Tone } from "@/lib/status-core";
import { compactCount, formatMs, formatPercent } from "@/lib/traffic-core";
import { cn } from "@/lib/utils";

const TEXT: Record<Tone, string> = { success: "text-fg", warning: "text-warning-text", danger: "text-danger-text", info: "text-fg", muted: "text-fg" };
const hourTitle = (from: number, what: string) => `${new Date(from).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}: ${what}`;

function Cell({ label, value, unit, hint, tone, chart }: { label: string; value: ReactNode; unit?: ReactNode; hint: ReactNode; tone?: Tone; chart: ReactNode }) {
  return (
    <Card className="flex min-w-0 flex-col justify-between gap-4 px-5 pt-4 pb-5">
      <div className="min-w-0">
        <div className="text-xs text-muted">{label}</div>
        <div className="mt-1 flex items-baseline gap-1.5">
          <span className={cn("tabular text-[30px] leading-9 font-bold tracking-tight", TEXT[tone ?? "muted"])}>{value}</span>
          {unit && <span className="text-[13px] text-muted">{unit}</span>}
        </div>
        <div className="mt-0.5 truncate text-xs text-faint">{hint}</div>
      </div>
      <div className="h-8">{chart}</div>
    </Card>
  );
}

/** The fleet over the last day in five figures: what visitors asked, what failed them, how fast, what was deployed, what serves. */
export async function FleetPulse({ stats, traffic, now }: { stats: OverviewStats; traffic: Promise<ServerTraffic[]>; now: number }) {
  return <FleetPulseView stats={stats} fleet={fleetTraffic(await traffic, now)} />;
}

/** The same day in one line: what visitors asked, what failed them, what was deployed. */
export async function FleetPulseLine({ stats, traffic, now }: { stats: OverviewStats; traffic: Promise<ServerTraffic[]>; now: number }) {
  const fleet = fleetTraffic(await traffic, now);
  const { total } = stats.deployments;
  const failures = stats.failures.total;
  const parts = [
    ...(fleet && fleet.reading > 0 ? [`${compactCount(fleet.requests)} requests`, `${formatPercent(fleet.errorPercent)} server errors`] : []),
    total === 0 ? "nothing deployed" : `${total} deployment${total === 1 ? "" : "s"}`,
    ...(failures > 0 ? [`${failures} failure${failures === 1 ? "" : "s"}`] : []),
  ];
  return <>{parts.join(" · ")}</>;
}

/** `fleet` undefined: the traffic is still on its way; null: no server could be asked. */
export function FleetPulseView({ stats, fleet }: { stats: OverviewStats; fleet: FleetTraffic | null | undefined }) {
  const loading = <Skeleton className="h-8 w-full" />;
  const noLog = fleet !== undefined && (fleet === null || fleet.reading === 0);
  const silentHint =
    fleet && fleet.silent.length > 0 ? (
      <Link href={serverTabHref(fleet.silent[0].id, "traffic")} className="hover:text-fg hover:underline">
        {fleet.reading === 0 ? "No proxy keeps an access log" : `${fleet.silent.length} server${fleet.silent.length === 1 ? "" : "s"} not counted`}
      </Link>
    ) : (
      "No traffic to count yet"
    );
  const services = stats.services;
  const servicesTone: Tone = services.down > 0 ? "danger" : services.trouble > 0 ? "warning" : "success";

  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5 [&>*:last-child]:max-md:col-span-2" data-testid="stats">
      <Cell
        label="Requests, 24 h"
        value={fleet && !noLog ? compactCount(fleet.requests) : "–"}
        hint={fleet && !noLog ? (fleet.silent.length > 0 ? silentHint : `${compactCount(fleet.requests / (24 * 60))} a minute on average`) : fleet === undefined ? " " : silentHint}
        chart={fleet === undefined ? loading : fleet && !noLog && <HourBars values={fleet.hours.map((h) => h.requests)} titles={fleet.hours.map((h) => hourTitle(h.from, `${h.requests} requests`))} label="Requests per hour, last 24 hours" />}
      />
      <Cell
        label="Server errors"
        value={fleet && !noLog ? formatPercent(fleet.errorPercent) : "–"}
        tone={fleet && !noLog ? fleet.tone : undefined}
        hint={fleet && !noLog ? (fleet.errors === 0 ? "No 5xx answer" : `${compactCount(fleet.errors)} answers with a 5xx`) : " "}
        chart={
          fleet === undefined
            ? loading
            : fleet && !noLog && <HourBars values={fleet.hours.map((h) => h.errors)} tone="danger" titles={fleet.hours.map((h) => hourTitle(h.from, `${h.errors} server errors`))} label="Server errors per hour, last 24 hours" />
        }
      />
      <Cell
        label="Response time, p95"
        value={fleet && !noLog && fleet.p95 !== null ? formatMs(fleet.p95) : "–"}
        hint={fleet && !noLog && fleet.p50 !== null ? `p50 ${formatMs(fleet.p50)}${fleet.reading > 1 ? ", slowest proxy" : ""}` : " "}
        chart={fleet === undefined ? loading : fleet && !noLog && <TrendLine values={fleet.hours.map((h) => h.p95)} height={32} label="p95 response time per hour, last 24 hours" />}
      />
      <Cell
        label="Deployments, 24 h"
        value={stats.deployments.total}
        tone={stats.deployments.failed > 0 ? "danger" : undefined}
        hint={stats.deployments.failed > 0 ? `${stats.deployments.failed} did not go out` : stats.deployments.total === 0 ? "Nothing shipped today" : "All went out"}
        chart={
          <HourBars
            values={stats.deployments.hours.map((h) => h.count)}
            tones={stats.deployments.hours.map((h) => (h.failed > 0 ? "danger" : undefined))}
            titles={stats.deployments.hours.map((h) => hourTitle(h.from, `${h.count} deployments${h.failed > 0 ? `, ${h.failed} failed` : ""}`))}
            label="Deployments per hour, last 24 hours"
          />
        }
      />
      <Cell
        label="Services live"
        value={services.live}
        unit={`of ${services.total}`}
        tone={servicesTone === "success" ? undefined : servicesTone}
        hint={services.down + services.trouble === 0 ? "All healthy" : [services.down > 0 && `${services.down} down`, services.trouble > 0 && `${services.trouble} need a look`].filter(Boolean).join(", ")}
        chart={
          <div className="flex h-full items-end">
            <div className="flex h-1.5 w-full gap-[2px] overflow-hidden rounded-full">
              {services.total === 0 ? (
                <div className="flex-1 bg-line" />
              ) : (
                <>
                  {services.live > 0 && <div className="bg-success" style={{ flex: services.live }} />}
                  {services.trouble > 0 && <div className="bg-warning" style={{ flex: services.trouble }} />}
                  {services.down > 0 && <div className="bg-danger" style={{ flex: services.down }} />}
                  {services.total - services.live - services.trouble - services.down > 0 && <div className="bg-line-strong" style={{ flex: services.total - services.live - services.trouble - services.down }} />}
                </>
              )}
            </div>
          </div>
        }
      />
    </div>
  );
}
