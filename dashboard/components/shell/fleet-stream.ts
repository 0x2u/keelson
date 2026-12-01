"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import type { FleetChange } from "@/lib/fleet-cache-core";

// One connection to /api/fleet/stream for the whole tab, shared by everything that listens: the sidebar, the palette and the
// pages' LiveRefresh. It is open while something listens and the tab is visible.

/** What listeners hear: a change, or `open` when the stream (re)opened: anything may have changed while it was down. */
export type FleetMessage = { kind: "change"; change: FleetChange } | { kind: "open" };

type Listener = (message: FleetMessage) => void;
export type FleetConnection = "connecting" | "live" | "down";

const listeners = new Set<Listener>();
const watchers = new Set<() => void>();
let source: EventSource | undefined;
let connection: FleetConnection = "connecting";

function setConnection(next: FleetConnection) {
  if (connection === next) return;
  connection = next;
  for (const w of watchers) w();
}

function open() {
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

function close() {
  source?.close();
  source = undefined;
  connection = "connecting";
}

function onVisibility() {
  if (listeners.size === 0) return;
  if (document.visibilityState === "visible") open();
  else close();
}

function subscribe(listener: Listener): () => void {
  if (listeners.size === 0) document.addEventListener("visibilitychange", onVisibility);
  listeners.add(listener);
  if (document.visibilityState === "visible") open();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      document.removeEventListener("visibilitychange", onVisibility);
      close();
    }
  };
}

/** Calls `onMessage` for every message of the fleet stream while the component is mounted. */
export function useFleetStream(onMessage: Listener): void {
  const latest = useRef(onMessage);
  useEffect(() => {
    latest.current = onMessage;
  });
  useEffect(() => subscribe((m) => latest.current(m)), []);
}

/** Whether the stream is up: a page says it is stale when it is not. */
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
