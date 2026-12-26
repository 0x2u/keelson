import { DatabaseExplorer } from "@/components/databases/DatabaseExplorer";
import { Card } from "@/components/ui/card";
import { Stat, STAT_GROUP } from "@/components/ui/data";
import { Callout, EmptyState, Skeleton } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { RelativeTime } from "@/components/ui/time";
import type { DatabaseOverview, Ref } from "@/contract/types";
import type { Loaded } from "@/lib/data";
import { engineLabel, isFileEngine } from "@/lib/database-view-core";
import { formatBytes } from "@/lib/format";

/**
 * What the database server says of itself (version, size, connections) and its tables, then the explorer of their rows. The
 * overview is read with the server's read token; the rows need the deploy secret, which signs the request, and are shown
 * only when this dashboard has it.
 */
export async function DatabaseData({ serverId, dbRef, overview, canDeploy }: { serverId: string; dbRef: Ref; overview: Promise<Loaded<DatabaseOverview>>; canDeploy: boolean }) {
  const result = await overview;
  if (result.error !== undefined) {
    return (
      <Callout tone="warning" title="The database could not be read">
        {result.error}
      </Callout>
    );
  }
  const o = result.data;
  const server = !isFileEngine(o.engine);
  return (
    <div className="space-y-4">
      <div className={STAT_GROUP}>
        <Stat label={engineLabel({ engine: o.engine })} value={<span className="tabular">{o.server_version}</span>} hint={server && o.started_at ? <>up since <RelativeTime at={o.started_at} /></> : o.journal_mode ? `journal ${o.journal_mode}` : undefined} />
        <Stat label="Size" value={<span className="tabular">{formatBytes(o.size_bytes)}</span>} hint={o.database} />
        {server ? (
          <Stat
            label="Connections"
            tone={o.long_queries ? "warning" : undefined}
            value={<span className="tabular">{o.connections ?? "–"}</span>}
            hint={`of ${o.max_connections ?? "?"} · ${o.long_queries ? `${o.long_queries} running for over a minute` : "no long query"}`}
          />
        ) : (
          <Stat label="Pages" value={<span className="tabular">{(o.page_count ?? 0).toLocaleString("en-US")}</span>} hint={`${formatBytes(o.page_size ?? 0)} each`} />
        )}
        <Stat label="Tables" value={<span className="tabular">{o.tables.length}</span>} hint={`${o.tables.filter((t) => t.kind === "view").length} views`} />
      </div>
      {!canDeploy ? (
        <Callout tone="muted" title="Rows need the deploy secret">
          Reading the rows of a table is a signed request: add this server&apos;s deploy secret to the dashboard to browse them.
        </Callout>
      ) : o.tables.length === 0 ? (
        <Card>
          <EmptyState icon={<ICONS.database />} title="No table" description="The database has no table its role may read." />
        </Card>
      ) : (
        <DatabaseExplorer serverId={serverId} dbRef={dbRef} tables={o.tables} capped={o.tables_capped} />
      )}
    </div>
  );
}

/** Placeholder with the section's geometry. */
export function DatabaseDataSkeleton() {
  return <Skeleton className="h-[30rem] rounded-xl" />;
}
