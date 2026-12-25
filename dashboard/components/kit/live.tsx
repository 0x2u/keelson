"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { StatusDot } from "@/components/ui/badge";
import type { FleetStatus } from "@/lib/fleet";
import type { FleetChange } from "@/lib/fleet-cache-core";
import { Coalescer, changeMatches, type RefreshFilter } from "@/lib/live-refresh-core";
import type { ProjectDotStatus } from "@/lib/project-dot-core";
import type { ServerDotStatus } from "@/lib/server-dot-core";
import type { StatusView } from "@/lib/status-core";

// --- The fleet stream: one EventSource on /api/fleet/stream per tab, shared by every listener, open while something ----
// listens and the tab is visible. Pages refresh from it (LiveRefresh), the header reads health and the inbox from it.

export type FleetMessage = { kind: "change"; change: FleetChange } | { kind: "open" };
export type FleetConnection = "connecting" | "live" | "down";
type Listener = (message: FleetMessage) => void;

const listeners = new Set<Listener>();
const watchers = new Set<() => void>();
let source: EventSource | undefined;
let connection: FleetConnection = "connecting";

function setConnection(next: FleetConnection) {
  if (connection === next) return;
  connection = next;
  for (const w of watchers) w();
}

function openStream() {
  if (source || typeof EventSource === "undefined") return;
  const es = new EventSource("/api/fleet/stream");
  source = es;
  es.addEventListener("ready", () => {
    setConnection("live");
    for (const l of listeners) l({ kind: "open" });
  });
  es.addEventListener("change", (e) => {
    const change = JSON.parse((e as MessageEvent<string>).data) as FleetChange;
    for (const l of listeners) l({ kind: "change", change });
  });
  // EventSource reconnects by itself; until it does, what the pages show may be behind.
  es.addEventListener("error", () => setConnection(es.readyState === EventSource.CLOSED ? "down" : "connecting"));
}

function closeStream() {
  source?.close();
  source = undefined;
  connection = "connecting";
}

function onVisibility() {
  if (listeners.size === 0) return;
  if (document.visibilityState === "visible") openStream();
  else closeStream();
}

function subscribe(listener: Listener): () => void {
  if (listeners.size === 0) document.addEventListener("visibilitychange", onVisibility);
  listeners.add(listener);
  if (document.visibilityState === "visible") openStream();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      document.removeEventListener("visibilitychange", onVisibility);
      closeStream();
    }
  };
}

/** Calls `onMessage` for every message of the fleet stream while mounted. */
export function useFleetStream(onMessage: Listener): void {
  const latest = useRef(onMessage);
  useEffect(() => {
    latest.current = onMessage;
  });
  useEffect(() => subscribe((m) => latest.current(m)), []);
}

/** Whether the fleet stream is up: what the pages show is current only when it is. */
export function useFleetConnection(): FleetConnection {
  return useSyncExternalStore(
    (w) => {
      watchers.add(w);
      return () => void watchers.delete(w);
    },
    () => connection,
    () => "connecting",
  );
}

/**
 * Keeps the page current and draws nothing: when the stream says something changed that the page shows (`servers`,
 * `slices`; anything when absent), the server components render again. No polling.
 */
export function LiveRefresh({ servers, slices }: RefreshFilter) {
  const router = useRouter();
  const coalescer = useRef<Coalescer | null>(null);
  const filter = useRef<RefreshFilter>({ servers, slices });
  useEffect(() => {
    filter.current = { servers, slices };
  });
  useEffect(() => {
    const c = new Coalescer(() => router.refresh());
    coalescer.current = c;
    return () => {
      c.cancel();
      coalescer.current = null;
    };
  }, [router]);
  useFleetStream((message) => {
    if (message.kind === "open" || changeMatches(message.change, filter.current)) coalescer.current?.poke();
  });
  return null;
}

export interface FleetHealth {
  /** By server id. */
  servers: Record<string, ServerDotStatus>;
  projects: ProjectDotStatus[];
  alarms: FleetStatus["alarms"];
  operations: FleetStatus["operations"];
  /** False until the first answer. */
  loaded: boolean;
}

const NO_HEALTH: FleetHealth = { servers: {}, projects: [], alarms: { critical: 0, warning: 0 }, operations: [], loaded: false };

/**
 * Where each server and project stands (the attention verdict, the worst environment), read from /api/fleet/health when the
 * stream says something changed. Empty when the dashboard cannot be reached: never a stale "online".
 */
export function useFleetHealth(): FleetHealth {
  const [health, setHealth] = useState<FleetHealth>(NO_HEALTH);
  const coalescer = useRef<Coalescer | null>(null);
  useEffect(() => {
    let cancelled = false;
    async function read() {
      try {
        const res = await fetch("/api/fleet/health", { cache: "no-store" });
        if (!res.ok) throw new Error(String(res.status));
        const { servers, ...rest }: FleetStatus = await res.json();
        if (!cancelled) setHealth({ servers: Object.fromEntries(servers.map((s) => [s.id, s])), ...rest, loaded: true });
      } catch {
        if (!cancelled) setHealth(NO_HEALTH);
      }
    }
    const c = new Coalescer(() => void read(), 150, 1_000);
    coalescer.current = c;
    void read();
    return () => {
      cancelled = true;
      c.cancel();
      coalescer.current = null;
    };
  }, []);
  useFleetStream(() => coalescer.current?.poke());
  return health;
}

// --- Streams of one thing (a log, a deployment's events, stats) --------------------------------------------------------

export type StreamStatus = "connecting" | "live" | "ended" | "disconnected";

function subscribeVisibility(onChange: () => void) {
  document.addEventListener("visibilitychange", onChange);
  return () => document.removeEventListener("visibilitychange", onChange);
}

/** True while the tab is in the foreground. Streams stop when it is not. */
export function usePageVisible(): boolean {
  return useSyncExternalStore(subscribeVisibility, () => document.visibilityState === "visible", () => true);
}

const MAX_RETRIES = 10;
const BACKOFF_MS = [1000, 2000, 4000, 8000, 15000];

/**
 * Subscribes to a Server-Sent Events endpoint of this dashboard. `onEvent` gets each named event's parsed JSON; names in
 * `terminal` end the stream cleanly. No automatic reconnect unless `autoReconnect` (EventSource would replay a log from its
 * start): a dropped stream says "disconnected" and the caller offers `reconnect`.
 */
export function useEventStream(
  url: string,
  events: readonly string[],
  onEvent: (event: string, data: unknown) => void,
  terminal: readonly string[] = ["end"],
  options: { enabled?: boolean; autoReconnect?: boolean } = {},
) {
  const { enabled = true, autoReconnect = false } = options;
  const [tracked, setTracked] = useState<{ key: string; status: StreamStatus }>({ key: "", status: "connecting" });
  const [attempt, setAttempt] = useState(0);
  const [failures, setFailures] = useState(0);
  const failuresRef = useRef(0);
  const latest = useRef(onEvent);
  useEffect(() => {
    latest.current = onEvent;
  });
  const key = `${url}|${attempt}|${enabled}`;
  const status: StreamStatus = tracked.key === key ? tracked.status : "connecting";
  const eventList = events.join("\n");
  const terminalList = terminal.join("\n");

  useEffect(() => {
    if (!enabled) return;
    const es = new EventSource(url);
    let finished = false;
    let retry: number | undefined;
    const report = (next: StreamStatus) => setTracked({ key, status: next });
    const ends = terminalList.split("\n");
    es.onopen = () => {
      failuresRef.current = 0;
      setFailures(0);
      report("live");
    };
    for (const name of eventList.split("\n")) {
      es.addEventListener(name, (ev) => {
        if (!(ev instanceof MessageEvent)) return;
        let data: unknown = null;
        try {
          data = JSON.parse(ev.data);
        } catch {
          /* an unparseable payload is passed on as null */
        }
        latest.current(name, data);
        if (ends.includes(name)) {
          finished = true;
          es.close();
          report("ended");
        }
      });
    }
    // "error" is both the browser's connection failure (an Event) and an event the agent may send (a MessageEvent).
    es.addEventListener("error", (ev) => {
      const fromAgent = ev instanceof MessageEvent;
      if (fromAgent) {
        try {
          latest.current("error", JSON.parse(ev.data));
        } catch {
          latest.current("error", null);
        }
      }
      if (finished) return;
      es.close();
      report("disconnected");
      if (autoReconnect && !fromAgent) {
        const n = failuresRef.current;
        failuresRef.current = n + 1;
        setFailures(n + 1);
        if (n < MAX_RETRIES) retry = window.setTimeout(() => setAttempt((a) => a + 1), BACKOFF_MS[Math.min(n, BACKOFF_MS.length - 1)]);
      }
    });
    return () => {
      clearTimeout(retry);
      es.close();
    };
  }, [url, enabled, autoReconnect, key, eventList, terminalList]);

  const reconnect = useCallback(() => {
    failuresRef.current = 0;
    setFailures(0);
    setAttempt((n) => n + 1);
  }, []);
  const reconnecting = autoReconnect && enabled && failures > 0 && failures <= MAX_RETRIES && status !== "ended" && status !== "live";
  return { status, reconnect, reconnecting };
}

/** What the viewer of a stream is told. A lost stream is never shown as live. */
export function streamView(status: StreamStatus, reconnecting: boolean, visible: boolean): StatusView {
  if (!visible) return { tone: "muted", label: "Paused while this tab is hidden" };
  if (reconnecting) return { tone: "warning", label: "Reconnecting", live: true };
  switch (status) {
    case "connecting":
      return { tone: "warning", label: "Connecting", live: true };
    case "live":
      return { tone: "success", label: "Live", live: true };
    case "ended":
      return { tone: "muted", label: "Stream ended" };
    case "disconnected":
      return { tone: "danger", label: "Disconnected" };
  }
}

/** The state of a stream, in a polite live region (the stream's content itself is never announced). */
export function StreamState({ view, subject }: { view: StatusView; subject: string }) {
  return (
    <span role="status" className="inline-flex items-center gap-2 text-xs text-muted">
      <StatusDot tone={view.tone} live={view.live} />
      <span className="sr-only">{subject}: </span>
      {view.label}
    </span>
  );
}
