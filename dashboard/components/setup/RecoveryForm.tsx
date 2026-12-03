"use client";

import { DownloadIcon } from "lucide-react";
import { useActionState, useId, useState } from "react";
import { toast } from "sonner";
import { finishRecoveryAction, type RecoveryState } from "@/app/setup/actions";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/feedback";
import { Label } from "@/components/ui/form";
import { RECOVERY_FILE_NAME } from "@/lib/setup-core";
import { cn } from "@/lib/utils";

/**
 * The second setup step. With a generated key: the download of the recovery file, then the confirmation that unlocks Continue
 * (the dashboard also refuses to continue before the file was fetched). With a key from the environment there is nothing to
 * download, only the confirmation.
 */
export function RecoveryForm({ fromFile, downloaded }: { fromFile: boolean; downloaded: boolean }) {
  const [state, action, pending] = useActionState<RecoveryState, FormData>(finishRecoveryAction, {});
  const id = useId();
  const [fetched, setFetched] = useState(downloaded);
  const [downloading, setDownloading] = useState(false);
  const [saved, setSaved] = useState(false);
  const canConfirm = !fromFile || fetched;

  async function download() {
    setDownloading(true);
    try {
      const res = await fetch("/setup/recovery/file", { method: "POST" });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        toast.error("Could not download the recovery file", { description: body?.error ?? `The dashboard answered ${res.status}` });
        return;
      }
      const url = URL.createObjectURL(await res.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = RECOVERY_FILE_NAME;
      document.body.append(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setFetched(true);
      toast.success("Downloaded the recovery file");
    } catch {
      toast.error("Could not download the recovery file", { description: "The dashboard did not answer." });
    } finally {
      setDownloading(false);
    }
  }

  return (
    <div className="grid gap-5">
      {fromFile && (
        <div className="grid gap-3 rounded-xl bg-surface p-4 shadow-card">
          <div className="flex items-center gap-3">
            <div className="min-w-0">
              <p className="truncate font-mono text-[13px] text-fg">{RECOVERY_FILE_NAME}</p>
              <p className="text-xs text-muted" aria-live="polite">
                {fetched ? "Downloaded. Check that the file is where you expect it, then confirm below." : "The confirmation below unlocks once the file is downloaded."}
              </p>
            </div>
          </div>
          <Button type="button" variant={fetched ? "secondary" : "primary"} loading={downloading} onClick={() => void download()} className="w-full">
            <DownloadIcon />
            {fetched ? "Download it again" : `Download ${RECOVERY_FILE_NAME}`}
          </Button>
        </div>
      )}
      <form action={action} noValidate className="grid gap-4">
        {state.error && (
          <Callout tone="danger" title="Not yet">
            {state.error}
          </Callout>
        )}
        <div className={cn("flex items-start gap-3", !canConfirm && "opacity-60")}>
          {/* A native checkbox: the action reads `saved=on` from the form. */}
          <input
            id={id}
            name="saved"
            type="checkbox"
            checked={saved && canConfirm}
            disabled={!canConfirm}
            onChange={(event) => setSaved(event.target.checked)}
            className="mt-0.5 size-4 shrink-0 cursor-pointer rounded accent-[var(--accent)] disabled:cursor-not-allowed"
          />
          <Label htmlFor={id} className="leading-5 font-normal">
            {fromFile ? "I saved it" : "I know where my master key is kept"}
          </Label>
        </div>
        <Button type="submit" variant="primary" size="lg" loading={pending} disabled={!(saved && canConfirm)} className="w-full">
          Continue
        </Button>
      </form>
    </div>
  );
}
