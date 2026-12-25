import { PlusIcon } from "lucide-react";
import Link from "next/link";
import { Allowed } from "@/components/kit/access";
import { levelsOf } from "@/components/console/pane";
import { ServerStatusBadge } from "@/components/kit/status";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Meter } from "@/components/ui/data";
import { EmptyState } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { RowLink, Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { RelativeTime } from "@/components/ui/time";
import { serverHref } from "@/lib/nav-core";
import type { ServerRow } from "@/lib/servers-view-core";

/** Stands where a number would be when the server did not answer: unknown, never zero. */
function CantTell() {
  return <span className="text-faint">Can&apos;t tell</span>;
}

/** One level of the machine: a bar with a mark where normal ends, and the figure; the detail on hover. */
function Gauge({ row, id }: { row: ServerRow; id: "load" | "memory" | "disk" }) {
  const level = levelsOf(row).find((l) => l.id === id);
  if (!level) return <CantTell />;
  return (
    <div className="flex items-center gap-2.5" title={level.detail}>
      <Meter value={Math.round(level.percent)} tone={level.tone} limit={level.limit} size="sm" label={`${level.label}: ${level.detail}`} className="w-14 shrink-0" />
      <span className="text-muted tabular">{level.figure}</span>
    </div>
  );
}

/** Under the state: why the agent does not answer and since when, or how many services are down. */
function StateLine({ row }: { row: ServerRow }) {
  const down = row.servicesDown ?? 0;
  if (row.reach === "down") {
    return (
      <p className="mt-0.5 max-w-56 truncate text-xs text-muted" title={row.reason}>
        {row.lastSeen === null ? (row.relay ? "Never connected" : (row.reason ?? "Never answered")) : (
          <>
            {row.relay ? "Last seen" : "Last answered"} <RelativeTime at={row.lastSeen} />
          </>
        )}
      </p>
    );
  }
  if (row.reach !== "up" || down === 0) return null;
  return (
    <p className="mt-0.5 text-xs text-danger-text">
      {down} {down === 1 ? "service" : "services"} down
    </p>
  );
}

/** The agent's version, and what the dashboard can do about it. Links sit above the row's own link. */
function AgentVersion({ row }: { row: ServerRow }) {
  if (row.version === undefined) return <CantTell />;
  return (
    <span className="inline-flex items-center gap-2">
      <span className="font-mono text-xs text-muted">{row.version}</span>
      {row.readOnly && <Badge tone="outline">Read-only</Badge>}
      {row.newerThanDashboard && <Badge tone="warning">Newer than this dashboard</Badge>}
      {row.updateAvailable && (
        <Link href={`${serverHref(row.id)}/update`} className="relative z-10 rounded-sm text-xs font-medium text-accent-text outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent">
          Update available
        </Link>
      )}
    </span>
  );
}

function Row({ row }: { row: ServerRow }) {
  return (
    <TR data-server={row.id}>
      <TD className="max-w-64">
        <RowLink href={serverHref(row.id)} aria-label={`Open ${row.name}`} className="block truncate">
          {row.name}
        </RowLink>
        <p className="truncate text-xs text-faint" title={row.relay ? undefined : row.url}>
          {row.relay ? "Connects to Keelson" : <span className="font-mono text-[11.5px]">{row.url}</span>}
          {row.machine && ", builds images"}
        </p>
      </TD>
      <TD className="max-sm:text-right">
        <ServerStatusBadge reach={row.reach} machine={row.machine} attention={row.reach === "up" ? row.verdict : undefined} />
        <StateLine row={row} />
      </TD>
      <TD className="max-lg:hidden"><Gauge row={row} id="load" /></TD>
      <TD className="max-sm:hidden"><Gauge row={row} id="memory" /></TD>
      <TD className="max-sm:hidden"><Gauge row={row} id="disk" /></TD>
      <TD className="text-muted tabular max-md:hidden" data-services>
        {row.machine ? <span className="text-faint">–</span> : row.services === undefined ? <CantTell /> : row.services}
      </TD>
      <TD className="max-md:hidden">
        <AgentVersion row={row} />
      </TD>
    </TR>
  );
}

/** The servers, a line each: its state, the machine's load, memory and disk, how many services it runs and its agent. */
export function ServersTable({ rows }: { rows: readonly ServerRow[] }) {
  return (
    <Card className="overflow-hidden">
      <Table data-testid="servers" aria-label="Servers">
        <THead>
          <TR>
            <TH>Server</TH>
            <TH className="max-sm:text-right">Status</TH>
            <TH className="max-lg:hidden">Load</TH>
            <TH className="max-sm:hidden">Memory</TH>
            <TH className="max-sm:hidden">Disk</TH>
            <TH className="max-md:hidden">Services</TH>
            <TH className="max-md:hidden">Agent</TH>
          </TR>
        </THead>
        <TBody>
          {rows.map((row) => (
            <Row key={row.id} row={row} />
          ))}
        </TBody>
      </Table>
    </Card>
  );
}

/** Every server of the fleet, the ones that need a look first, or the way to the first one. */
export function ServersList({ rows }: { rows: ServerRow[] }) {
  if (rows.length === 0) {
    return (
      <EmptyState
        size="page"
        icon={<ICONS.server />}
        title="No servers yet"
        description="Run one command on a server: its Keelson agent installs itself and connects out to this dashboard."
        actions={
          <Allowed role="admin">
            <Button variant="primary" asChild>
              <Link href="/servers/new">
                <PlusIcon /> Add server
              </Link>
            </Button>
          </Allowed>
        }
      />
    );
  }
  return <ServersTable rows={rows} />;
}
