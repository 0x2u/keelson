"use client";

import { useEffect, useState } from "react";
import { agentUpdateProgressAction } from "@/app/agent-update-actions";
import { followRun, type AgentUpdateView, type Run } from "@/lib/agent-update-core";

/** Waits `ms`, or less when `signal` aborts. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true });
  });
}

/** Looks at one server's update until it settles: the one `run` names, then nothing. The loop ends when the component does. */
export function followServer(serverId: string, run: Run, onView: (view: AgentUpdateView) => void, signal?: AbortSignal): Promise<AgentUpdateView> {
  return followRun(run, { poll: () => agentUpdateProgressAction(serverId), now: Date.now, sleep: (ms) => sleep(ms, signal), onView, signal });
}

/** The run of one server being followed (or none), with what to say about it. `resume` is a run already going when the page opened. */
export function useAgentUpdateRun(serverId: string, resume: Run | null) {
  const [run, begin] = useState<Run | null>(resume);
  const [view, setView] = useState<AgentUpdateView | null>(null);

  useEffect(() => {
    if (run === null) return;
    const stop = new AbortController();
    void followServer(serverId, run, setView, stop.signal);
    return () => stop.abort();
  }, [run, serverId]);

  return {
    run,
    view,
    begin,
    clear: () => {
      begin(null);
      setView(null);
    },
  };
}
