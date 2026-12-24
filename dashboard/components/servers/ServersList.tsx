import { ArrowUpCircleIcon, CableIcon, PlusIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { ServerStatusBadge } from "@/components/kit/status";
import { AppTile } from "@/components/ui/app-tile";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Meter } from "@/components/ui/data";
import { EmptyState } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { RowLink } from "@/components/ui/table";
import { RelativeTime } from "@/components/ui/time";
import { formatBytes } from "@/lib/format";
import { serverHref } from "@/lib/nav-core";
import type { ServerRow } from "@/lib/servers-view-core";

/** Stands where a number would be when the server did not answer: unknown, never zero. */
function CantTell() {
  return <span className="text-faint">Can&apos;t tell</span>;
}

/** One measure of the machine: its label, the figure, and a bar in the tone of the level. */
function Gauge({ label, icon, value, detail, ratio, tone }: { label: string; icon: ReactNode; value: ReactNode; detail?: string; ratio?: number; tone?: ServerRow["verdict"]["tone"] }) {
  return (
    <div className="min-w-0">
      <div className="flex items-center gap-1.5 text-xs text-muted [&_svg]:size-3.5 [&_svg]:text-faint">
        {icon}
        {label}
      </div>
      <div className="mt-1 truncate text-[13px] font-medium text-fg tabular" title={detail}>
        {value}
      </div>
      {ratio !== undefined ? <Meter value={Math.round(ratio * 100)} tone={tone} size="sm" label={`${label}: ${detail ?? ""}`} className="mt-2" /> : <div className="mt-2 h-1 rounded-full bg-raised" aria-hidden />}
    </div>
  );
}

/** The state as a word; under it why the agent does not answer, or how many services are down. */
function StateLine({ row }: { row: ServerRow }) {
  const down = row.servicesDown ?? 0;
  if (row.reach === "down") {
    return (
      <p className="truncate text-xs text-muted" title={row.reason}>
        {row.relay ? "Its agent is not running or not connected" : (row.reason ?? "No answer")}
      </p>
    );
  }
  if (row.reach === "up" && down > 0) {
    return (
      <p className="text-xs font-medium text-danger-text">
        {down} {down === 1 ? "service" : "services"} down
      </p>
    );
  }
  return null;
}

/** When the agent last answered this dashboard: now for a server that answers, else when it last did. */
function LastAnswer({ row }: { row: ServerRow }) {
  if (row.reach === "up") return <span>Answering now</span>;
  if (row.lastSeen === null) return <span>{row.relay ? "Never connected" : "Never answered"}</span>;
  return (
    <span>
      {row.relay ? "Last seen" : "Last answered"} <RelativeTime at={row.lastSeen} />
    </span>
  );
}

/** The agent's version, and what the dashboard can do about it. Links sit above the card's own link. */
function AgentVersion({ row }: { row: ServerRow }) {
  if (row.version === undefined) return <CantTell />;
  return (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      <span className="font-mono text-xs text-fg">{row.version}</span>
      {row.readOnly && <Badge tone="outline">Read-only</Badge>}
      {row.newerThanDashboard && <Badge tone="warning">Newer than this dashboard</Badge>}
      {row.updateAvailable && (
        <Link href={`${serverHref(row.id)}/update`} className="relative z-10 inline-flex items-center gap-1 rounded-sm text-xs font-medium text-accent-text outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent">
          <ArrowUpCircleIcon className="size-3.5" aria-hidden />
          Update available
        </Link>
      )}
    </span>
  );
}

function ServerCard({ row }: { row: ServerRow }) {
  const up = row.reach === "up";
  const disk = row.disk;
  const diskUsed = disk ? disk.total - disk.free : 0;
  return (
    <li data-server={row.id} className="min-w-0">
      <Card interactive className="flex h-full flex-col">
        <div className="flex items-start gap-3 px-5 pt-5">
          <AppTile name={row.name} icon={row.machine ? <ICONS.build /> : <ICONS.server />} />
          <div className="min-w-0 flex-1">
            <RowLink href={serverHref(row.id)} aria-label={`Open ${row.name}`} className="block truncate text-[15px] leading-6">
              {row.name}
            </RowLink>
            {row.relay ? (
              <p className="truncate text-xs text-muted">{row.machine ? "Connects to Keelson · builds images" : "Connects to Keelson"}</p>
            ) : (
              <p className="truncate font-mono text-xs text-muted" title={row.url}>
                {row.url}
              </p>
            )}
          </div>
          <ServerStatusBadge reach={row.reach} machine={row.machine} attention={up ? row.verdict : undefined} />
        </div>

        <div className="flex min-h-5 flex-wrap items-center gap-1.5 px-5 pt-2">
          {row.relay && (
            <Badge tone="outline">
              <CableIcon aria-hidden />
              Connects out
            </Badge>
          )}
          {row.machine && (
            <Badge tone="accent">
              <ICONS.build aria-hidden />
              Build machine
            </Badge>
          )}
          <StateLine row={row} />
        </div>

        <div className="grid grid-cols-3 gap-4 px-5 pt-4 pb-5">
          <Gauge
            label="Load"
            icon={<ICONS.cpu />}
            value={row.load ? `${row.load.perCpu.toFixed(2)} / CPU` : <CantTell />}
            detail={row.load ? `${row.load.one.toFixed(2)} on ${row.load.cpus} CPU${row.load.cpus === 1 ? "" : "s"}` : undefined}
            ratio={row.load ? Math.min(1, row.load.perCpu / 2) : undefined}
            tone={row.load?.tone}
          />
          <Gauge
            label="Memory"
            icon={<ICONS.activity />}
            value={row.memory ? `${row.memory.percent}%` : <CantTell />}
            detail={row.memory ? `${formatBytes(row.memory.used)} of ${formatBytes(row.memory.total)}` : undefined}
            ratio={row.memory ? row.memory.percent / 100 : undefined}
            tone={row.memory?.tone}
          />
          <Gauge
            label="Disk"
            icon={<ICONS.disk />}
            value={disk ? `${Math.round((diskUsed / Math.max(1, disk.total)) * 100)}%` : <CantTell />}
            detail={disk ? `${formatBytes(disk.free)} free of ${formatBytes(disk.total)}` : undefined}
            ratio={disk ? diskUsed / Math.max(1, disk.total) : undefined}
            tone={disk?.tone}
          />
        </div>

        <dl className="mt-auto grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1.5 rounded-b-xl border-t bg-raised/30 px-5 py-3 text-xs">
          <div className="flex min-w-0 items-center gap-2">
            <dt className="sr-only">Agent</dt>
            <dd className="min-w-0">
              <AgentVersion row={row} />
            </dd>
          </div>
          <div className="flex items-center justify-end gap-1.5 text-muted">
            <dt>Services</dt>
            <dd className="font-medium text-fg tabular" data-services>
              {row.machine ? <span className="text-faint">–</span> : row.services === undefined ? <CantTell /> : row.services}
            </dd>
          </div>
          <div className="col-span-2 text-muted">
            <dt className="sr-only">Last answer</dt>
            <dd>
              <LastAnswer row={row} />
            </dd>
          </div>
        </dl>
      </Card>
    </li>
  );
}

/** Every server as a card, the ones that need a look first: its state, the machine's load, memory and disk, its agent, how many services it runs and when it last answered. */
export function ServersList({ rows }: { rows: ServerRow[] }) {
  if (rows.length === 0) {
    return (
      <EmptyState
        size="page"
        icon={<ICONS.server />}
        title="No servers yet"
        description="Run one command on a server: its Keelson agent installs itself and connects out to this dashboard."
        actions={
          <Button variant="primary" asChild>
            <Link href="/servers/new">
              <PlusIcon /> Add server
            </Link>
          </Button>
        }
      />
    );
  }
  return (
    <ul data-testid="servers" aria-label="Servers" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
      {rows.map((row) => (
        <ServerCard key={row.id} row={row} />
      ))}
    </ul>
  );
}
