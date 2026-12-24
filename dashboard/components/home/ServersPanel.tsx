import Link from "next/link";
import { AppTile } from "@/components/ui/app-tile";
import { StatusDot } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Meter } from "@/components/ui/data";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { securityLines } from "@/lib/host-health-core";
import { canRunServices } from "@/lib/machine-core";
import { serverHref, serverTabHref } from "@/lib/nav-core";
import { ICONS } from "@/components/ui/icons";
import { gauges, uptimeText } from "@/lib/server-pulse-core";
import type { Tone } from "@/lib/status-core";
import { cn } from "@/lib/utils";

const TEXT: Record<Tone, string> = { success: "text-muted", warning: "text-warning-text", danger: "text-danger-text", info: "text-muted", muted: "text-faint" };

/**
 * Each server that runs services: how full it is now (the processors, the memory, the disk), then its security in two lines
 * (what the internet can reach, the system). A server that does not answer says so. The day's curves are on its System page.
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
  const levels = up ? gauges(snapshot.system) : [];
  return (
    <Card className="p-4">
      <div className="flex items-center gap-3">
        <AppTile name={snapshot.server.name} icon={<ICONS.server />} status={{ tone: up ? "success" : "danger", label: up ? "Answering" : "Not answering" }} />
        <div className="min-w-0">
          <Link href={serverHref(id)} className="block truncate text-sm font-semibold text-fg hover:text-accent-text">
            {snapshot.server.name}
          </Link>
          <p className={cn("text-xs", up ? "tabular text-muted" : "[overflow-wrap:anywhere] text-danger-text")}>{up ? (uptimeText(snapshot.system) ?? "Answering") : (snapshot.error ?? "The agent does not answer.")}</p>
        </div>
      </div>
      {levels.length > 0 && (
        <div className="mt-4 grid grid-cols-3 gap-4">
          {levels.map((g) => (
            <div key={g.key} title={g.text}>
              <div className="mb-1.5 flex items-baseline justify-between text-xs">
                <span className="text-muted">{g.label}</span>
                <span className={cn("tabular font-semibold", g.tone === "success" ? "text-fg" : TEXT[g.tone])}>{g.percent}%</span>
              </div>
              <Meter value={g.percent} tone={g.tone} size="sm" label={`${g.label}: ${g.text}`} />
            </div>
          ))}
        </div>
      )}
      {up && snapshot.health && (
        <div className="mt-4 space-y-px rounded-lg bg-raised p-1">
          {securityLines(snapshot.health).map((l) => (
            <Link key={l.key} href={serverTabHref(id, "system")} className="flex h-7 items-center gap-2 rounded-md px-2 text-xs outline-none hover:bg-raised focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset">
              <StatusDot tone={l.tone} className="size-1.5" />
              <span className="shrink-0 text-faint">{l.label}</span>
              <span className={cn("ml-auto min-w-0 truncate", TEXT[l.tone])}>{l.text}</span>
              {l.count > 1 && <span className="tabular shrink-0 text-faint">+{l.count - 1}</span>}
            </Link>
          ))}
        </div>
      )}
    </Card>
  );
}
