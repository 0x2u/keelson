"use client";

import { LockOpenIcon, TriangleAlertIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useId, useMemo, useState, useTransition, type ComponentProps, type ReactNode } from "react";
import { toast } from "sonner";
import { useCan } from "@/components/kit/access";
import { Button } from "@/components/ui/button";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogHeader, AlertDialogTrigger } from "@/components/ui/dialog";
import { Input, Label } from "@/components/ui/form";
import { Tooltip } from "@/components/ui/overlay";
import type { Role } from "@/lib/accounts-core";
import { confirmEnabled } from "@/lib/confirm-core";
import { gateOf, isStepUpError, READ_ONLY_REASON, UNLOCK_EVENT, type Gate } from "@/lib/gate-core";
import type { ActionOutcome } from "@/lib/ops/outcome";
import type { OutcomeToast } from "@/lib/toast-core";

// The patterns every action that changes something goes through:
// - gating: a read-only server disables the control with its reason; a locked session (step-up) leaves it enabled and the
//   refusal offers Unlock;
// - confirmation: ConfirmDialog, typed name for destructive work on a named thing;
// - running: useOpAction (pending, error, page refreshed when it worked);
// - outcome: a toast that links to what started (a deployment opens its page).

/** Opens the header's unlock dialog from anywhere. */
export function requestUnlock(): void {
  window.dispatchEvent(new Event(UNLOCK_EVENT));
}

/** Reports a failed action outside the surface that is open; a step-up refusal carries Unlock. */
export function toastActionError(title: string, message?: string): void {
  if (isStepUpError(message)) {
    toast.error(title, { description: message, action: { label: "Unlock", onClick: requestUnlock } });
    return;
  }
  toast.error(title, message === undefined ? undefined : { description: message });
}

/** Next to an inline error: Unlock when the error is a step-up refusal, nothing otherwise. */
export function StepUpAction({ error }: { error: string | undefined | null }) {
  if (!isStepUpError(error)) return null;
  return (
    <Button type="button" size="sm" onClick={requestUnlock}>
      <LockOpenIcon />
      Unlock
    </Button>
  );
}

/** An inline error of an action, with Unlock when it is a step-up refusal. */
export function ActionError({ error, id, className }: { error: string | null | undefined; id?: string; className?: string }) {
  if (!error) return null;
  return (
    <div className={className ?? "flex flex-wrap items-center gap-3"}>
      <p id={id} role="alert" className="flex min-w-0 items-start gap-2 text-[13px] font-medium text-danger-text [overflow-wrap:anywhere]">
        <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
        {error}
      </p>
      <StepUpAction error={error} />
    </div>
  );
}

/** A control that cannot be used, with its reason in a tooltip keyboard focus reaches (the wrapper takes the focus). */
export function DisabledWithReason({ reason, children, className }: { reason: string; children: ReactNode; className?: string }) {
  return (
    <Tooltip content={reason}>
      <span tabIndex={0} className={className ?? "inline-flex rounded-md outline-none focus-visible:ring-2 focus-visible:ring-accent"}>
        {children}
      </span>
    </Tooltip>
  );
}

export function useGate({ canDeploy, stepUp = false }: { canDeploy: boolean; stepUp?: boolean }): Gate {
  return useMemo(() => gateOf({ canDeploy, stepUp }), [canDeploy, stepUp]);
}

/**
 * The button of every action that changes a server: read-only server = disabled with "Read-only server", an account that may
 * not do it = no button. `needs` is the role of the action, admin unless said otherwise.
 */
export function GatedButton({ canDeploy, stepUp = false, needs = "admin", ...props }: ComponentProps<typeof Button> & { canDeploy: boolean; stepUp?: boolean; needs?: Role }) {
  const gate = useGate({ canDeploy, stepUp });
  if (!useCan(needs)) return null;
  if (gate.state === "read-only") {
    return (
      <DisabledWithReason reason={READ_ONLY_REASON}>
        <Button {...props} disabled aria-disabled data-gate="read-only" />
      </DisabledWithReason>
    );
  }
  return <Button {...props} data-gate={gate.state} />;
}

export interface ConfirmDialogProps {
  title: ReactNode;
  description: ReactNode;
  confirmLabel: string;
  destructive?: boolean;
  /** The exact name to type before the confirm button works. */
  typeToConfirm?: string;
  pending?: boolean;
  onConfirm: () => void;
  /** The error of the confirmed action, shown in the dialog (with Unlock for a step-up refusal). */
  error?: string | null;
  children?: ReactNode;
  /** What opens the dialog; omit when `open` is controlled. */
  trigger?: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

/**
 * The one confirmation. Destructive work on a named thing asks for the name typed; the rest confirms with one click.
 * While the action runs the dialog stays open, its button busy and Cancel off.
 */
export function ConfirmDialog({ trigger, open, onOpenChange, pending = false, ...rest }: ConfirmDialogProps) {
  const [inner, setInner] = useState(false);
  const controlled = open !== undefined;
  return (
    <AlertDialog
      open={controlled ? open : inner}
      onOpenChange={(next) => {
        if (pending) return;
        if (!controlled) setInner(next);
        onOpenChange?.(next);
      }}
    >
      {trigger !== undefined && <AlertDialogTrigger asChild>{trigger}</AlertDialogTrigger>}
      <AlertDialogContent>
        <ConfirmBody pending={pending} {...rest} />
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** The dialog's content; exported for tests, use ConfirmDialog. */
export function ConfirmBody({ title, description, confirmLabel, destructive, typeToConfirm, pending, onConfirm, error, children }: Omit<ConfirmDialogProps, "trigger" | "open" | "onOpenChange"> & { pending: boolean }) {
  const id = useId();
  const [typed, setTyped] = useState("");
  const enabled = confirmEnabled({ typed, required: typeToConfirm, pending });
  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (enabled) onConfirm();
      }}
    >
      <AlertDialogHeader title={title} description={description} tone={destructive ? "danger" : "default"} />
      {(children || typeToConfirm !== undefined || error) && (
        <div className="grid gap-4 px-6 pb-5">
          {children}
          {typeToConfirm !== undefined && (
            <div className="grid gap-2">
              <Label htmlFor={`${id}-name`}>
                Type <span className="font-mono font-semibold">{typeToConfirm}</span> to confirm
              </Label>
              <Input
                id={`${id}-name`}
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                disabled={pending}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? `${id}-error` : undefined}
              />
            </div>
          )}
          <ActionError error={error} id={`${id}-error`} />
        </div>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2 border-t px-6 py-3.5">
        <AlertDialogCancel asChild>
          <Button type="button" variant="ghost" disabled={pending}>
            {/* Beside "Cancel deployment", a "Cancel" could be either. */}
            {typeof confirmLabel === "string" && confirmLabel.startsWith("Cancel") ? "Keep it going" : "Cancel"}
          </Button>
        </AlertDialogCancel>
        <Button type="submit" variant={destructive ? "danger" : "primary"} loading={pending} disabled={!enabled}>
          {confirmLabel}
        </Button>
      </div>
    </form>
  );
}

/**
 * Runs a server action answering an ActionOutcome: `pending` while it runs, `error` (a sentence) when refused, the page
 * re-rendered when it worked. `onOk` gets the value (to toast or navigate).
 */
export function useOpAction() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [failure, setFailure] = useState<Extract<ActionOutcome<unknown>, { ok: false }> | null>(null);
  const run = useCallback(
    <T,>(call: () => Promise<ActionOutcome<T>>, onOk?: (value: T) => void): void => {
      setError(null);
      setFailure(null);
      start(async () => {
        const result = await call();
        if (!result.ok) {
          setError(result.error);
          setFailure(result);
          return;
        }
        onOk?.(result.value);
        router.refresh();
      });
    },
    [router],
  );
  const clear = useCallback(() => {
    setError(null);
    setFailure(null);
  }, []);
  return { pending, error, failure, run, clear };
}

/** Shows an outcome toast with its link (opened in the app, no reload). */
export function showOutcomeToast(spec: OutcomeToast, push: (href: string) => void): void {
  toast.success(spec.title, { description: spec.description, duration: spec.duration, action: { label: spec.action.label, onClick: () => push(spec.action.href) } });
}

const Stay = createContext(false);

/** Around a page that shows by itself what an action started (the console): nothing in it opens another page. */
export function StayHere({ children }: { children: ReactNode }) {
  return <Stay.Provider value>{children}</Stay.Provider>;
}

/** Shows the toast and opens what it links to: a deployment goes to its page at once, the toast stays to link back. Under `StayHere`, the toast alone. */
export function useOpenOutcome(): (spec: OutcomeToast) => void {
  const router = useRouter();
  const stay = useContext(Stay);
  return useCallback(
    (spec) => {
      showOutcomeToast(spec, (href) => router.push(href));
      if (!stay) router.push(spec.action.href);
    },
    [router, stay],
  );
}
