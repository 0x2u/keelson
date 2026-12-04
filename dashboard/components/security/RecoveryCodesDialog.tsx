"use client";

import { CopyIcon, DownloadIcon } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Callout } from "@/components/ui/feedback";
import { CheckboxField } from "@/components/ui/form";
import { toastCopy } from "@/lib/toast-core";

/** Saves a text as a file through the browser's download. */
export function downloadText(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/** Copies a value and says so in a toast (the browser may refuse). */
export async function copyWithToast(value: string, done: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(value);
    toast.success(done);
  } catch {
    toast.error(toastCopy.failed("copied", "to the clipboard"), { description: "The browser refused clipboard access" });
  }
}

/**
 * Shows recovery codes exactly once. It cannot be dismissed until the operator confirms they saved the codes, because
 * closing it loses them for good.
 */
export function RecoveryCodesDialog({ codes, onDone }: { codes: string[] | null; onDone: () => void }) {
  return (
    <Dialog open={codes !== null}>
      <DialogContent
        hideClose
        onEscapeKeyDown={(event) => event.preventDefault()}
        onPointerDownOutside={(event) => event.preventDefault()}
        onInteractOutside={(event) => event.preventDefault()}
      >
        {codes && <CodesBody codes={codes} onDone={onDone} />}
      </DialogContent>
    </Dialog>
  );
}

/** The codes, how to keep them, and the confirmation that closes. Exported for tests: use RecoveryCodesDialog. */
export function CodesBody({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const id = useId();
  const [saved, setSaved] = useState(false);
  const text = codes.join("\n");

  return (
    <>
      <DialogHeader
        title="Your recovery codes"
        description="If you lose your authenticator and passkeys, a recovery code is the only way to sign in. Each code works a single time, and any earlier codes no longer work."
      />
      <DialogBody className="grid gap-4">
        <Callout tone="warning" title="Shown once">
          Keep them somewhere apart from this device, a password manager for instance. After you close this window they are never displayed again.
        </Callout>
        <ol aria-label="Recovery codes" className="grid grid-cols-2 gap-2 rounded-xl bg-sunken p-3 shadow-[inset_0_0_0_1px_var(--line-strong)]">
          {codes.map((code, i) => (
            <li key={code} className="flex items-center gap-2 rounded-md bg-surface px-2.5 py-1.5 font-mono text-[13px] tracking-wide text-fg shadow-[inset_0_0_0_1px_var(--line)]">
              <span aria-hidden className="tabular w-4 text-right text-[11px] text-faint">
                {i + 1}
              </span>
              <span className="select-all">{code}</span>
            </li>
          ))}
        </ol>
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" onClick={() => void copyWithToast(text, toastCopy.copied("recovery codes"))}>
            <CopyIcon /> Copy all
          </Button>
          <Button type="button" size="sm" onClick={() => downloadText("keelson-recovery-codes.txt", `Keelson recovery codes\nEach code works once.\n\n${text}\n`)}>
            <DownloadIcon /> Download .txt
          </Button>
        </div>
        <CheckboxField id={`${id}-saved`} label="I saved these codes" checked={saved} onCheckedChange={(next) => setSaved(next === true)} />
      </DialogBody>
      <DialogFooter>
        <Button type="button" variant="primary" disabled={!saved} onClick={onDone}>
          Close
        </Button>
      </DialogFooter>
    </>
  );
}
