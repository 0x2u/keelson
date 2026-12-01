"use client";

import { CopyIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { cloneDatabaseAction } from "@/app/database-actions";
import type { Ref } from "@/contract/types";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { SelectField } from "@/components/forms/fields";
import { GatedButton } from "@/components/GatedButton";
import { showOutcomeToast } from "@/components/outcome-toast";
import { refKey } from "@/lib/agent-core";
import { databaseRunToast } from "@/lib/database-view-core";

/**
 * Replaces the data of this database with a copy of another one's, dumped now. The target's reference is typed out first:
 * a clone is not undone. `sources` are the other databases of the same engine on this server.
 */
export function CloneDialog({ serverId, service, sources, canDeploy }: { serverId: string; service: Ref; sources: { ref: Ref; label: string }[]; canDeploy: boolean }) {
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

  return (
    <>
      <GatedButton canDeploy={canDeploy} stepUp type="button" variant="outline" size="sm" disabled={sources.length === 0} onClick={() => onOpenChange(true)}>
        <CopyIcon />
        Clone from another database
      </GatedButton>
      <ConfirmDialog
        open={open}
        onOpenChange={onOpenChange}
        title={`Replace ${target} with a copy?`}
        description={`The data of ${target} is replaced by a copy of the database you choose, dumped now. What is in ${target} and not in the copy is lost, and services connected to it see the change.`}
        confirmLabel="Replace with a copy"
        destructive
        typeToConfirm={target}
        pending={pending}
        error={error}
        onConfirm={() => void run()}
      >
        <SelectField id={`${field}-from`} label="Copy from" value={from} onChange={setFrom} options={sources.map((s) => ({ value: s.label, label: s.label }))} placeholder="Choose a database" />
      </ConfirmDialog>
    </>
  );
}
