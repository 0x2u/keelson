"use client";

import { PlayIcon, RotateCwIcon, SquareIcon, XIcon, type LucideIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { serviceAction } from "@/app/service-actions";
import { ConfirmDialog, StepUpAction } from "@/components/kit/actions";
import { useCan } from "@/components/kit/access";
import { StatusDot } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { bulkTargets, type BulkAction, type Unit } from "@/lib/console-core";

export const BULK_ACTIONS: { id: BulkAction; label: string; done: string; doing: string; icon: LucideIcon; danger?: true }[] = [
  { id: "restart", label: "Restart", done: "Restarted", doing: "Restarting", icon: RotateCwIcon },
  { id: "start", label: "Start", done: "Started", doing: "Starting", icon: PlayIcon },
  { id: "stop", label: "Stop", done: "Stopped", doing: "Stopping", icon: SquareIcon, danger: true },
];

/** The action on what is picked that waits for a yes, or that one is under way. */
export type BulkAsk = BulkAction | "going" | null;

type Outcome = { state: "waiting" | "going" | "done" } | { state: "refused"; error: string };

/**
 * Several services at once: the same action on each that can take it, one after the other, so that a service that does not come
 * back stops nothing else and is named. What each one answered stays in the list.
 */
export function BulkPanel({ units, asking, onAsk, onRemove, onClear }: { units: readonly Unit[]; asking: BulkAsk; onAsk: (ask: BulkAsk) => void; onRemove: (key: string) => void; onClear: () => void }) {
  const router = useRouter();
  const may = useCan("deploy");
  const [run, setRun] = useState<{ action: BulkAction; outcomes: Record<string, Outcome> } | null>(null);
  const going = asking === "going";
  const asked = BULK_ACTIONS.find((a) => a.id === asking);
  const targets = asked ? bulkTargets(units, asked.id) : [];
  const names = targets.map((u) => `${u.ref.project}/${u.ref.service}${u.ref.env === "production" ? "" : ` (${u.ref.env})`}`);

  async function go(action: BulkAction, on: readonly Unit[]) {
    onAsk("going");
    setRun({ action, outcomes: Object.fromEntries(on.map((u) => [u.key, { state: "waiting" }])) });
    const say = (key: string, outcome: Outcome) => setRun((r) => r && { ...r, outcomes: { ...r.outcomes, [key]: outcome } });
    const refused: string[] = [];
    for (const u of on) {
      say(u.key, { state: "going" });
      const result = await serviceAction(u.serverId, u.ref, action).catch(() => ({ ok: false as const, error: "The dashboard did not answer." }));
      if (!result.ok) refused.push(u.ref.service);
      say(u.key, result.ok ? { state: "done" } : { state: "refused", error: result.error });
    }
    onAsk(null);
    // Said wherever one is by then: the choice may have been left before the last one answered.
    const done = `${BULK_ACTIONS.find((a) => a.id === action)?.done} ${on.length - refused.length} of ${on.length}`;
    if (refused.length > 0) toast.error(done, { description: `Refused: ${refused.join(", ")}.` });
    else toast.success(done);
    router.refresh();
  }

  const words = run && BULK_ACTIONS.find((a) => a.id === run.action);
  const refused = run ? Object.values(run.outcomes).find((o) => o.state === "refused") : undefined;
  return (
    <>
      <header className="flex shrink-0 items-center gap-2 border-b px-4 py-3">
        <h2 className="flex-1 text-base leading-6 font-semibold">{units.length} picked</h2>
        <Button size="xs" variant="ghost" onClick={onClear} disabled={going}>
          Clear
        </Button>
      </header>
      {may && (
        <div role="group" aria-label="Controls of the services picked" className="grid shrink-0 grid-cols-3 gap-2 border-b px-4 py-3">
          {BULK_ACTIONS.map((a) => {
            const n = bulkTargets(units, a.id).length;
            return (
              <Button key={a.id} variant={a.danger ? "danger-ghost" : "secondary"} disabled={n === 0 || going} onClick={() => onAsk(a.id)} data-action={`bulk-${a.id}`}>
                <a.icon /> {a.label} <span className="font-normal text-faint tabular">{n}</span>
              </Button>
            );
          })}
        </div>
      )}
      {refused?.state === "refused" && (
        <div className="border-b px-4 py-2 empty:hidden">
          <StepUpAction error={refused.error} />
        </div>
      )}
      <ul aria-label="Picked" aria-live="polite" className="min-h-0 flex-1 divide-y overflow-y-auto">
        {units.map((u) => {
          const o = run?.outcomes[u.key];
          return (
            <li key={u.key} className="flex items-center gap-2.5 py-1.5 pr-2 pl-4 text-[13px]">
              <StatusDot tone={o?.state === "going" ? "info" : o?.state === "refused" ? "danger" : u.view.tone} live={o?.state === "going"} label={u.view.label} />
              <span className="min-w-0 flex-1">
                <span className="block truncate">
                  <span className="text-muted">{u.ref.project} / </span>
                  {u.ref.service}
                  <span className="ml-2 text-xs text-faint">
                    {u.ref.env}, {u.serverName}
                  </span>
                </span>
                {o?.state === "refused" && <span className="block text-xs text-danger-text [overflow-wrap:anywhere]">{o.error}</span>}
              </span>
              {o && o.state !== "refused" && words && <span className="text-xs text-muted">{o.state === "done" ? words.done : o.state === "going" ? words.doing : "Waiting"}</span>}
              <Button size="icon-xs" variant="ghost" aria-label={`Leave out ${u.ref.service}`} onClick={() => onRemove(u.key)} disabled={going}>
                <XIcon />
              </Button>
            </li>
          );
        })}
      </ul>
      {asked && (
        <ConfirmDialog
          open
          onOpenChange={(next) => !next && onAsk(null)}
          title={`${asked.label} ${targets.length} service${targets.length === 1 ? "" : "s"}?`}
          description={asked.id === "stop" ? "They stop serving, one after the other: their routes answer 503 until they are started. Their data is kept." : asked.id === "restart" ? "One after the other, each is stopped and started again: it is unavailable for a few seconds." : "One after the other, each container is started."}
          confirmLabel={`${asked.label} ${targets.length}`}
          destructive={asked.danger}
          onConfirm={() => void go(asked.id, targets)}
        >
          <ul className="max-h-48 overflow-y-auto text-[13px] leading-6 text-muted">
            {names.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </ConfirmDialog>
      )}
    </>
  );
}
