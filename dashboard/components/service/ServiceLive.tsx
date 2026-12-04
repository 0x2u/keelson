"use client";

import { LiveLogs } from "@/components/service/LiveLogs";
import { LiveStats } from "@/components/service/LiveStats";

/**
 * The live readings and the log of a service's container, through the dashboard's stream proxy (which holds the credentials).
 * `service` is "project/service@env"; `running` is false when no container runs (stopped, nothing deployed): stats then say so.
 */
export function ServiceLive({ serverId, service, running }: { serverId: string; service: string; running: boolean }) {
  const base = `/api/servers/${encodeURIComponent(serverId)}/services/${encodeURIComponent(service)}`;
  return (
    <div className="grid gap-4">
      <LiveStats url={`${base}/stats`} running={running} subject={service} />
      <LiveLogs url={`${base}/logs?tail=300`} name={service} />
    </div>
  );
}
