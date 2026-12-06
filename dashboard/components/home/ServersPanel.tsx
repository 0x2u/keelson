import Link from "next/link";
import { Suspense } from "react";
import { TrendLine } from "@/components/home/charts";
import { StatusDot } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { ICONS } from "@/components/ui/icons";
import type { HostHistory } from "@/contract/types";
import type { Loaded } from "@/lib/data";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { securityLines } from "@/lib/host-health-core";
import { canRunServices } from "@/lib/machine-core";
import { serverHref, serverTabHref } from "@/lib/nav-core";
import { serverHostHistory } from "@/lib/server-data";
import { gauges, uptimeText } from "@/lib/server-pulse-core";
import type { Tone } from "@/lib/status-core";
import { cn } from "@/lib/utils";

const TEXT: Record<Tone, string> = { success: "text-muted", warning: "text-warning-text", danger: "text-danger-text", info: "text-muted", muted: "text-faint" };

/**
 * Each server that runs services, as an instrument panel: load, memory and disk over the day with their level now, then its
 * security in two lines (what the internet can reach, the system). A server that does not answer says so in its card.
 */
export function ServersPanel({ snapshots }: { snapshots: ServerSnapshot[] }) {
  const servers = snapshots.filter((s) => canRunServices(s.server) && s.reach !== "loading");
  return (
    <div className="space-y-3">
      {servers.map((s) => (
        <ServerCard key={s.server.id} snapshot={s} />
      ))}
    </div>
  );
}

function ServerCard({ snapshot }: { snapshot: ServerSnapshot }) {
  const id = snapshot.server.id;
  const up = snapshot.reach === "up";
  const uptime = uptimeText(snapshot.system);
  return (
    <Card className="overflow-hidden">
      <div className="flex items-center justify-between gap-3 px-4 pt-3.5 pb-1">
        <Link href={serverHref(id)} className="flex min-w-0 items-center gap-2 text-sm font-medium text-fg hover:text-accent-text">
          <StatusDot tone={up ? "success" : "danger"} label={up ? "Answering" : "Not answering"} />
          <span className="truncate">{snapshot.server.name}</span>
        </Link>
        <span className="shrink-0 text-xs text-faint tabular">{up ? uptime : "Not answering"}</span>
      </div>
      {up ? (
        <Suspense fallback={<Gauges snapshot={snapshot} />}>
          <GaugesWithHistory snapshot={snapshot} history={serverHostHistory(id, "24h")} />
        </Suspense>
      ) : (
        <p className="px-4 pt-1 pb-3.5 text-xs text-muted [overflow-wrap:anywhere]">{snapshot.error ?? "The agent does not answer."}</p>
      )}
      {up && snapshot.health && (
        <div className="space-y-1.5 border-t px-4 py-3">
          {securityLines(snapshot.health).map((l) => (
            <Link key={l.key} href={serverTabHref(id, "system")} className="group grid grid-cols-[1rem_4.25rem_minmax(0,1fr)_auto] items-center gap-2 text-xs">
              {l.key === "exposure" ? <ICONS.security className="size-3.5 text-faint" aria-hidden /> : <ICONS.server className="size-3.5 text-faint" aria-hidden />}
              <span className="text-faint">{l.label}</span>
              <span className={cn("flex min-w-0 items-center gap-1.5 group-hover:text-fg", TEXT[l.tone])}>
                <StatusDot tone={l.tone} className="size-1.5" />
                <span className="truncate">{l.text}</span>
              </span>
              {l.count > 1 ? <span className="tabular text-faint">+{l.count - 1}</span> : <span />}
            </Link>
          ))}
        </div>
      )}
    </Card>
  );
}

async function GaugesWithHistory({ snapshot, history }: { snapshot: ServerSnapshot; history: Promise<Loaded<HostHistory>> }) {
  return <Gauges snapshot={snapshot} history={(await history).data} />;
}

function Gauges({ snapshot, history }: { snapshot: ServerSnapshot; history?: HostHistory }) {
  const g = gauges(snapshot.system, history);
  if (g.length === 0) return <p className="px-4 pt-1 pb-3.5 text-xs text-faint">No figures from this machine yet.</p>;
  return (
    <div className="space-y-2 px-4 pt-2 pb-3.5">
      {g.map((x) => (
        <div key={x.key} className="grid grid-cols-[4.25rem_minmax(0,1fr)_2.75rem] items-center gap-3" title={x.text}>
          <span className="text-xs text-muted">{x.label}</span>
          <TrendLine values={x.series && x.series.length > 1 ? x.series : [x.percent, x.percent]} max={100} tone={x.tone === "success" ? "accent" : x.tone} height={18} label={`${x.label}: ${x.text}, last 24 hours`} />
          <span className={cn("text-right text-xs font-medium tabular", x.tone === "success" ? "text-fg" : TEXT[x.tone])}>{x.percent}%</span>
        </div>
      ))}
    </div>
  );
}
