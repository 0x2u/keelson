"use client";

import { LiveLogs } from "@/components/LiveLogs";
import { LiveStats } from "@/components/LiveStats";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

/** Logs and stats of a running service, live: through the dashboard's stream proxy, which holds the credentials. */
export function ServiceLive({ serverId, service, running }: { serverId: string; service: string; running: boolean }) {
  return (
    <Tabs defaultValue="logs">
      <TabsList>
        <TabsTrigger value="logs">Logs</TabsTrigger>
        <TabsTrigger value="stats">Stats</TabsTrigger>
      </TabsList>
      <TabsContent value="logs" className="mt-4">
        <LiveLogs serverId={serverId} service={service} />
      </TabsContent>
      <TabsContent value="stats" className="mt-4">
        <LiveStats serverId={serverId} service={service} running={running} />
      </TabsContent>
    </Tabs>
  );
}
