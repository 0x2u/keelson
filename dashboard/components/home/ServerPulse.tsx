import Link from "next/link";
import { Suspense } from "react";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Meter, Sparkline } from "@/components/ui/data";
import { Skeleton } from "@/components/ui/feedback";
import { Section } from "@/components/ui/page";
import type { Loaded } from "@/lib/data";
import type { HostHistory, Traffic } from "@/contract/types";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { canRunServices } from "@/lib/machine-core";
import { serverTabHref } from "@/lib/nav-core";
import { serverHostHistory, serverTraffic } from "@/lib/server-data";
import { gauges, healthBadge, trafficLine, uptimeText } from "@/lib/server-pulse-core";

const TONE_TEXT = { success: "text-success", warning: "text-warning", danger: "text-danger", muted: "text-muted", info: "text-info" } as const;

/**
 * Each server that serves, at a glance: how loaded it is (load, memory, disk, with their last day), whether the machine's own
 * checks are fine, and what its proxy served in the last hour. The gauges come from what the fleet cache already holds; the
 * lines and the traffic are read from the agent and stream in, so a slow server never holds the page.
 */
export function ServerPulse({ snapshots }: { snapshots: ServerSnapshot[] }) {
  const servers = snapshots.filter((s) => s.reach === "up" && canRunServices(s.server));
  if (servers.length === 0) return null;
  return (
    <Section title="Servers" description="How each machine is doing, and what its proxy served in the last hour.">
      <div className="grid gap-4 lg:grid-cols-2">
        {servers.map((s) => (
          <PulseCard key={s.server.id} snapshot={s} />
        ))}
      </div>
    </Section>
  );
}

function PulseCard({ snapshot }: { snapshot: ServerSnapshot }) {
  const id = snapshot.server.id;
  const badge = healthBadge(snapshot.health);
  const uptime = uptimeText(snapshot.system);
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2 px-5 pt-4">
        <Link href={`/servers/${encodeURIComponent(id)}`} className="text-[14px] font-medium text-fg hover:underline">
          {snapshot.server.name}
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          {uptime && <span className="text-xs text-muted tabular">{uptime}</span>}
          {badge && (
            <Link href={serverTabHref(id, "system")}>
              <Badge tone={badge.tone}>{badge.text}</Badge>
            </Link>
          )}
        </div>
      </div>
      <Suspense fallback={<PulseBody snapshot={snapshot} />}>
        <PulseDetails snapshot={snapshot} history={serverHostHistory(id, "24h")} traffic={serverTraffic(id, "1h")} />
      </Suspense>
    </Card>
  );
}

async function PulseDetails({ snapshot, history, traffic }: { snapshot: ServerSnapshot; history: Promise<Loaded<HostHistory>>; traffic: Promise<Loaded<Traffic>> }) {
  const [h, t] = await Promise.all([history, traffic]);
  return <PulseBody snapshot={snapshot} history={h.data} traffic={t.data} />;
}

function PulseBody({ snapshot, history, traffic }: { snapshot: ServerSnapshot; history?: HostHistory; traffic?: Traffic }) {
  const g = gauges(snapshot.system, history);
  const line = traffic === undefined ? undefined : trafficLine(traffic);
  return (
    <div className="space-y-4 px-5 pb-4 pt-3">
      <div className="grid gap-4 sm:grid-cols-3">
        {g.map((x) => (
          <div key={x.key}>
            <div className="flex justify-between text-xs text-muted">
              <span>{x.label}</span>
              <span className={`font-medium tabular ${TONE_TEXT[x.tone]}`}>{x.percent}%</span>
            </div>
            <Meter value={x.percent} max={100} tone={x.tone} size="sm" label={`${x.label}: ${x.text}`} className="mt-1.5" />
            <div className="mt-1 truncate text-[11px] text-faint" title={x.text}>
              {x.text}
            </div>
            {x.series && x.series.length > 1 && <Sparkline values={x.series} max={100} tone={x.tone === "success" ? "accent" : x.tone} height={22} label={`${x.label}, last 24 hours`} className="mt-1" />}
          </div>
        ))}
      </div>
      {traffic === undefined ? (
        <Skeleton aria-hidden className="h-9 w-full rounded-lg" />
      ) : line?.kind === "traffic" ? (
        <div className="flex items-end justify-between gap-4 border-t border-border pt-3">
          <div className="min-w-0 text-[13px]">
            <span className="font-medium text-fg tabular">{line.requests}</span>
            <span className="text-muted"> · {line.rate} · </span>
            <span className={`tabular ${TONE_TEXT[line.tone]}`}>{line.errors}</span>
            <span className="text-muted"> · {line.latency}</span>
          </div>
          {line.series.length > 1 && (
            <div className="w-28 shrink-0">
              <Sparkline values={line.series} tone={line.tone === "success" || line.tone === "muted" ? "accent" : line.tone} height={24} label="Requests per minute, last hour" />
            </div>
          )}
        </div>
      ) : line?.kind === "gap" ? (
        <div className="border-t border-border pt-3 text-[13px] text-muted">
          <Link href={serverTabHref(snapshot.server.id, "traffic")} className="font-medium text-fg hover:underline">
            {line.title}
          </Link>
          <span>: {line.text}</span>
        </div>
      ) : null}
    </div>
  );
}
