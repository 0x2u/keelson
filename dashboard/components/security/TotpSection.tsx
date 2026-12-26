"use client";

import { RefreshCwIcon, SmartphoneIcon } from "lucide-react";
import { useActionState, useId, useState, useTransition, type ReactNode } from "react";
import { toast } from "sonner";
import { confirmTotpAction, disableTotpAction, pendingTotpSetupAction, startTotpSetupAction, type SecurityState, type TotpSetup } from "@/app/auth-actions";
import { StepUpAction, toastActionError } from "@/components/kit/actions";
import { PasswordConfirmDialog } from "@/components/security/PasswordConfirmDialog";
import { RecoveryCodesDialog } from "@/components/security/RecoveryCodesDialog";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { CopyButton } from "@/components/ui/code";
import { Dialog, DialogBody, DialogClose, DialogContent, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { TextField } from "@/components/ui/form";
import { toastCopy } from "@/lib/toast-core";

const ON = { tone: "success", label: "On" } as const;
const OFF = { tone: "muted", label: "Not set up" } as const;

export function TotpSection({ enabled }: { enabled: boolean }) {
  const [setup, setSetup] = useState<TotpSetup | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [starting, startTransition] = useTransition();

  function begin() {
    startTransition(async () => {
      try {
        // A setup started earlier (another tab, a closed dialog) is picked up: its secret may already be in the app.
        const pending = await pendingTotpSetupAction();
        const next = pending ?? (await startTotpSetupAction());
        if ("error" in next) toastActionError("Could not start setup", next.error);
        else setSetup(next);
      } catch {
        toastActionError("Could not start setup", "Reload the page and try again.");
      }
    });
  }

  return (
    <Card data-factor="totp" data-state={enabled ? "on" : "off"}>
      <CardHeader
        title="Authenticator app"
        description="Signing in then needs a 6-digit code from an app such as 1Password, Aegis or Google Authenticator, on top of your password. The code changes every 30 seconds."
        actions={<StatusBadge view={enabled ? ON : OFF} />}
      />
      <CardBody className="flex flex-wrap items-center gap-3 border-t pt-4">
        {enabled ? (
          <>
            <p className="min-w-0 flex-1 text-[13px] text-muted">Every sign-in with the password asks for a code from your app.</p>
            <PasswordConfirmDialog
              title="Turn off the authenticator app"
              description="Signing in will no longer ask for a code from your authenticator app. If it is your only second factor, your password alone will protect this dashboard again. Your recovery codes stay on file."
              confirmLabel="Turn off authenticator"
              successMessage={toastCopy.done("removed", "authenticator app")}
              destructive
              action={disableTotpAction}
              trigger={
                <Button variant="danger-ghost" size="sm">
                  Turn off
                </Button>
              }
            />
          </>
        ) : (
          <>
            <p className="min-w-0 flex-1 text-[13px] text-muted">Scan a QR code with your app, then type the code it shows to confirm.</p>
            <Button variant="primary" size="sm" onClick={begin} loading={starting}>
              <SmartphoneIcon />
              Set up authenticator
            </Button>
          </>
        )}
      </CardBody>
      <Dialog open={setup !== null} onOpenChange={(open) => !open && setSetup(null)}>
        <DialogContent>
          {setup && (
            <EnrolForm
              setup={setup}
              onRestart={setSetup}
              onEnabled={(codes) => {
                setSetup(null);
                if (codes.length > 0) setRecoveryCodes(codes);
              }}
            />
          )}
        </DialogContent>
      </Dialog>
      <RecoveryCodesDialog codes={recoveryCodes} onDone={() => setRecoveryCodes(null)} />
    </Card>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <li className="grid gap-3">
      <p className="flex items-center gap-2.5 text-[13px] font-medium text-fg">
        <span aria-hidden className="tabular flex size-5 items-center justify-center rounded-full bg-raised text-[11px] font-medium text-muted shadow-[inset_0_0_0_1px_var(--line-strong)]">
          {n}
        </span>
        {title}
      </p>
      <div className="pl-7.5">{children}</div>
    </li>
  );
}

function EnrolForm({ setup, onRestart, onEnabled }: { setup: TotpSetup; onRestart: (setup: TotpSetup) => void; onEnabled: (codes: string[]) => void }) {
  const id = useId();
  const [code, setCode] = useState("");
  const [missing, setMissing] = useState(false);
  const [restarting, startTransition] = useTransition();
  const [restartError, setRestartError] = useState<string | null>(null);
  const [state, formAction, pending] = useActionState<SecurityState, FormData>(async (prev, form) => {
    const next = await confirmTotpAction(prev, form);
    if (next.ok) {
      toast.success(toastCopy.added("authenticator app"));
      onEnabled(next.recoveryCodes ?? []);
    }
    return next;
  }, {});
  const grouped = setup.secret.match(/.{1,4}/g)?.join(" ") ?? setup.secret;
  const error = (missing && code.trim() === "" ? "Enter the 6-digit code your app shows" : undefined) ?? state.error ?? restartError ?? undefined;

  function restart() {
    setRestartError(null);
    startTransition(async () => {
      try {
        const next = await startTotpSetupAction();
        if ("error" in next) {
          setRestartError(next.error);
          return;
        }
        onRestart(next);
        setCode("");
      } catch {
        setRestartError("Could not create a new secret. Reload the page and try again.");
      }
    });
  }

  return (
    <form
      action={formAction}
      noValidate
      className="flex min-h-0 flex-col"
      onSubmit={(event) => {
        if (code.trim() === "") {
          event.preventDefault();
          setMissing(true);
        }
      }}
    >
      <DialogHeader title="Set up the authenticator app" description="Two steps: add Keelson to your app, then prove it works with the code it shows." />
      <DialogBody>
        <ol className="grid gap-6">
          <Step n={1} title="Scan this QR code with your app">
            <div className="flex flex-col items-start gap-4 sm:flex-row sm:items-center">
              {/* A data URL: next/image adds nothing here. White background so it scans in dark mode. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={setup.qr} alt="QR code to add Keelson to your authenticator app" width={176} height={176} className="size-44 shrink-0 rounded-xl bg-white p-2 shadow-[0_0_0_1px_var(--line-strong)]" />
              <div className="grid min-w-0 gap-2">
                <p className="text-xs leading-5 text-muted">Cannot scan? Type this secret into your app instead.</p>
                <div className="flex min-w-0 items-center gap-1 rounded-lg bg-sunken py-1 pr-1 pl-3 shadow-[inset_0_0_0_1px_var(--line-strong)]">
                  <code className="min-w-0 flex-1 font-mono text-[12.5px] break-all text-fg select-all">{grouped}</code>
                  <CopyButton value={setup.secret} label="Copy secret" />
                </div>
                <Button type="button" variant="link" size="xs" className="justify-self-start" onClick={restart} loading={restarting} disabled={pending}>
                  <RefreshCwIcon /> Use a new secret
                </Button>
              </div>
            </div>
          </Step>
          <Step n={2} title="Enter the code it shows">
            <div className="grid gap-2">
              <TextField
                id={`${id}-code`}
                name="code"
                label="6-digit code"
                error={error}
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9 ]*"
                maxLength={7}
                value={code}
                onChange={(e) => {
                  setCode(e.target.value);
                  setMissing(false);
                }}
                mono
                inputClassName="h-11 max-w-48 text-center text-lg tracking-[0.3em]"
              />
              <StepUpAction error={state.error ?? restartError} />
            </div>
          </Step>
        </ol>
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="ghost">
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" variant="primary" loading={pending}>
          Verify and turn on
        </Button>
      </DialogFooter>
    </form>
  );
}
