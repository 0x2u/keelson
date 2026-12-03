"use client";

import { UploadIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { assignConnectionAction, pushConnectionAction, unassignConnectionAction } from "@/app/connections-actions";
import { ServerStateBadge } from "@/components/connections/ServerStateBadge";
import { reportOutcome } from "@/components/connections/report";
import { StepUpAction } from "@/components/kit/actions";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Callout } from "@/components/ui/feedback";
import { Checkbox, Label } from "@/components/ui/form";
import { connectionRef, usersOn, type AssignableServer, type ConnectionRow } from "@/lib/connections-core";
import type { ActionFailure } from "@/lib/ops/outcome";
import { cn } from "@/lib/utils";

const UNANSWERED: ActionFailure = { ok: false, error: "The request failed before the dashboard answered. Check the connection and try again.", code: "unreachable", issues: [] };

/**
 * Chooses the servers a connection is on. Ticking a server writes the connection into its file and sends it the secrets;
 * unticking takes it off, which the server refuses while a service, a channel or a backup destination there uses it (the
 * refusal names them). A server that holds an older copy is pushed again from here.
 */
export function ServersDialog({ row, servers, onClose }: { row: ConnectionRow; servers: AssignableServer[]; onClose: () => void }) {
  const router = useRouter();
  const base = useId();
  const [chosen, setChosen] = useState<string[]>(row.assigned);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<ActionFailure | null>(null);
  const ref = connectionRef(row.type, row.name);
  const add = chosen.filter((id) => !row.assigned.includes(id));
  const remove = row.assigned.filter((id) => !chosen.includes(id));
  const behind = row.servers.some((s) => s.state === "stale" || s.state === "absent");

  async function run(forgetUnreachable = false) {
    setPending(true);
    setFailure(null);
    try {
      // Taking off first: if a server refuses, nothing else has changed.
      if (remove.length > 0) {
        const r = await unassignConnectionAction({ type: row.type, name: row.name, servers: remove, ...(forgetUnreachable ? { forgetUnreachable: true } : {}) });
        if (!r.ok) return setFailure(r);
        reportOutcome(`Removed ${ref} from ${remove.length === 1 ? "a server" : `${remove.length} servers`}`, r.value);
      }
      if (add.length > 0) {
        const r = await assignConnectionAction({ type: row.type, name: row.name, servers: add });
        if (!r.ok) return setFailure(r);
        reportOutcome(`Assigned ${ref}`, r.value);
      }
      router.refresh();
      onClose();
    } catch {
      setFailure(UNANSWERED);
    } finally {
      setPending(false);
    }
  }

  async function pushAgain() {
    setPending(true);
    setFailure(null);
    try {
      const r = await pushConnectionAction({ type: row.type, name: row.name });
      if (!r.ok) return setFailure(r);
      reportOutcome(`Pushed ${ref}`, r.value);
      router.refresh();
      onClose();
    } catch {
      setFailure(UNANSWERED);
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent size="md">
        <DialogHeader
          title={<>Servers for <span className="font-mono">{ref}</span></>}
          description="The servers that hold this connection: its settings in their file and its secrets, sent signed and kept write-only."
        />
        <DialogBody className="grid gap-4">
          {failure && (
            <Callout tone="danger" title="Not changed" actions={<StepUpAction error={failure.error} />}>
              {failure.error}
              {failure.code === "unreachable" && remove.length > 0 && (
                <>
                  {" "}
                  <Button type="button" variant="link" size="sm" className="h-auto" disabled={pending} onClick={() => void run(true)}>
                    Remove it anyway and leave what those servers hold
                  </Button>
                </>
              )}
            </Callout>
          )}
          {servers.length === 0 ? (
            <p className="rounded-xl border border-dashed border-line-strong px-4 py-6 text-center text-[13px] text-muted">No server can hold a connection yet.</p>
          ) : (
            <ul className="divide-y overflow-hidden rounded-xl bg-sunken/50 shadow-[inset_0_0_0_1px_var(--line)]">
              {servers.map((s) => {
                const state = row.servers.find((x) => x.id === s.id)?.state;
                const users = usersOn(row.usedBy, s.id);
                const on = chosen.includes(s.id);
                const id = `${base}-${s.id}`;
                const hint = users.length > 0 ? `Used here by ${users.length === 1 ? "1 thing" : `${users.length} things`}: it cannot be taken off.` : s.reachable ? undefined : "Does not answer now.";
                return (
                  <li key={s.id} className={cn("flex flex-wrap items-center gap-3 px-4 py-3 transition-colors", on && "bg-accent-soft/40")}>
                    <Checkbox id={id} checked={on} onCheckedChange={(v) => setChosen(v === true ? [...chosen, s.id] : chosen.filter((x) => x !== s.id))} aria-describedby={hint ? `${id}-hint` : undefined} />
                    <div className="grid min-w-0 flex-1 gap-1">
                      <Label htmlFor={id}>{s.name}</Label>
                      {hint && (
                        <p id={`${id}-hint`} className="text-xs text-muted">
                          {hint}
                        </p>
                      )}
                    </div>
                    {state && <ServerStateBadge name={s.name} state={state} />}
                  </li>
                );
              })}
            </ul>
          )}
        </DialogBody>
        <DialogFooter className={behind && add.length === 0 && remove.length === 0 ? "justify-between" : undefined}>
          {behind && add.length === 0 && remove.length === 0 && (
            <Button type="button" disabled={pending} onClick={() => void pushAgain()}>
              <UploadIcon aria-hidden />
              Push to servers that are behind
            </Button>
          )}
          <div className="flex gap-2">
            <Button type="button" variant="ghost" disabled={pending} onClick={onClose}>
              Cancel
            </Button>
            <Button type="button" variant="primary" loading={pending} disabled={add.length === 0 && remove.length === 0} onClick={() => void run()}>
              {pending ? "Applying…" : "Apply"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
