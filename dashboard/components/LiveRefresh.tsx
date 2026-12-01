"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { useFleetStream } from "@/components/shell/fleet-stream";
import { Coalescer, changeMatches, type RefreshFilter } from "@/lib/live-refresh-core";

/**
 * Keeps the page current and shows nothing: the dashboard's stream says what changed on the servers, and the page re-renders
 * its server components when it is about what the page shows (`servers`, `slices`; everything when absent). Whether the stream
 * is up is the top bar's one live indicator (components/shell/live-indicator.tsx). `generatedAt` and `className` are kept so
 * the pages that pass them still compile; they have nothing to draw.
 */
export function LiveRefresh({ servers, slices }: { generatedAt?: number; className?: string } & RefreshFilter) {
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
