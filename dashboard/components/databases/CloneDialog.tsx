"use client";

import { CopyIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { cloneDatabaseAction } from "@/app/database-actions";
import type { Ref } from "@/contract/types";
import { ConfirmDialog, DisabledWithReason, GatedButton, showOutcomeToast } from "@/components/kit/actions";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/form";
import { refKey } from "@/lib/agent-core";
import { stopText } from "@/lib/database-restore-core";
import { databaseRunToast, isFileEngine } from "@/lib/database-view-core";

const NO_SOURCE = "No other database of the same engine on this server to copy from";

/**
 * Replaces the data of this database with a copy of another one's, taken now. The target's reference is typed out first:
 * a clone is not undone, and it needs an unlocked session. `sources` are the other databases of the same engine on this
 * server; `stops` the services stopped while files are replaced.
 */
export function CloneDialog({ serverId, service, engine, stops, sources, canDeploy }: { serverId: string; service: Ref; engine: string; stops: readonly string[]; sources: { ref: Ref; label: string }[]; canDeploy: boolean }) {
  const router = useRouter();
  const field = useId();
  const target = refKey(service);
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState(sources[0]?.label ?? "");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function onOpenChange(next: boolean) {
    setOpen(next);
    setError(null);
    if (!next) setFrom(sources[0]?.label ?? "");
  }

  async function run() {
    const source = sources.find((s) => s.label === from);
    if (!source) return;
    setPending(true);
    setError(null);
    const result = await cloneDatabaseAction(serverId, service, { from: source.ref, confirm: target });
    setPending(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setOpen(false);
    showOutcomeToast(databaseRunToast(serverId, service, result.value.id, "clone"), (href) => router.push(href));
    router.refresh();
  }

  const label = (
    <>
      <CopyIcon />
      Clone from another database
    </>
  );

  return (
    <>
      {canDeploy && sources.length === 0 ? (
        <DisabledWithReason reason={NO_SOURCE}>
          <Button type="button" variant="danger-ghost" size="sm" disabled>
            {label}
          </Button>
        </DisabledWithReason>
      ) : (
        <GatedButton canDeploy={canDeploy} stepUp type="button" variant="danger-ghost" size="sm" onClick={() => onOpenChange(true)}>
          {label}
        </GatedButton>
      )}
      <ConfirmDialog
        open={open}
        onOpenChange={onOpenChange}
        title={`Replace ${target} with a copy?`}
        description={`The data of ${target} is replaced by a copy of the database you choose, taken now. What is in ${target} and not in the copy is lost. ${isFileEngine(engine) ? stopText(stops) : "Services connected to it see the change."}`}
        confirmLabel="Replace with a copy"
        destructive
        typeToConfirm={target}
        pending={pending}
        error={error}
        onConfirm={() => void run()}
      >
        <SelectField id={`${field}-from`} label="Copy from" value={from} onValueChange={setFrom} options={sources.map((s) => ({ value: s.label, label: <span className="font-mono text-[12.5px]">{s.label}</span> }))} placeholder="Choose a database" />
      </ConfirmDialog>
    </>
  );
}
