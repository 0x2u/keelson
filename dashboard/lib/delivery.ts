import "server-only";
import { load } from "@/lib/data";
import { fleetDelivery, RANGE_DAYS, type FleetDelivery, type Range, type Scope, type ServerReport } from "@/lib/delivery-core";
import { fleetSnapshots } from "@/lib/fleet-cache";
import { servicesOf } from "@/lib/fleet-cache-core";
import { serverAgent } from "@/lib/server-data";

/** What the page shows: the fleet's numbers, what each server answered, and what the scope can be narrowed to. */
export interface DeliveryFeed {
  range: Range;
  scope: Scope;
  fleet: FleetDelivery;
  reports: ServerReport[];
  options: { projects: string[]; services: string[] };
}

/** Asks every reachable server for its delivery numbers over the range, at the same time; one that does not answer is reported, not dropped. */
export async function loadDelivery(range: Range, scope: Scope): Promise<DeliveryFeed> {
  const snapshots = await fleetSnapshots();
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
