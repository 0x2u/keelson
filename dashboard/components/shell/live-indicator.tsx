"use client";

import { useState } from "react";
import { useFleetConnection } from "@/components/kit/live";
import { StatusDot } from "@/components/ui/badge";
import { Tooltip } from "@/components/ui/overlay";
import { liveIndicator } from "@/lib/inbox-core";
import type { Tone } from "@/lib/status-core";
import { cn } from "@/lib/utils";

const LIVE_DOT = { live: "success", quiet: "muted", stale: "warning" } as const satisfies Record<string, Tone>;

/** Whether the pages follow the servers: a dot, its word when they stopped, the detail on hover. */
export function LiveIndicator() {
  const connection = useFleetConnection();
  const [history, setHistory] = useState({ seen: connection, wasLive: connection === "live", since: null as number | null });
  if (history.seen !== connection) {
    // eslint-disable-next-line react-hooks/purity -- the moment the connection changed
    const at = Date.now();
    setHistory({ seen: connection, wasLive: history.wasLive || connection === "live", since: connection === "live" ? null : (history.since ?? at) });
  }
  const view = liveIndicator(connection, history.wasLive, history.since);
  return (
    <Tooltip content={view.tooltip} side="bottom">
      <span
        role="status"
        tabIndex={0}
        data-testid="live-indicator"
        data-state={view.tone}
        className={cn("flex h-6 shrink-0 items-center gap-1.5 rounded-full text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-accent", view.tone === "stale" ? "bg-warning-soft px-2 text-warning-text" : "px-1.5 text-muted")}
      >
        <StatusDot tone={LIVE_DOT[view.tone]} live={view.tone === "live"} />
        <span className={cn(view.tone !== "stale" && "sr-only")}>{view.label}</span>
      </span>
    </Tooltip>
  );
}
