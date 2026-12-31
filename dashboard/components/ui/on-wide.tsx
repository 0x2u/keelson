"use client";

import { useSyncExternalStore, type ReactNode } from "react";

/** The `wide` breakpoint of app/globals.css. */
const WIDE = "(min-width: 112.5rem)";

function subscribe(changed: () => void) {
  const query = window.matchMedia(WIDE);
  query.addEventListener("change", changed);
  return () => query.removeEventListener("change", changed);
}

/** Mounts what costs something to keep open (a stream) only on a screen wide enough to show it: hiding it would still run it. */
export function OnWide({ children }: { children: ReactNode }) {
  return useSyncExternalStore(subscribe, () => window.matchMedia(WIDE).matches, () => false) && children;
}
