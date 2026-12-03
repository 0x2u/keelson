"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { rotatePasswordAction } from "@/app/database-actions";
import type { Ref } from "@/contract/types";
import { RefName } from "@/components/jobs/run-text";
import { ConfirmDialog, GatedButton } from "@/components/kit/actions";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { ICONS } from "@/components/ui/icons";
import { TextLink } from "@/components/ui/page";
import { refKey } from "@/lib/agent-core";
import { serviceHref } from "@/lib/nav-core";

/**
 * Changes the password of a managed database. Its reference is typed out first, and it needs an unlocked session. The
 * services that use it keep the old password until they are redeployed: the answer lists them, each linking to its page.
 */
export function RotatePasswordDialog({ serverId, service, canDeploy }: { serverId: string; service: Ref; canDeploy: boolean }) {
  const router = useRouter();
  const target = refKey(service);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState<Ref[] | null>(null);

  async function run() {
    setPending(true);
    setError(null);
    const result = await rotatePasswordAction(serverId, service, target);
    setPending(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setOpen(false);
    setStale(result.value.stale);
    router.refresh();
  }

  return (
    <>
      <GatedButton canDeploy={canDeploy} stepUp type="button" variant="danger-ghost" size="sm" onClick={() => setOpen(true)}>
        <ICONS.secret />
        Rotate password
      </GatedButton>
      <ConfirmDialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          setError(null);
        }}
        title={`Rotate the password of ${target}?`}
        description="A new password is set on the database and stored for the services that use it. They keep connecting with the old one until they are redeployed."
        confirmLabel="Rotate the password"
        destructive
        typeToConfirm={target}
        pending={pending}
        error={error}
        onConfirm={() => void run()}
      />
      <Dialog open={stale !== null} onOpenChange={(next) => !next && setStale(null)}>
        <DialogContent>
          <DialogHeader
            title="Password rotated"
            description={stale?.length === 0 ? "No service uses this database, so nothing needs to be redeployed." : "These services read the new password when they are redeployed. Until then they connect with the old one."}
          />
          {stale !== null && stale.length > 0 && (
            <DialogBody>
              <ul className="divide-y overflow-hidden rounded-xl bg-surface shadow-[inset_0_0_0_1px_var(--line)]">
                {stale.map((s) => (
                  <li key={refKey(s)} className="flex items-center gap-3 px-4 py-2.5 text-[13px]">
                    <ICONS.service className="size-4 text-faint" aria-hidden />
                    <TextLink href={serviceHref(s)} aria-label={refKey(s)} className="min-w-0 font-medium">
                      <RefName value={s} />
                    </TextLink>
                  </li>
                ))}
              </ul>
            </DialogBody>
          )}
          <DialogFooter>
            <Button type="button" variant="primary" onClick={() => setStale(null)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
