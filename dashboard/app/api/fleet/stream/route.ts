import { ANY_PROJECT } from "@/lib/accounts-core";
import { eventStream } from "@/lib/event-stream";
import { sseFrame } from "@/lib/fleet-cache-core";
import { peekSnapshots, subscribeFleet } from "@/lib/fleet-cache";
import { sessionAccount, sessionSignal } from "@/lib/session";
import { visibleFleet } from "@/lib/visible-core";

export const dynamic = "force-dynamic";

/**
 * What changed in the fleet, as a stream for the signed-in browser: `change` events naming a server and the parts of its
 * snapshot that moved (the page then asks for what it shows), and `ready` when the stream opens, which a browser that
 * reconnects takes as "everything may have changed". The agents' own streams stay on the server (lib/fleet-cache).
 */
export async function GET(request: Request) {
  const account = await sessionAccount({ role: "read", project: ANY_PROJECT });
  if (!account) return Response.json({ error: "unauthorized" }, { status: 401 });

  return eventStream(request, await sessionSignal(request.signal), ({ send }) => {
    const unsubscribe = subscribeFleet((change) => {
      // An account held to some projects hears of the servers that hold them.
      if (account.projects !== null && visibleFleet(account, peekSnapshots()).every((s) => s.server.id !== change.serverId)) return;
      send(sseFrame("change", change));
    });
    send(sseFrame("ready", {}));
    return unsubscribe;
  });
}
