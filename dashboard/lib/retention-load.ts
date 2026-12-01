import "server-only";
import { agentFor } from "@/lib/agent";
import { fleetSnapshots } from "@/lib/fleet-cache";
import { serverRetentionView, type ServerRetentionView } from "@/lib/retention-core";
import { getCredentials } from "@/lib/servers";

/**
 * What the Retention page shows: one section per server that runs services. The retention in force and the room it takes come
 * from the snapshot; the hash of the server's file is read fresh (the form names it in its save, and a stale one would turn
 * every save after an outside change into a `changed` refusal).
 */
export async function loadRetentionPage(): Promise<ServerRetentionView[]> {
  const snapshots = (await fleetSnapshots()).filter((s) => s.server.serves);
  return Promise.all(
    snapshots.map(async (snapshot) => {
      const credentials = getCredentials(snapshot.server.id);
      let hash: string | null = null;
      if (snapshot.reach === "up" && credentials && !credentials.unreadable) {
        try {
          hash = (await agentFor(credentials).get("GET /v2/server/config", { fresh: true })).hash;
        } catch {
          // The file could not be read just now: the section still shows what is in force, and the form says it cannot save.
        }
      }
      return serverRetentionView(snapshot, hash);
    }),
  );
}
