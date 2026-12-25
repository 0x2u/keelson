"use client";

import { LiveLogs } from "@/components/service/LiveLogs";
import { LiveStats } from "@/components/service/LiveStats";

/**
 * The live readings and the log of a service's container, through the dashboard's stream proxy (which holds the credentials);
 * `show` keeps one of them. Give it the time what serves last changed as its key: a stream ends with its container, and the one
 * that replaced it has its own. `service` is "project/service@env"; `running` is false when no container runs (stopped, nothing
 * deployed): stats then say so.
 */
export function ServiceLive({ serverId, service, running, show }: { serverId: string; service: string; running: boolean; show?: "stats" | "logs" }) {
  const base = `/api/servers/${encodeURIComponent(serverId)}/services/${encodeURIComponent(service)}`;
  return (
    <div className="grid gap-4">
      {show !== "logs" && <LiveStats url={`${base}/stats`} running={running} subject={service} />}
      {show !== "stats" && <LiveLogs url={`${base}/logs?tail=300`} name={service} />}
    </div>
  );
}
