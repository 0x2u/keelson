"use client";

import { useState } from "react";
import { useFleetConnection } from "@/components/shell/fleet-stream";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { liveIndicator } from "@/lib/inbox-core";
import { cn } from "@/lib/utils";

const DOT = { live: "bg-success", quiet: "bg-muted-foreground/50", stale: "animate-pulse bg-warning" } as const;

/**
 * The one quiet sign that what the pages show is current: a dot and a word, with the detail in a tooltip. It replaces the
 * "Updated just now" every page used to carry; the pages refresh themselves (components/LiveRefresh.tsx).
 */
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
    <Tooltip>
      <TooltipTrigger asChild>
        <span role="status" tabIndex={0} data-testid="live-indicator" data-state={view.tone} className="ml-auto flex shrink-0 items-center gap-1.5 rounded-sm px-1 text-xs text-muted-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
          <span aria-hidden className={cn("size-1.5 rounded-full", DOT[view.tone])} />
          <span className={cn("hidden md:inline", view.tone === "stale" && "font-medium text-warning-text")}>{view.label}</span>
          <span className="sr-only md:hidden">{view.label}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom">{view.tooltip}</TooltipContent>
    </Tooltip>
  );
}
