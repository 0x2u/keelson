"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { rotatePasswordAction } from "@/app/database-actions";
import type { Ref } from "@/contract/types";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { GatedButton } from "@/components/GatedButton";
import { INLINE_LINK } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { refKey } from "@/lib/agent-core";
import { ICONS } from "@/lib/icons";
import { serviceHref } from "@/lib/nav-core";

/**
 * Changes the password of a managed database. Its reference is typed out first. The services that use it keep the old
 * password until they are redeployed: the answer lists them, each linking to its page.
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
      <GatedButton canDeploy={canDeploy} stepUp type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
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
          <DialogHeader>
            <DialogTitle>Password rotated</DialogTitle>
            <DialogDescription>
              {stale?.length === 0 ? "No service uses this database, so nothing needs to be redeployed." : "These services read the new password when they are redeployed. Until then they connect with the old one."}
            </DialogDescription>
          </DialogHeader>
          {stale !== null && stale.length > 0 && (
            <ul className="grid gap-1 text-sm">
              {stale.map((s) => (
                <li key={refKey(s)}>
                  <Link href={serviceHref(s)} className={INLINE_LINK}>
                    {refKey(s)}
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <DialogFooter>
            <Button type="button" onClick={() => setStale(null)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
