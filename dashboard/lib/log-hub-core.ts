import type { LogLine, LogShow } from "@/contract/types";
import { SeenLines } from "@/lib/log-lines-core";

// The logs of many services followed at once. An agent serves a bounded number of streams (32), so however many pages look,
// a service is followed once: its last lines are kept for who comes next, and it is let go with the last one who looks.

/** The lines kept of each service, and asked of the agent when it opens. */
export const KEPT_LINES = 50;
const RETRY_MS = 2_000;
const MAX_RETRY_MS = 60_000;

export type OpenLog = (serverId: string, ref: string, signal: AbortSignal, show: LogShow) => Promise<AsyncIterable<{ event: string; data: unknown }>>;
type Listener = (line: LogLine) => void;

interface Source {
  lines: LogLine[];
  listeners: Set<Listener>;
  abort: AbortController;
}

export class LogHub {
  private readonly sources = new Map<string, Source>();

  constructor(private readonly open: OpenLog) {}

  /** Hands the last lines of a service to `listener`, then each new one, until the function returned is called. */
  follow(serverId: string, ref: string, listener: Listener, show: LogShow = "output"): () => void {
    const key = `${serverId}|${ref}|${show}`;
    let source = this.sources.get(key);
    if (!source) {
      source = { lines: [], listeners: new Set(), abort: new AbortController() };
      this.sources.set(key, source);
      void this.run(source, serverId, ref, show);
    }
    const mine = source;
    for (const line of mine.lines) listener(line);
    mine.listeners.add(listener);
    return () => {
      mine.listeners.delete(listener);
      if (mine.listeners.size > 0 || this.sources.get(key) !== mine) return;
      this.sources.delete(key);
      mine.abort.abort();
    };
  }

  get size(): number {
    return this.sources.size;
  }

  /** Reads the log until nobody looks: a container that is replaced ends its log, and the next one's follows. */
  private async run(source: Source, serverId: string, ref: string, show: LogShow): Promise<void> {
    const { signal } = source.abort;
    const seen = new SeenLines();
    let wait = RETRY_MS;
    while (!signal.aborted) {
      try {
        for await (const frame of await this.open(serverId, ref, signal, show)) {
          if (frame.event !== "log") continue;
          wait = RETRY_MS;
          const line = frame.data as LogLine;
          if (!seen.add(line)) continue;
          source.lines.push(line);
          if (source.lines.length > KEPT_LINES) source.lines.shift();
          for (const l of source.listeners) l(line);
        }
      } catch {
        // No container, an agent that is away or that is busy: asked again, less and less often.
      }
      if (signal.aborted) return;
      await sleep(wait, signal);
      wait = Math.min(wait * 2, MAX_RETRY_MS);
    }
  }
}

const sleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });
