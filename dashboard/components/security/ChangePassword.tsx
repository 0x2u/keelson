"use client";

import { useState, useTransition, type FormEvent } from "react";
import { toast } from "sonner";
import { changePasswordAction, type PasswordState } from "@/app/auth-actions";
import { PasswordField } from "@/components/auth/forms";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Dialog, DialogBody, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTrigger } from "@/components/ui/dialog";
import { passwordError } from "@/lib/accounts-core";
import { MIN_PASSWORD_LENGTH } from "@/lib/password-rules";

/** One's own password. The current one is asked for again, and every other session of the account ends. */
export function ChangePassword() {
  const [open, setOpen] = useState(false);
  return (
    <Card>
      <CardHeader
        title="Password"
        description="Changing it signs you out everywhere else."
        actions={
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>
              <Button size="sm">Change password</Button>
            </DialogTrigger>
            <DialogContent size="sm">{open && <Form close={() => setOpen(false)} />}</DialogContent>
          </Dialog>
        }
      />
    </Card>
  );
}

function Form({ close }: { close: () => void }) {
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [state, setState] = useState<PasswordState>({});
  const [pending, start] = useTransition();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const problems: PasswordState = { ...(current === "" ? { current: "Enter your password" } : {}), ...passwordError(password, confirm) };
    setState(problems);
    if (Object.keys(problems).length > 0) return;
    const form = new FormData();
    form.set("password", current);
    form.set("new", password);
    form.set("confirm", confirm);
    start(async () => {
      const next = await changePasswordAction(form);
      setState(next);
      if (!next.ok) return;
      toast.success("Password changed");
      close();
    });
  }
  return (
    <form onSubmit={submit} noValidate className="flex min-h-0 flex-col">
      <DialogHeader title="Change your password" />
      <DialogBody className="grid gap-5">
        <PasswordField id="current-password" name="password" label="Current password" error={state.current} value={current} onChange={setCurrent} autoComplete="current-password" autoFocus />
        <PasswordField id="new-password" name="new" label="New password" hint={`At least ${MIN_PASSWORD_LENGTH} characters`} error={state.password} value={password} onChange={setPassword} autoComplete="new-password" />
        <PasswordField id="confirm-password" name="confirm" label="Repeat the new password" error={state.confirm} value={confirm} onChange={setConfirm} autoComplete="new-password" />
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="ghost" disabled={pending}>
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" variant="primary" loading={pending}>
          Change password
        </Button>
      </DialogFooter>
    </form>
  );
}
