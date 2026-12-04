"use client";

import { LockIcon, LockOpenIcon } from "lucide-react";
import { useActionState, useEffect, useId, useState } from "react";
import { toast } from "sonner";
import { unlockAction, unlockStatusAction } from "@/app/step-up-actions";
import { ActionError } from "@/components/kit/actions";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogClose, DialogContent, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { TextField } from "@/components/ui/form";
import { Tooltip } from "@/components/ui/overlay";
import { UNLOCK_EVENT } from "@/lib/gate-core";
import type { UnlockResult } from "@/lib/step-up";
import { cn } from "@/lib/utils";

/**
 * The padlock of the header (KEELSON_STEP_UP=on). Sensitive changes (what a service runs, secrets, servers, a restore over
 * live data) need the password and the authenticator code again, then stay possible for ten minutes.
 */
export function UnlockButton({ authenticator }: { authenticator: boolean }) {
  const [until, setUntil] = useState<number | null>(null);
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    void unlockStatusAction().then((s) => setUntil(s.until));
  }, []);
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(UNLOCK_EVENT, show);
    return () => window.removeEventListener(UNLOCK_EVENT, show);
  }, []);
  useEffect(() => {
    if (until === null) return;
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, [until]);
  const unlocked = until !== null && until > now;
  const minutes = unlocked ? Math.max(1, Math.ceil((until - now) / 60_000)) : 0;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Tooltip content={unlocked ? `Sensitive changes are unlocked for ${minutes} more minute${minutes === 1 ? "" : "s"}` : "Unlock sensitive changes"}>
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label={unlocked ? `Unlocked, ${minutes} min` : "Unlock changes"}
          className={cn(
            "flex h-8 items-center gap-1.5 rounded-lg px-2 text-[13px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-accent",
            unlocked ? "bg-warning-soft text-warning-text" : "text-muted hover:bg-raised hover:text-fg",
          )}
        >
          {unlocked ? <LockOpenIcon className="size-4" aria-hidden /> : <LockIcon className="size-4" aria-hidden />}
          {unlocked && <span className="tabular hidden sm:inline">{minutes} min</span>}
        </button>
      </Tooltip>
      <DialogContent size="sm">
        <UnlockForm
          authenticator={authenticator}
          onDone={(next) => {
            setUntil(next);
            setNow(Date.now());
            setOpen(false);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

function UnlockForm({ authenticator, onDone }: { authenticator: boolean; onDone: (until: number) => void }) {
  const id = useId();
  const [state, action, pending] = useActionState<UnlockResult, FormData>(async (prev, form) => {
    const next = await unlockAction(prev, form);
    if (next.until) {
      toast.success("Sensitive changes unlocked for ten minutes");
      onDone(next.until);
    }
    return next;
  }, {});
  return (
    <form action={action} noValidate>
      <DialogHeader
        title="Unlock sensitive changes"
        description={`What a service runs, stored variables, servers and a restore over live data need your password${authenticator ? " and an authenticator code" : ""} again. They stay possible for ten minutes.`}
      />
      <DialogBody className="grid gap-4">
        <TextField id={`${id}-password`} name="password" label="Password" type="password" autoComplete="current-password" required autoFocus />
        {authenticator && <TextField id={`${id}-code`} name="code" label="Authenticator code" inputMode="numeric" autoComplete="one-time-code" placeholder="123456 or a recovery code" required mono />}
        <ActionError error={state.error} />
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="ghost">
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" variant="primary" loading={pending}>
          Unlock
        </Button>
      </DialogFooter>
    </form>
  );
}
