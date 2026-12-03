import { StatusDot } from "@/components/ui/badge";
import { Tooltip } from "@/components/ui/overlay";
import { STATE_LABEL, type ServerState } from "@/lib/connections-core";
import type { Tone } from "@/lib/status-core";
import { cn } from "@/lib/utils";

const TONE: Record<ServerState, Tone> = { current: "success", stale: "warning", absent: "warning", unknown: "muted" };

const MEANING: Record<ServerState, string> = {
  current: "holds the secrets the dashboard pushed",
  stale: "holds other secrets than the dashboard's (rotated since, or written elsewhere): push again",
  absent: "holds no secret for it yet: push it",
  unknown: "does not answer, so nothing can be compared",
};

/** What one server holds of a connection, against what the dashboard pushed to it: the server's name and the state, the meaning on hover. */
export function ServerStateBadge({ name, state, className }: { name: string; state: ServerState; className?: string }) {
  return (
    <Tooltip content={`${name} ${MEANING[state]}`}>
      <span
        tabIndex={0}
        data-state={state}
        className={cn(
          "inline-flex h-6 max-w-full items-center gap-1.5 rounded-sm bg-raised pr-2.5 pl-2 text-xs whitespace-nowrap shadow-[inset_0_0_0_1px_var(--line)] outline-none focus-visible:ring-2 focus-visible:ring-accent",
          className,
        )}
      >
        <StatusDot tone={TONE[state]} className="size-1.5" />
        <span className={cn("truncate", state === "current" ? "text-fg" : state === "unknown" ? "text-muted" : "text-warning-text")}>
          {name}: {STATE_LABEL[state].toLowerCase()}
        </span>
      </span>
    </Tooltip>
  );
}
