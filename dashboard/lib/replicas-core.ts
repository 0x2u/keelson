import type { ReplicasView, ReplicaState } from "@/contract/types";
import type { StatusView } from "@/lib/status-core";

// The replicas of a service: the containers it runs behind the proxy, which shares the visitors between them. Pure.

/** The most the agent accepts. */
export const MAX_REPLICAS = 20;

/** What `run.balance` may be, as a form offers it; the first is the default. */
export const BALANCES = [
  { value: "least_conn", label: "The least busy one" },
  { value: "round_robin", label: "Each in turn" },
  { value: "sticky", label: "The same one for a visitor", hint: "with a cookie" },
] as const;

export const REPLICA_STATES: Record<ReplicaState, StatusView> = {
  serving: { tone: "success", label: "Serving" },
  failing: { tone: "warning", label: "Not answering" },
  restarting: { tone: "warning", label: "Restarting" },
  stopped: { tone: "danger", label: "Stopped" },
  gone: { tone: "danger", label: "Gone" },
};

/**
 * The number of a replica, from 1, read from the name of its container: the agent names them after the deployment that made
 * them ("shop-web-09bf6ddc3a1a45f6", then "…-2", "…-3"). Undefined for a name that is none of these.
 */
export function replicaNumber(container: string): number | undefined {
  const m = /-[0-9a-f]{16}(?:-(\d+))?$/.exec(container);
  return m ? Number(m[1] ?? 1) : undefined;
}

/** What a replica is called where there is little room: its number, else its container. */
export const replicaLabel = (container: string): string => String(replicaNumber(container) ?? container);

/** The replica an address names (`?replica=2`), as the name of its container; undefined for all of them, or for one there is none of. */
export function parseReplica(value: string | string[] | undefined, replicas: ReplicasView | undefined): string | undefined {
  const wanted = Array.isArray(value) ? value[0] : value;
  return wanted ? replicas?.items.find((r) => replicaLabel(r.container) === wanted)?.container : undefined;
}

/** How many serve, in a sentence, with what the next deployment changes. */
export function replicasSummary(r: ReplicasView): string {
  const serving = r.items.filter((x) => x.state === "serving").length;
  const now = r.items.length === 0 ? "None runs" : serving === r.items.length ? `All ${serving} serve` : `${serving} of ${r.items.length} serve`;
  return r.items.length > 0 && r.wanted !== r.items.length ? `${now} · the next deployment makes ${r.wanted === 1 ? "one" : r.wanted}` : now;
}
