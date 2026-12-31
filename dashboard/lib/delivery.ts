import "server-only";
import type { DeploymentSummary } from "@/contract/types";
import { consoleData } from "@/lib/console";
import type { Operation } from "@/lib/console-core";
import { load } from "@/lib/data";
import { fleetDelivery, RANGE_DAYS, type FleetDelivery, type Range, type Scope, type ServerReport } from "@/lib/delivery-core";
import { servicesOf } from "@/lib/fleet-cache-core";
import { serverAgent } from "@/lib/server-data";
import { visibleSnapshots } from "@/lib/visible";

/** What the page shows: the fleet's numbers, what each server answered, and what the scope can be narrowed to. */
export interface DeliveryFeed {
  range: Range;
  scope: Scope;
  fleet: FleetDelivery;
  reports: ServerReport[];
  options: { projects: string[]; services: string[] };
}

/** How a deployment ends that counts as a failure in the numbers. */
const MISSED: DeploymentSummary["status"][] = ["failed", "rolled_back", "rollback_failed"];
/** The most deployments asked of a server for each of them. */
const MISSES = 20;

/** The deployments behind the failure rate, newest first: the snapshots only have the last ones, a range goes further back. */
export async function loadMisses(range: Range, scope: Scope, now: number): Promise<Operation[]> {
  const snapshots = await visibleSnapshots();
  const since = new Date(now - RANGE_DAYS[range] * 24 * 3600_000).toISOString();
  const missed = await Promise.all(
    snapshots
      .filter((s) => s.reach === "up")
      .map(async (s) => {
        const answers = await Promise.all(MISSED.map((status) => load(serverAgent(s.server.id).get("GET /v2/deployments", { query: { status, since, limit: MISSES, ...scope } }))));
        return { ...s, deployments: answers.flatMap((a) => a.data?.items ?? []) };
      }),
  );
  const ids = new Set(missed.flatMap((s) => s.deployments.map((d) => d.id)));
  return (await consoleData(missed, now)).operations.filter((o) => ids.has(o.id));
}

/** Asks every reachable server for its delivery numbers over the range, at the same time; one that does not answer is reported, not dropped. */
export async function loadDelivery(range: Range, scope: Scope): Promise<DeliveryFeed> {
  const snapshots = await visibleSnapshots();
  const reports = await Promise.all(
    snapshots.map(async (s): Promise<ServerReport> => {
      const server = { id: s.server.id, name: s.server.name };
      if (s.reach !== "up") return { server, delivery: null, problem: s.error ?? "it has not answered yet" };
      const out = await load(serverAgent(s.server.id).get("GET /v2/delivery", { query: { days: RANGE_DAYS[range], ...scope } }));
      return out.error !== undefined ? { server, delivery: null, problem: out.error } : { server, delivery: out.data };
    }),
  );
  const sort = (set: Set<string>) => [...set].sort((a, b) => a.localeCompare(b));
  const services = snapshots.flatMap(servicesOf);
  return {
    range,
    scope,
    fleet: fleetDelivery(reports),
    reports,
    options: {
      projects: sort(new Set(snapshots.flatMap((s) => s.projects.map((p) => p.name)))),
      services: scope.project === undefined ? [] : sort(new Set(services.filter((v) => v.project === scope.project).map((v) => v.service))),
    },
  };
}
