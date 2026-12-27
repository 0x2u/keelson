import { RefreshWhile } from "@/components/databases/RefreshWhile";
import { LastUpdate, ServerUpdateCallouts } from "@/components/databases/ServerUpdate";
import { StatusBadge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Fact, Facts } from "@/components/ui/data";
import type { MySQLStatus } from "@/contract/types";
import { postgresView } from "@/lib/database-view-core";
import { formatBytes } from "@/lib/format";
import { endedUpdate, managedText, runningUpdate } from "@/lib/postgres-view-core";

/** The managed MySQL of a server: its version, and its updates. */
export function MySQLCard({ serverId, mysql: s, canDeploy }: { serverId: string; mysql: MySQLStatus; canDeploy: boolean }) {
  const running = runningUpdate(s);
  const last = endedUpdate(s);
  return (
    <Card>
      <RefreshWhile active={running !== undefined} everyMs={2000} />
      <CardHeader
        title={
          <span className="inline-flex flex-wrap items-center gap-2.5">
            MySQL {s.server_version || running?.from}
            {running?.phase !== "restarting" && <StatusBadge view={postgresView(s)} />}
          </span>
        }
        description={managedText(s.databases.length)}
      />
      <CardBody className="grid gap-4">
        <ServerUpdateCallouts serverId={serverId} engine="mysql" server={s} canDeploy={canDeploy} />
        <Facts columns={4}>
          <Fact label="Size">{s.size_bytes > 0 ? formatBytes(s.size_bytes) : "–"}</Fact>
          <Fact label="Memory">{formatBytes(s.memory_bytes)} at most</Fact>
          <Fact label="Address">
            <span className="font-mono text-xs">{s.host}:3306</span>
          </Fact>
          <Fact label="Volume">
            <span className="font-mono text-xs [overflow-wrap:anywhere]">{s.volume}</span>
          </Fact>
          {last && (
            <Fact label="Last update">
              <LastUpdate update={last} />
            </Fact>
          )}
        </Facts>
      </CardBody>
    </Card>
  );
}
