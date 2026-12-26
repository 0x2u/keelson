import type { Event, LogLine } from "@/contract/types";
import { AgentError } from "@/lib/agent-core";
import { attempt, intParam, type ServerRoute } from "@/lib/api-v1-core";
import { invalid } from "@/lib/ops/result";
import { collectSse } from "@/lib/sse-collect";

// The two streams an operator reads as a document: a service's log and a deployment's events. The agent sends them as
// server-sent events that may go on for ever; here each is collected for a moment and answered as one JSON body, with the
// limits that keep a runaway log from becoming the answer. The endless ones (the server's events, the live statistics) are the
// browser's and are not in the API.

/** The most the API ever hands out of a service's log. */
export const LOG_TAIL_MAX = 1000;
export const LOG_BYTES_MAX = 256 * 1024;
export const LOG_TAIL_DEFAULT = 200;
/** A single log line is cut here, so one huge line cannot be the whole answer. */
const LOG_LINE_MAX = 8 * 1024;
const EVENTS_MAX = 500;
const EVENT_BYTES_MAX = 64 * 1024;
const DEADLINE_MS = 15_000;
/** A log or a deployment still running has nothing more to replay once its stream goes quiet this long. */
const IDLE_MS = 1_000;

/** The frame the agent writes before it ends a stream it cannot go on with. */
function interrupted(data: string): AgentError {
  let message = "stream interrupted";
  try {
    const parsed = JSON.parse(data) as { error?: unknown };
    if (typeof parsed.error === "string") message = parsed.error;
  } catch {
    /* keep the generic message */
  }
  return new AgentError(502, message);
}

const body = (res: Response): ReadableStream<Uint8Array> | null => res.body as unknown as ReadableStream<Uint8Array> | null;

const LOG_STREAMS = ["stdout", "stderr"];

export const STREAM_ROUTES: readonly ServerRoute[] = [
  {
    on: "server",
    method: "GET",
    pattern: "servers/{server}/services/{ref}/logs",
    scope: "read",
    // The last `tail` lines as plain text lines, newest last: at most LOG_BYTES_MAX bytes, the oldest lines dropped first.
    // `truncated` says that a cap, not the log, ended it. The lines of a service with replicas name the one that wrote them.
    run: async (ctx, call) => {
      const tail = intParam(call.query.get("tail"), LOG_TAIL_DEFAULT, 1, LOG_TAIL_MAX);
      if (tail === null) return invalid("tail", `tail must be between 1 and ${LOG_TAIL_MAX}.`);
      const stream = call.query.get("stream") ?? undefined;
      if (stream !== undefined && !LOG_STREAMS.includes(stream)) return invalid("stream", "stream is stdout or stderr.");
      const since = call.query.get("since") ?? undefined;
      const replica = call.query.get("replica") || undefined;
      return attempt(async () => {
        const controller = new AbortController();
        const lines: string[] = [];
        let bytes = 0;
        let truncated = false;
        const res = await ctx.agent.stream("GET /v2/services/{ref}/logs", { params: { ref: call.params.ref }, query: { tail, ...(since ? { since } : {}), ...(stream ? { stream } : {}), ...(replica ? { replica } : {}) }, signal: controller.signal } as never);
        const read = await collectSse(body(res), controller, {
          maxEventBytes: LOG_LINE_MAX * 4,
          deadlineMs: DEADLINE_MS,
          idleMs: IDLE_MS,
          onEvent(e) {
            if (e.event === "error") throw interrupted(e.data);
            if (e.event === "end") return false;
            if (e.event !== "log") return;
            const log = JSON.parse(e.data) as LogLine;
            let line = `${log.time} ${log.replica ? `[${log.replica}] ` : ""}${log.line.replace(/\r?\n$/, "")}`;
            if (line.length > LOG_LINE_MAX) {
              line = `${line.slice(0, LOG_LINE_MAX)}…`;
              truncated = true;
            }
            lines.push(line);
            bytes += Buffer.byteLength(line) + 1;
            while (bytes > LOG_BYTES_MAX && lines.length > 1) {
              bytes -= Buffer.byteLength(lines.shift()!) + 1;
              truncated = true;
            }
            // The tail is the lines the stream starts with: what comes after it is new, and is not asked for.
            if (lines.length >= tail) return false;
          },
        });
        return { lines, truncated: truncated || read.skipped };
      });
    },
  },
  {
    on: "server",
    method: "GET",
    pattern: "servers/{server}/deployments/{id}/events",
    scope: "read",
    // The first 500 lines of a deployment's log (`after` is the sequence number to go on from); one still running is read up to now.
    run: async (ctx, call) => {
      const after = intParam(call.query.get("after"), 0, 0, 2_000_000_000);
      if (after === null) return invalid("after", "after is a whole number.");
      return attempt(async () => {
        const controller = new AbortController();
        const events: Event[] = [];
        let more = false;
        const res = await ctx.agent.stream("GET /v2/deployments/{id}/events", { params: { id: call.params.id }, query: { after }, signal: controller.signal } as never);
        const read = await collectSse(body(res), controller, {
          maxEventBytes: EVENT_BYTES_MAX,
          deadlineMs: DEADLINE_MS,
          idleMs: IDLE_MS,
          onEvent(e) {
            if (e.event === "error") throw interrupted(e.data);
            if (e.event === "end") return false;
            if (e.event !== "event") return;
            if (events.length >= EVENTS_MAX) {
              more = true;
              return false;
            }
            events.push(JSON.parse(e.data) as Event);
          },
        });
        return { events, truncated: more || read.skipped };
      });
    },
  },
];
