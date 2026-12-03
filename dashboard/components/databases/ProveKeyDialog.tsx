"use client";

import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { verifyKeyAction } from "@/app/database-actions";
import type { Ref } from "@/contract/types";
import { AgeKeyField } from "@/components/databases/AgeKeyField";
import { ActionError, GatedButton } from "@/components/kit/actions";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Callout } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { refKey } from "@/lib/agent-core";
import { keyInput } from "@/lib/database-restore-core";
import { keyProofView, readinessToast, type KeyProofView } from "@/lib/readiness-run-core";

/**
 * Proves that the age secret key opens a backup of a database: the agent decrypts only enough of the newest scheduled backup
 * to authenticate it. The key lives in this component's state until the request is sent and is cleared at that moment,
 * whatever the answer; it is never stored.
 */
export function ProveKeyDialog({ serverId, service, canDeploy, label = "Prove the key", variant = "secondary" }: { serverId: string; service: Ref; canDeploy: boolean; label?: string; variant?: "secondary" | "ghost" }) {
  const router = useRouter();
  const base = useId();
  const name = refKey(service);
  const [open, setOpen] = useState(false);
  const [identity, setIdentity] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [answer, setAnswer] = useState<KeyProofView | null>(null);
  const [tried, setTried] = useState(false);
  const problem = keyInput(identity).problem;

  function onOpenChange(next: boolean) {
    if (pending) return;
    setOpen(next);
    setIdentity("");
    setError(null);
    setAnswer(null);
    setTried(false);
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTried(true);
    if (problem !== undefined || pending) return;
    const sent = identity;
    setIdentity("");
    setTried(false);
    setPending(true);
    setError(null);
    setAnswer(null);
    const out = await verifyKeyAction(serverId, service, { identity: sent });
    setPending(false);
    if (!out.ok) {
      setError(out.error);
      return;
    }
    const view = keyProofView(out.value);
    setAnswer(view);
    if (view.ok) {
      toast.success(readinessToast.keyProven(name));
      router.refresh();
    }
  }

  return (
    <>
      <GatedButton canDeploy={canDeploy} type="button" variant={variant} size="sm" aria-label={`${label} of ${name}`} onClick={() => setOpen(true)}>
        <ICONS.secret />
        {label}
      </GatedButton>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent>
          <form onSubmit={(e) => void onSubmit(e)} noValidate className="flex min-h-0 flex-1 flex-col">
            <DialogHeader
              title={`Prove the key of ${name}`}
              description="The agent decrypts the start of the newest scheduled backup with your key, in memory, to show that this key still opens it. The key is never stored or logged."
            />
            <DialogBody className="grid gap-5">
              {error !== null && (
                <Callout tone="danger" title="The key could not be checked">
                  <ActionError error={error} />
                </Callout>
              )}
              {answer !== null && (
                <Callout tone={answer.ok ? "success" : "warning"} title={answer.ok ? "The key works" : "The key does not open it"} role="status">
                  {answer.text}
                </Callout>
              )}
              {!answer?.ok && <AgeKeyField id={`${base}-identity`} value={identity} onChange={setIdentity} problem={problem} showError={tried} disabled={pending} what="backups" />}
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="ghost" disabled={pending} onClick={() => onOpenChange(false)}>
                {answer?.ok ? "Close" : "Cancel"}
              </Button>
              {!answer?.ok && (
                <Button type="submit" variant="primary" loading={pending}>
                  <ICONS.secret />
                  {answer ? "Check another key" : "Check the key"}
                </Button>
              )}
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
