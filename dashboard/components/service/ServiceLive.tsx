"use client";

import { LiveLogs } from "@/components/service/LiveLogs";
import { LiveStats } from "@/components/service/LiveStats";

/**
 * The live readings and the log of a service's container, through the dashboard's stream proxy (which holds the credentials);
 * `show` keeps one of them. Give it the time what serves last changed as its key: a stream ends with its container, and the one
 * that replaced it has its own. `service` is "project/service@env"; `running` is false when no container runs (stopped, nothing
 * deployed): stats then say so. `replica` reads one container of a service that runs several, instead of all of them together:
 * give it a key of its own too. `visits` is true for a service with a domain: its log can show who visits it.
 */
export function ServiceLive({ serverId, service, running, replica, show, visits }: { serverId: string; service: string; running: boolean; replica?: string; show?: "stats" | "logs"; visits?: boolean }) {
  const base = `/api/servers/${encodeURIComponent(serverId)}/services/${encodeURIComponent(service)}`;
  const one = replica ? encodeURIComponent(replica) : undefined;
  return (
    <div className="grid gap-4">
      {show !== "logs" && <LiveStats url={`${base}/stats${one ? `?replica=${one}` : ""}`} running={running} subject={service} />}
      {show !== "stats" && <LiveLogs url={`${base}/logs?tail=300${one ? `&replica=${one}` : ""}`} name={service} visits={visits} />}
    </div>
  );
}
