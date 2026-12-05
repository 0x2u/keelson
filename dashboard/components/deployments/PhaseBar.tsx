"use client";

import { useEffect, useState } from "react";
import { phaseProgress, seconds, type PhaseView } from "@/lib/rollout-view-core";
import type { Tone } from "@/lib/status-core";
import { cn } from "@/lib/utils";

const FILL: Record<Tone, string> = {
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-danger",
  info: "bg-info",
  muted: "bg-neutral",
};

/**
 * How far a timed part of a roll out is (a canary step, the drain, the soak): elapsed over its duration. While it runs the
 * bar follows the browser's clock every second from the time the agent recorded it started; the page reads the record again
 * when the agent says it moved.
 */
export function PhaseBar({ phase }: { phase: Pick<PhaseView, "label" | "startedAt" | "finishedAt" | "durationSeconds" | "live" | "view"> }) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    if (!phase.live) return;
    let id: ReturnType<typeof setTimeout>;
    const tick = () => {
      setNow(Date.now());
      id = setTimeout(tick, 1_000);
    };
    tick();
    return () => clearTimeout(id);
  }, [phase.live]);
  // Until the browser's clock is read (and for a part that does not run), the bar is where the record left it.
  const { elapsed, fraction } = phaseProgress(phase, phase.live && now !== null ? now : Date.parse(phase.finishedAt ?? phase.startedAt ?? "0"));
  return (
    <div className="flex items-center gap-3">
      <div
        role="progressbar"
        aria-label={phase.label}
        aria-valuemin={0}
        aria-valuemax={phase.durationSeconds}
        aria-valuenow={Math.round(elapsed)}
        className="relative h-1.5 flex-1 overflow-hidden rounded-full bg-raised shadow-[inset_0_0_0_1px_var(--line)]"
      >
        <div className={cn("absolute inset-y-0 left-0 rounded-full transition-[width] duration-700 ease-linear", FILL[phase.view.tone])} style={{ width: `${Math.round(fraction * 100)}%` }} />
      </div>
      <span className="w-24 shrink-0 text-right font-mono text-xs text-muted tabular" suppressHydrationWarning>
        {phase.startedAt ? `${seconds(elapsed)} / ${seconds(phase.durationSeconds)}` : seconds(phase.durationSeconds)}
      </span>
    </div>
  );
}
