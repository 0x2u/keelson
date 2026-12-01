import { Badge } from "@/components/ui/badge";
import { STATE_LABEL, type ServerState } from "@/lib/connections-core";

const VARIANT = { current: "success", stale: "warning", absent: "muted", unknown: "muted" } as const;

const MEANING: Record<ServerState, string> = {
  current: "holds the secrets the dashboard pushed",
  stale: "holds other secrets than the dashboard's (rotated since, or written elsewhere): push again",
  absent: "holds no secret for it yet: push it",
  unknown: "does not answer, so nothing can be compared",
};

/** What one server holds of a connection, against what the dashboard pushed to it: the server's name and the state. */
export function ServerStateBadge({ name, state }: { name: string; state: ServerState }) {
  return (
    <Badge variant={VARIANT[state]} title={`${name} ${MEANING[state]}`}>
      {name}: {STATE_LABEL[state].toLowerCase()}
    </Badge>
  );
}
