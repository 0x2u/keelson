import "server-only";
import { cache } from "react";
import { load } from "@/lib/data";
import { serverAgent } from "@/lib/server-data";

// What the server file's page reads beyond the snapshot. The document is read fresh (never from the agent client's ETag cache):
// the editor names its hash in the save, and a stale one would make every save after an outside change a `changed` refusal.

/** The server file with its hash, as it is on the agent now. */
export const serverConfigFile = cache((id: string) => load(serverAgent(id).get("GET /v2/server/config", { fresh: true })));

/** The versions the server file has had, newest first (the last fifty: the history is for putting a recent one back). */
export const serverConfigVersions = cache((id: string) => load(serverAgent(id).get("GET /v2/server/config/versions", { query: { limit: 50 } }).then((page) => page.items)));
