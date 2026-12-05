"use client";

import { useEffect, useState } from "react";
import { connectMachineProgressAction } from "@/app/connect-machine-actions";
import { sleep } from "@/components/servers/useAgentUpdateRun";
import { connectView, type ConnectRun, type ConnectView } from "@/lib/connect-machine-core";

const POLL_MS = 2000;
/** Answers lost one after the other before the page says so: the dashboard may restart for a moment, not for a minute. */
const LOST_MAX = 30;

/** Looks at the installation on this machine until it settles: the run `run` names, then nothing. The loop ends when the component does. */
export function followConnect(run: ConnectRun, onView: (view: ConnectView) => void, signal: AbortSignal): Promise<void> {
  return (async () => {
    let lost = 0;
    while (!signal.aborted) {
      try {
        const progress = await connectMachineProgressAction(run.requestedAt);
        lost = 0;
        const view = connectView({ requestedAt: run.requestedAt, now: Date.now(), status: progress.payload.status, server: progress.server });
        if (!signal.aborted) onView(view);
        if (!view.polling) return;
      } catch {
        lost += 1;
        if (lost >= LOST_MAX) {
          if (!signal.aborted) onView({ kind: "stalled", text: "The dashboard does not answer.", detail: "Reload the page: the installation goes on on this machine whatever this page shows.", polling: false });
          return;
        }
      }
      await sleep(POLL_MS, signal);
    }
  })();
}

/** The run being followed (or none), with what to say about it. `resume` is a run already going when the page opened. */
export function useConnectMachineRun(resume: ConnectRun | null) {
  const [run, begin] = useState<ConnectRun | null>(resume);
  const [view, setView] = useState<ConnectView | null>(null);

  useEffect(() => {
    if (run === null) return;
    const stop = new AbortController();
    void followConnect(run, setView, stop.signal);
    return () => stop.abort();
  }, [run]);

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
