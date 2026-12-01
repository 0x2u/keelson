import Link from "next/link";
import { InlineLink } from "@/components/layout";
import { RelativeTime } from "@/components/relative-time";
import { ServerStatusBadge } from "@/components/status";
import { Button } from "@/components/ui/button";
import { serverHref } from "@/lib/nav-core";
import type { ServerRow } from "@/lib/servers-view-core";

/** Stands where a number would be when the server did not answer: unknown, never zero. */
const cantTell = <span className="text-muted-foreground">Can&apos;t tell</span>;

/** name | state | agent | services | last answer; below `md` the state goes under the name and the rest folds away. */
const COLUMNS = "md:grid-cols-[minmax(0,1.6fr)_minmax(0,1.2fr)_7rem_5rem_8rem]";

/** The state as a word; under it why the agent does not answer, or how many services are down. */
function State({ row }: { row: ServerRow }) {
  const down = row.servicesDown ?? 0;
  return (
    <div className="min-w-0 space-y-0.5">
      <ServerStatusBadge reach={row.reach} machine={row.machine} />
      {row.reach === "down" && (
        <p className="truncate text-xs text-muted-foreground" title={row.reason}>
          {row.relay ? "Its agent is not running or not connected" : (row.reason ?? "No answer")}
        </p>
      )}
      {row.reach === "up" && down > 0 && (
        <p className="truncate text-xs text-muted-foreground">
          {down} {down === 1 ? "service" : "services"} down
        </p>
      )}
    </div>
  );
}

/** When the agent last answered this dashboard: now for a server that answers, else when it last did. */
function LastAnswer({ row }: { row: ServerRow }) {
  if (row.reach === "up") return <span className="text-muted-foreground">Answering now</span>;
  if (row.lastSeen === null) return <span className="text-muted-foreground">{row.relay ? "Never connected" : "Never answered"}</span>;
  return (
    <span className="text-muted-foreground">
      {row.relay ? "Last seen" : "Last answered"} <RelativeTime at={row.lastSeen} />
    </span>
  );
}

/** Every server in one divided list, the ones that need a look first: its name, state, agent version, how many services it runs and when it last answered. */
export function ServersList({ rows }: { rows: ServerRow[] }) {
  if (rows.length === 0) {
    return (
      <div data-slot="empty-state" className="space-y-3 text-sm">
        <p className="max-w-prose text-muted-foreground">No servers yet. Run one command on a server: its Keelson agent installs itself and connects out to this dashboard.</p>
        <Button asChild size="sm">
          <Link href="/servers/new">Add server</Link>
        </Button>
      </div>
    );
  }
  return (
    <div data-testid="servers" className="overflow-hidden rounded-lg border bg-card text-sm">
      <div aria-hidden className={`hidden gap-x-4 border-b px-4 py-2 text-xs text-muted-foreground md:grid ${COLUMNS}`}>
        <span>Server</span>
        <span>State</span>
        <span>Agent</span>
        <span className="pr-3 text-right">Services</span>
        <span>Last answer</span>
      </div>
      <ul className="divide-y">
        {rows.map((row) => (
          <li key={row.id} data-server={row.id} className={`grid min-h-12 items-center gap-x-4 gap-y-1.5 px-4 py-2.5 ${COLUMNS}`}>
            <div className="min-w-0">
              <InlineLink href={serverHref(row.id)} className="block truncate" aria-label={`Open ${row.name}`}>
                {row.name}
              </InlineLink>
              {row.relay ? (
                <p className="truncate text-xs text-muted-foreground">{row.machine ? "Connects to Keelson · builds images" : "Connects to Keelson"}</p>
              ) : (
                <p className="truncate font-mono text-xs text-muted-foreground" title={row.url}>
                  {row.url}
                </p>
              )}
            </div>
            <State row={row} />
            <div className="hidden min-w-0 md:block">
              {row.version !== undefined ? (
                <>
                  <span className="font-mono text-xs tabular">{row.version}</span>
                  {row.readOnly && <span className="text-xs text-muted-foreground"> · Read-only</span>}
                  {row.newerThanDashboard && <p className="text-xs text-muted-foreground">Newer than this dashboard</p>}
                  {row.updateAvailable && (
                    <p>
                      <InlineLink href={`/servers/${row.id}/update`} className="text-xs">
                        Update available
                      </InlineLink>
                    </p>
                  )}
                </>
              ) : (
                cantTell
              )}
            </div>
            <div className="hidden pr-3 text-right tabular md:block">{row.machine ? <span className="text-muted-foreground">–</span> : row.services === undefined ? cantTell : row.services}</div>
            <div className="hidden md:block">
              <LastAnswer row={row} />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
