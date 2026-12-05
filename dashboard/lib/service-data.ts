import "server-only";
import { cache } from "react";
import type { Ref } from "@/contract/types";
import { refKey } from "@/lib/agent-core";
import { load } from "@/lib/data";
import { serverAgent } from "@/lib/server-data";

// What the page of one job or one database reads beyond the server's snapshot: its runs, its backups, a live probe of the
// database, its restore tests. Each is one call to the agent, started once per request however many components ask, and
// returned as a `Loaded` so the page shows the error beside what did load. The backup destination or the database server can
// be slow or down: nothing here is awaited by a page that does not show it.

/** The runs of a job (or the backups, restores and clones of a database), newest first. */
export const serviceRuns = cache((serverId: string, ref: Ref, limit: number) =>
  load(serverAgent(serverId).get("GET /v2/services/{ref}/runs", { params: { ref: refKey(ref) }, query: { limit }, fresh: true }).then((p) => p.items)),
);

/** The backups at a database's destinations, newest first. */
export const databaseBackups = cache((serverId: string, ref: Ref) =>
  load(serverAgent(serverId).get("GET /v2/services/{ref}/backups", { params: { ref: refKey(ref) }, query: { limit: 100 }, fresh: true }).then((p) => p.items)),
);

/** What the database says of itself now, measured through a throwaway client container. */
export const databaseLive = cache((serverId: string, ref: Ref) => load(serverAgent(serverId).get("GET /v2/services/{ref}/live", { params: { ref: refKey(ref) }, fresh: true })));

/** What the database server says of itself and of its tables (a read-only session, through a throwaway container). */
export const databaseExplore = cache((serverId: string, ref: Ref) => load(serverAgent(serverId).get("GET /v2/services/{ref}/explore", { params: { ref: refKey(ref) }, fresh: true })));

/** The restore tests of a database, newest first. */
export const restoreTests = cache((serverId: string, ref: Ref) =>
  load(serverAgent(serverId).get("GET /v2/services/{ref}/restore-tests", { params: { ref: refKey(ref) }, query: { limit: 10 }, fresh: true }).then((p) => p.items)),
);
