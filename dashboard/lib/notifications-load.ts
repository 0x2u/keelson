import "server-only";
import type { NotificationRecord } from "@/contract/types";
import { agentFor } from "@/lib/agent";
import { loadPickerData } from "@/lib/connections";
import { publicUrl } from "@/lib/env";
import { fleetSnapshots } from "@/lib/fleet-cache";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { buildCard, NOTIFICATIONS_SLOT, orderCards, type CardInput, type ServerCard } from "@/lib/notifications-core";
import { readNotifications } from "@/lib/notifications-read";
import { getCredentials } from "@/lib/servers";

/** How many notifications of a server the page lists: the latest few, the rest is a question for the activity page. */
const HISTORY_SHOWN = 5;

/** What a server's two files and its history say now. The snapshot has the projects and connections; the server's file and the history are not in it. */
async function readServer(snapshot: ServerSnapshot): Promise<Pick<CardInput, "config" | "history" | "known">> {
  const credentials = getCredentials(snapshot.server.id);
  if (snapshot.reach !== "up" || !credentials || credentials.unreadable) return { history: [] };
  const agent = agentFor(credentials, "dashboard");
  const [file, history, capabilities] = await Promise.allSettled([agent.get("GET /v2/server/config", { fresh: true }), agent.get("GET /v2/notifications/history", { query: { limit: HISTORY_SHOWN } }), agent.get("GET /v2/capabilities", {})]);
  const records: NotificationRecord[] = history.status === "fulfilled" ? history.value.items : [];
  if (file.status === "rejected") return { config: { ok: false, error: "The server's file could not be read just now." }, history: records };
  const block = readNotifications(file.value.content);
  return { config: block.ok ? { ok: true, value: { hash: file.value.hash, block: block.value } } : block, history: records, ...(capabilities.status === "fulfilled" ? { known: capabilities.value.events } : {}) };
}

/** What the Notifications page shows: one card per server that runs services, those that need a look first. */
export async function loadNotificationsPage(): Promise<ServerCard[]> {
  const snapshots = (await fleetSnapshots()).filter((s) => s.server.serves);
  const cards = await Promise.all(
    snapshots.map(async (snapshot) => {
      const [read, picker] = await Promise.all([readServer(snapshot), loadPickerData(NOTIFICATIONS_SLOT, snapshot.server.id)]);
      return buildCard({ snapshot, picker, dashboardUrl: publicUrl()?.origin ?? null, ...read });
    }),
  );
  return orderCards(cards);
}
