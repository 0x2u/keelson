import "server-only";
import { cache } from "react";
import { agentFor, all, type AgentClient } from "@/lib/agent";
import { load, loadServer } from "@/lib/data";
import type { HistoryRange, TrafficRange } from "@/contract/types";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { notFound } from "next/navigation";
import { visibleSnapshot } from "@/lib/visible";

// What the pages of one server read. The fleet cache holds the snapshot (info, system, projects, services, deployments,
// proxy, observed, connections) and keeps it fresh from the server's event stream: a page reads it, it does not fan out.
// What the snapshot does not hold (host history, disk, backups, runs, proofs, config) is one call to the agent, started
// once per request however many components ask, and returned as a `Loaded` so a page shows the error instead of crashing.

/** The agent client of a registered server (a 404 for an unknown one). Create nothing else: the client holds only the shared ETag cache. */
export const serverAgent = cache((id: string): AgentClient => agentFor(loadServer(id)));

/** The snapshot of a server from the fleet cache; as the account may see it; a 404 for a server that is not registered. */
export const serverSnapshot = cache(async (id: string): Promise<ServerSnapshot> => {
  const snapshot = await visibleSnapshot(id);
  if (!snapshot) notFound();
  return snapshot;
});

/** The machine's load, memory and disk over a range. */
export const serverHostHistory = cache((id: string, range: HistoryRange) => load(serverAgent(id).get("GET /v2/system/history", { query: { range } })));

/** What the proxy served over a range, from its access log: every host, or those of one service ("project/service@env"). */
export const serverTraffic = cache((id: string, range: TrafficRange, service?: string) => load(serverAgent(id).get("GET /v2/traffic", { query: { range, ...(service ? { service } : {}) } })));

/** The CPU and memory of a service's container over a range, the last day unless said ("project/service@env"); its last point is what it takes now. */
export const serviceStats = cache((id: string, service: string, range: HistoryRange = "24h") => load(serverAgent(id).get("GET /v2/services/{ref}/stats", { params: { ref: service }, query: { range } })));

/** What Docker keeps on the host: images, containers, volumes, build cache. */
export const serverDisk = cache((id: string) => load(serverAgent(id).get("GET /v2/system/disk", {})));

/** The images that run on the server and what the scan of each found. */
export const serverImages = cache((id: string) => serverAgent(id).get("GET /v2/system/images", {}));

/** The images that run on the server and what their registries have now. */
export const serverImageUpdates = cache((id: string) => load(serverAgent(id).get("GET /v2/system/image-updates", {})));

/** The known vulnerabilities of one image in use. */
export const serverImage = cache((id: string, image: string) => load(serverAgent(id).get("GET /v2/system/images/{id}", { params: { id: image } })));

/** The backups of the server itself: the schedule, the last run, what the destinations hold. */
export const serverBackups = cache((id: string) => load(serverAgent(id).get("GET /v2/server/backups", { fresh: true })));
/** The recovery drill that runs, else the last one. */
export const recoveryDrill = cache((id: string) => load(serverAgent(id).get("GET /v2/server/recovery-drill", { fresh: true })));

/** The PostgreSQL the server runs for its managed databases, with how an upgrade goes; null when the agent does not say. */
export const managedPostgres = cache(async (id: string) => {
  const status = await load(serverAgent(id).get("GET /v2/server/postgres", { fresh: true }));
  return status.data ?? null;
});

/** The MySQL the server runs for its managed databases; null when the agent does not say (one from before v1.0 cannot). */
export const managedMySQL = cache(async (id: string) => {
  const status = await load(serverAgent(id).get("GET /v2/server/mysql", { fresh: true }));
  return status.data ?? null;
});

/** The latest successful proofs of the server (key, restore, alert). */
export const serverProofs = cache((id: string) => load(serverAgent(id).get("GET /v2/proofs", {})));

/** The server file (server.yaml) with its hash. */
export const serverConfig = cache((id: string) => load(serverAgent(id).get("GET /v2/server/config", {})));

/** The latest audit entries the agent wrote, newest first. */
export const serverAudit = cache((id: string) => load(all(serverAgent(id), "GET /v2/audit", { query: { limit: 200 } }, 200)));
