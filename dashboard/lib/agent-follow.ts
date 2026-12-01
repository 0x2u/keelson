import { backoffMs } from "@/lib/agent-core";

// A stream that is followed for days: it reconnects after a failure, resumes from the last frame it saw (Last-Event-ID) and
// tells its consumer when the stream is up or down. Independent of the transport: `connect` opens one attempt.

/** A frame as `follow` needs it: the id to resume from and the event name. */
export interface FollowedFrame {
  id?: string;
  event: string;
}

export interface FollowState {
  connected: boolean;
  /** Why the stream is down; absent while it is up. */
  error?: string;
}

export interface FollowOptions<F extends FollowedFrame> {
  /** Opens a stream that continues after `lastEventId` (absent: from now). Rejects when it cannot be opened. */
  connect: (lastEventId: string | undefined, signal: AbortSignal) => Promise<AsyncIterable<F>>;
  onFrame: (frame: F) => void;
  onState?: (state: FollowState) => void;
  /** Where to resume the first attempt, when the consumer already holds a snapshot as of a sequence number. */
  after?: string;
  signal: AbortSignal;
  /** Tests: a deterministic delay and random source. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  random?: () => number;
}

/** How long a connection must live, without a frame, to count as having worked: until then every failure backs off further. */
const STABLE_MS = 5_000;

function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  const { promise, resolve } = Promise.withResolvers<void>();
  const timer = setTimeout(done, ms);
  function done() {
    clearTimeout(timer);
    signal.removeEventListener("abort", done);
    resolve();
  }
  signal.addEventListener("abort", done, { once: true });
  return promise;
}

/** Runs until the signal aborts. Never throws: a failure is reported through `onState` and retried with a growing delay. */
export async function follow<F extends FollowedFrame>(opts: FollowOptions<F>): Promise<void> {
  const sleep = opts.sleep ?? defaultSleep;
  const random = opts.random ?? Math.random;
  let last = opts.after;
  let attempt = 0;
  while (!opts.signal.aborted) {
    const opened = Date.now();
    let worked = false;
    let reason: string;
    try {
      const frames = await opts.connect(last, opts.signal);
      opts.onState?.({ connected: true });
      for await (const frame of frames) {
        worked = true;
        if (frame.id !== undefined) last = frame.id;
        opts.onFrame(frame);
      }
      reason = "the stream ended";
    } catch (err) {
      if (opts.signal.aborted) return;
      reason = err instanceof Error ? err.message : String(err);
    }
    if (opts.signal.aborted) return;
    opts.onState?.({ connected: false, error: reason });
    attempt = worked || Date.now() - opened >= STABLE_MS ? 0 : attempt + 1;
    await sleep(backoffMs(attempt, random()), opts.signal);
  }
}
