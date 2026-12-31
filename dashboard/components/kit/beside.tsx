import { Suspense } from "react";
import { AlarmsPanel, ChangesPanel, Panel, SitesPanel } from "@/components/kit/panels";
import { LiveLogs } from "@/components/service/LiveLogs";
import { Skeleton } from "@/components/ui/feedback";
import { OnWide } from "@/components/ui/on-wide";
import type { Ref, ServiceView } from "@/contract/types";
import { refKey } from "@/lib/agent-core";
import { attention } from "@/lib/attention";
import { consoleData } from "@/lib/console";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { seenSites } from "@/lib/monitoring-core";
import { siteChecks } from "@/lib/site-watch";

// What a page puts at its side on a wide screen (`WithAside`): the answer to what one asks next of what it shows.

/** A list at the side: long enough to go back a few days, short enough for another one to fit under it. */
const LIST = "max-h-[min(34rem,60dvh)]";

interface ChangesProps {
  /** As the account may see them. */
  snapshots: readonly ServerSnapshot[];
  now: number;
  /** Keeps the deployments of some services. */
  about?: (ref: Ref) => boolean;
  title?: string;
}

/** What was deployed last, by the name of its commit: what changed before something went wrong. */
export function LastChanges(props: ChangesProps) {
  return (
    <Suspense fallback={<Skeleton className="h-80 w-full rounded-xl" />}>
      <Changes {...props} />
    </Suspense>
  );
}

async function Changes({ snapshots, now, about, title = "Latest deployments" }: ChangesProps) {
  const { operations } = await consoleData(snapshots, now, about);
  const changes = operations.filter((o) => o.kind === "deployment");
  return <ChangesPanel label={title} className={LIST} server={new Set(changes.map((o) => o.serverId)).size > 1} changes={changes} />;
}

/** The sites of these servers, or of one project, as their visitors get them; nothing when they have none. `limited` is an account held to some projects. */
export function SitesNow({ snapshots, limited, project }: { snapshots: readonly ServerSnapshot[]; limited: boolean; project?: string }) {
  const sites = seenSites(siteChecks(), snapshots, limited).filter((c) => project === undefined || c.service?.project === project);
  return sites.length > 0 && <SitesPanel label="Sites, seen from outside" className={LIST} sites={sites} />;
}

/** What needs a look on a server. */
export function AlarmsNow({ snapshot, now }: { snapshot: ServerSnapshot; now: number }) {
  return <AlarmsPanel label="Needs a look" className={LIST} items={attention([snapshot], now).items} />;
}

/** The log of the container that serves, as it is written. It is only followed where it shows. */
export function LogNow({ serverId, service }: { serverId: string; service: ServiceView }) {
  const name = refKey(service);
  return (
    <Panel label="Live log" bare className="h-[calc(100dvh-13rem)] min-h-96">
      <OnWide>
        <LiveLogs key={service.updated_at} compact url={`/api/servers/${encodeURIComponent(serverId)}/services/${encodeURIComponent(name)}/logs?tail=200`} name={name} visits={service.hosts.length > 0} />
      </OnWide>
    </Panel>
  );
}
