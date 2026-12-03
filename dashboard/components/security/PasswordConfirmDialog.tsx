"use client";

import { useActionState, useId, useState, type ReactNode } from "react";
import { toast } from "sonner";
import type { SecurityState } from "@/app/auth-actions";
import { PasswordField } from "@/components/auth/forms";
import { StepUpAction } from "@/components/kit/actions";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTrigger } from "@/components/ui/dialog";

export interface PasswordConfirmDialogProps {
  title: string;
  /** What exactly changes, in plain words. */
  description: ReactNode;
  confirmLabel: string;
  destructive?: boolean;
  action: (prev: SecurityState, form: FormData) => Promise<SecurityState>;
  /** The button that opens the dialog. */
  trigger: ReactNode;
  onSuccess?: (state: SecurityState) => void;
  /** Toast shown on success. Defaults to the confirm label. */
  successMessage?: string;
}

/** Asks for the current password again before a change to how the account (or what it holds) is protected. */
export function PasswordConfirmDialog({ trigger, ...rest }: PasswordConfirmDialogProps) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent size="sm" className="max-w-md">
        {/* Mounted only while open: a closed dialog forgets what was typed and what was refused. */}
        {open && <PasswordForm {...rest} close={() => setOpen(false)} />}
      </DialogContent>
    </Dialog>
  );
}

function PasswordForm({ title, description, confirmLabel, destructive, action, onSuccess, successMessage, close }: Omit<PasswordConfirmDialogProps, "trigger"> & { close: () => void }) {
  const id = useId();
  const [password, setPassword] = useState("");
  const [missing, setMissing] = useState(false);
  const [state, formAction, pending] = useActionState<SecurityState, FormData>(async (prev, form) => {
    const next = await action(prev, form);
    if (next.ok) {
      toast.success(successMessage ?? confirmLabel);
      onSuccess?.(next);
      close();
    }
    return next;
  }, {});
  const error = missing && password === "" ? "Enter your password" : state.error;

  return (
    <form
      action={formAction}
      noValidate
      className="flex min-h-0 flex-col"
      onSubmit={(event) => {
        if (password === "") {
          event.preventDefault();
          setMissing(true);
        }
      }}
    >
      <DialogHeader title={title} description={description} />
      <DialogBody className="grid gap-3">
        <PasswordField
          id={`${id}-password`}
          name="password"
          label="Current password"
          error={error}
          value={password}
          onChange={(next) => {
            setPassword(next);
            setMissing(false);
          }}
          autoComplete="current-password"
          autoFocus
        />
        <StepUpAction error={state.error} />
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="ghost" disabled={pending}>
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" variant={destructive ? "danger" : "primary"} loading={pending}>
          {confirmLabel}
        </Button>
      </DialogFooter>
    </form>
  );
}
