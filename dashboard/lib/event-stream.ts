import "server-only";
import { SSE_KEEP_ALIVE } from "@/lib/fleet-cache-core";

const KEEP_ALIVE_MS = 15_000;
/** Frames the browser has not read yet, beyond which it is behind. */
const BEHIND = 1000;

export interface EventStream {
  send: (frame: string) => void;
  /** The browser reads slower than it is sent to: what can be left out is. */
  behind: () => boolean;
}

/**
 * A stream of server-sent events for the browser, kept open until the browser leaves or `signal` aborts (its session was
 * revoked). `start` sends what there is and returns what to undo at the end.
 */
export function eventStream(request: Request, signal: AbortSignal, start: (stream: EventStream) => () => void): Response {
  const encoder = new TextEncoder();
  let stop = () => {};
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      let stopped = false;
      let undo = () => {};
      const send = (text: string) => {
        if (stopped) return;
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          stop(); // the browser is gone and the stream is closed
        }
      };
      const keepAlive = setInterval(() => send(SSE_KEEP_ALIVE), KEEP_ALIVE_MS);
      stop = () => {
        if (stopped) return;
        stopped = true;
        undo();
        clearInterval(keepAlive);
        signal.removeEventListener("abort", end);
      };
      // The session was revoked while the browser is still there: its stream ends.
      const end = () => {
        stop();
        if (!request.signal.aborted) controller.close();
      };
      signal.addEventListener("abort", end);
      undo = start({ send, behind: () => (controller.desiredSize ?? 0) < -BEHIND });
      if (stopped) undo();
    },
    cancel() {
      stop();
    },
  });
  return new Response(body, {
    headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" },
  });
}
