"use client";

import { useEffect, useRef, useState } from "react";
import { useFleetStream } from "@/components/shell/fleet-stream";
import { Coalescer } from "@/lib/live-refresh-core";
import type { ProjectDotStatus } from "@/lib/project-dot-core";
import type { ServerDotStatus } from "@/lib/server-dot-core";

export interface FleetHealth {
  /** By server id. */
  servers: Record<string, ServerDotStatus>;
  /** The projects the servers' services make up, with where the worst environment of each stands; empty until the first answer. */
  projects: ProjectDotStatus[];
}

const NONE: FleetHealth = { servers: {}, projects: [] };

/**
 * What the sidebar's dots show, per server and per project: the attention model's verdict (the same one the home page lists)
 * and the worst environment of each project. Read when the dashboard's stream says something changed (and when it opens), never
 * on a timer: the fleet cache is kept current by the agents' own streams. Empty (every dot grey) when the dashboard itself
 * cannot be reached: never a stale "online".
 */
export function useFleetHealth(): FleetHealth {
  const [health, setHealth] = useState<FleetHealth>(NONE);
  const coalescer = useRef<Coalescer | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function read() {
      try {
        const res = await fetch("/api/fleet/health", { cache: "no-store" });
        if (!res.ok) throw new Error(String(res.status));
        const body: { servers: ServerDotStatus[]; projects: ProjectDotStatus[] } = await res.json();
        if (!cancelled) setHealth({ servers: Object.fromEntries(body.servers.map((s) => [s.id, s])), projects: body.projects });
      } catch {
        if (!cancelled) setHealth(NONE);
      }
    }
    const c = new Coalescer(() => void read(), 150, 1_000);
    coalescer.current = c;
    // The first reading does not wait for the stream to say anything.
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
