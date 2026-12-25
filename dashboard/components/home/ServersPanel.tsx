import { Tile, TILE_GRID } from "@/components/home/Tile";
import { ICONS } from "@/components/ui/icons";
import { itemsOf, summarize, type AttentionItem } from "@/lib/attention-core";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { formatUptime } from "@/lib/health-core";
import { canRunServices } from "@/lib/machine-core";
import { serverHref } from "@/lib/nav-core";
import { serverStatus } from "@/lib/status-core";

/** Each server that runs services, in one line: the verdict its own page and the sidebar give, why it does not answer, or how long it has been up. */
export function ServersPanel({ snapshots, items }: { snapshots: ServerSnapshot[]; items: AttentionItem[] }) {
  return (
    <ul className={TILE_GRID} aria-label="Servers">
      {snapshots
        .filter((s) => canRunServices(s.server) && s.reach !== "loading")
        .map((s) => {
          const status = serverStatus({ reach: s.reach, attention: summarize(itemsOf(items, s.server.id)) });
          const uptime = s.system?.host.uptime_seconds;
          const more = s.reach !== "up" ? s.error : status.tone === "success" && uptime !== undefined ? `up ${formatUptime(uptime)}` : undefined;
          const line = [status.label, more].filter(Boolean).join(" · ");
          return (
            <li key={s.server.id} className="min-w-0">
              <Tile name={s.server.name} icon={<ICONS.server />} href={serverHref(s.server.id)} status={status} line={<span title={line}>{line}</span>} />
            </li>
          );
        })}
    </ul>
  );
}
