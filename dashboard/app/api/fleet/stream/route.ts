import { ANY_PROJECT } from "@/lib/accounts-core";
import { SSE_KEEP_ALIVE, sseFrame } from "@/lib/fleet-cache-core";
import { peekSnapshots, subscribeFleet } from "@/lib/fleet-cache";
import { sessionAccount, sessionSignal } from "@/lib/session";
import { visibleFleet } from "@/lib/visible-core";

export const dynamic = "force-dynamic";

const KEEP_ALIVE_MS = 15_000;

/**
 * What changed in the fleet, as a stream for the signed-in browser: `change` events naming a server and the parts of its
 * snapshot that moved (the page then asks for what it shows), and `ready` when the stream opens, which a browser that
 * reconnects takes as "everything may have changed". The agents' own streams stay on the server (lib/fleet-cache).
 */
export async function GET(request: Request) {
  const account = await sessionAccount({ role: "read", project: ANY_PROJECT });
  if (!account) return Response.json({ error: "unauthorized" }, { status: 401 });

  const signal = await sessionSignal(request.signal);
  const encoder = new TextEncoder();
  let stop = () => {};
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (text: string) => {
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          stop(); // the browser is gone and the stream is closed
        }
      };
      const unsubscribe = subscribeFleet((change) => {
        // An account held to some projects hears of the servers that hold them.
        if (account.projects !== null && visibleFleet(account, peekSnapshots()).every((s) => s.server.id !== change.serverId)) return;
        send(sseFrame("change", change));
      });
      const keepAlive = setInterval(() => send(SSE_KEEP_ALIVE), KEEP_ALIVE_MS);
      let stopped = false;
      stop = () => {
        if (stopped) return;
        stopped = true;
        unsubscribe();
        clearInterval(keepAlive);
        signal.removeEventListener("abort", end);
      };
      // The session was revoked while the browser is still there: its stream ends.
      const end = () => {
        stop();
        if (!request.signal.aborted) controller.close();
      };
      signal.addEventListener("abort", end);
      send(sseFrame("ready", {}));
    },
    cancel() {
      stop();
    },
  });
  return new Response(body, {
    headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" },
  });
}
