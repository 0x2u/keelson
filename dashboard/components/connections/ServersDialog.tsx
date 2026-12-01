"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { reportOutcome } from "@/components/connections/report";
import { assignConnectionAction, pushConnectionAction, unassignConnectionAction } from "@/app/connections-actions";
import { ServerStateBadge } from "@/components/connections/ServerStateBadge";
import { CheckboxField } from "@/components/forms/fields";
import { Notice } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { StepUpAction } from "@/components/unlock";
import { connectionRef, usersOn, type AssignableServer, type ConnectionRow } from "@/lib/connections-core";
import type { ActionFailure } from "@/lib/ops/outcome";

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
  const stateOf = (id: string) => row.servers.find((s) => s.id === id)?.state;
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
      setFailure({ ok: false, error: "The request failed before the dashboard answered. Check the connection and try again.", code: "unreachable", issues: [] });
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
      setFailure({ ok: false, error: "The request failed before the dashboard answered. Check the connection and try again.", code: "unreachable", issues: [] });
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Servers for {ref}</DialogTitle>
          <DialogDescription>The servers that hold this connection: its settings in their file and its secrets, sent signed and kept write-only.</DialogDescription>
        </DialogHeader>
        {failure && (
          <Notice title="Not changed" action={<StepUpAction error={failure.error} />}>
            {failure.error}
            {failure.code === "unreachable" && remove.length > 0 && (
              <>
                {" "}
                <Button type="button" variant="link" size="sm" className="h-auto p-0" disabled={pending} onClick={() => void run(true)}>
                  Remove it anyway and leave what those servers hold
                </Button>
              </>
            )}
          </Notice>
        )}
        <div className="grid gap-3">
          {servers.length === 0 && <p className="text-sm text-muted-foreground">No server can hold a connection yet.</p>}
          {servers.map((s) => {
            const state = stateOf(s.id);
            const users = usersOn(row.usedBy, s.id);
            return (
              <div key={s.id} className="flex flex-wrap items-center justify-between gap-2">
                <CheckboxField
                  id={`${base}-${s.id}`}
                  label={s.name}
                  help={users.length > 0 ? `Used here by ${users.length === 1 ? "1 thing" : `${users.length} things`}: it cannot be taken off.` : s.reachable ? undefined : "Does not answer now."}
                  checked={chosen.includes(s.id)}
                  onChange={(on) => setChosen(on ? [...chosen, s.id] : chosen.filter((id) => id !== s.id))}
                />
                {state && <ServerStateBadge name={s.name} state={state} />}
              </div>
            );
          })}
        </div>
        <DialogFooter>
          {behind && add.length === 0 && remove.length === 0 && (
            <Button type="button" variant="outline" disabled={pending} onClick={() => void pushAgain()}>
              Push to servers that are behind
            </Button>
          )}
          <Button type="button" variant="outline" disabled={pending} onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" disabled={pending || (add.length === 0 && remove.length === 0)} onClick={() => void run()}>
            {pending ? "Applying…" : "Apply"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
