"use client";

import { DatabaseIcon, TriangleAlertIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import { restoreDatabaseAction } from "@/app/database-actions";
import type { Backup, DatabaseInfo, Ref } from "@/contract/types";
import { AgeKeyField } from "@/components/databases/AgeKeyField";
import { ActionError, ConfirmDialog, GatedButton, showOutcomeToast } from "@/components/kit/actions";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Callout } from "@/components/ui/feedback";
import { ChoiceCards, SelectField, TextField } from "@/components/ui/form";
import { ICONS } from "@/components/ui/icons";
import { refKey } from "@/lib/agent-core";
import {
  backupLabel,
  defaultRestoreTarget,
  fileOverwriteConfirmation,
  filesLabel,
  fileRestoreRequest,
  OVERWRITE_HELP,
  overwriteConfirmation,
  restoreProblems,
  restoreRequest,
  stopText,
  type RestoreDraft,
} from "@/lib/database-restore-core";
import { databaseRunToast, isFileEngine } from "@/lib/database-view-core";

type Mode = "new" | "overwrite";

/**
 * Restores a backup into a new database, or over the live one after typing its name. A sqlite file or a volume is restored
 * over its files only, and is named by its reference. The age secret key lives in this component's state only while the
 * dialog is open: it is cleared once the request is sent, whatever the answer, and whenever the dialog closes.
 */
export function RestoreDialog({
  serverId,
  service,
  info,
  backups,
  canDeploy,
  initialBackup,
  size = "sm",
  variant = "secondary",
}: {
  serverId: string;
  service: Ref;
  info: DatabaseInfo;
  /** Newest first. */
  backups: Backup[];
  canDeploy: boolean;
  /** The backup selected when the dialog opens; the newest by default. */
  initialBackup?: string;
  size?: "sm" | "xs" | "md";
  variant?: "secondary" | "ghost";
}) {
  const router = useRouter();
  const base = useId();
  const name = refKey(service);
  const files = isFileEngine(info.engine);
  // What an overwrite is confirmed with: the name of a database on a server, or the reference of a database of files.
  const database = files ? name : (info.database ?? service.service);
  const what = files ? filesLabel(info) : database;
  const stops = info.services ?? [];
  const confirmation = files ? fileOverwriteConfirmation(what, stops) : overwriteConfirmation(database);
  const fresh = (): RestoreDraft => ({
    backup: initialBackup ?? backups[0]?.key ?? "",
    identity: "",
    target: defaultRestoreTarget(database),
    overwrite: files,
    confirm: "",
  });
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<RestoreDraft>(fresh);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [tried, setTried] = useState(false);

  // Overwriting asks for the database's name in the confirmation dialog, so the draft's own `confirm` is the name once it passes.
  const checked: RestoreDraft = { ...draft, confirm: draft.overwrite ? database : "" };
  const problems = restoreProblems(checked, database, backups);
  const ready = Object.keys(problems).length === 0;
  const set = <K extends keyof RestoreDraft>(key: K, value: RestoreDraft[K]) => setDraft((d) => ({ ...d, [key]: value }));
  const id = (field: string) => `${base}-${field}`;

  function onOpenChange(next: boolean) {
    if (pending) return;
    setOpen(next);
    setError(null);
    setTried(false);
    setDraft(fresh());
  }

  /** The form is complete (`confirm` is satisfied by the typed name of the confirmation dialog). */
  async function run() {
    if (!ready || pending) return;
    setPending(true);
    setError(null);
    const result = await restoreDatabaseAction(serverId, service, files ? fileRestoreRequest(checked, database) : restoreRequest(checked, database));
    setPending(false);
    // The key is spent: whatever the answer, it is not kept.
    set("identity", "");
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setConfirming(false);
    setOpen(false);
    setDraft(fresh());
    showOutcomeToast(databaseRunToast(serverId, service, result.value.run_id, "restore"), (href) => router.push(href));
    router.refresh();
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTried(true);
    if (!ready || pending) return;
    // Over live data the name is asked for first, in its own dialog; into a new database it goes straight out.
    if (draft.overwrite) {
      setError(null);
      setConfirming(true);
      return;
    }
    void run();
  }

  const mode: Mode = draft.overwrite ? "overwrite" : "new";

  return (
    <>
      <GatedButton canDeploy={canDeploy} type="button" variant={variant} size={size} aria-label={initialBackup ? `Restore ${initialBackup}` : `Restore ${name}`} onClick={() => setOpen(true)}>
        <ICONS.backup />
        Restore
      </GatedButton>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent size="lg">
          <form onSubmit={onSubmit} noValidate className="flex min-h-0 flex-1 flex-col">
            <DialogHeader
              title={`Restore ${name}`}
              description="The agent downloads the backup, decrypts it with your key in memory, and restores it. The key is never stored or logged."
            />
            <DialogBody className="grid gap-5">
              {error && !confirming && (
                <Callout tone="danger" title="The restore did not start">
                  <ActionError error={error} />
                </Callout>
              )}

              <SelectField
                id={id("backup")}
                label="Backup"
                value={draft.backup}
                onValueChange={(v) => set("backup", v)}
                options={backups.map((b) => ({ value: b.key, label: backupLabel(b) }))}
                placeholder="Choose a backup"
                error={tried ? problems.backup : undefined}
              />

              <AgeKeyField id={id("identity")} value={draft.identity} onChange={(v) => set("identity", v)} problem={problems.identity} showError={tried} />

              {!files && (
                <ChoiceCards<Mode>
                  label="Where to restore"
                  value={mode}
                  onChange={(m) => setDraft((d) => ({ ...d, overwrite: m === "overwrite", confirm: "" }))}
                  options={[
                    { value: "new", icon: <DatabaseIcon />, title: "Into a new database", description: "Created by the agent; it fails if the name exists, so nothing existing is touched." },
                    { value: "overwrite", icon: <TriangleAlertIcon />, title: <>Over the live database</>, description: <>Replaces what is in <span className="font-mono">{database}</span>, after a safety backup.</> },
                  ]}
                />
              )}

              {draft.overwrite ? (
                files ? (
                  <Callout tone="danger" title={`What is in ${what} now and not in the backup is lost`}>
                    {stopText(stops)} A safety backup is taken first. You are asked to type {name} before anything is sent.
                  </Callout>
                ) : (
                  <Callout tone="danger" title={`Everything in ${database} that is not in the backup is lost`}>
                    Services connected to it will see the change. You are asked to type its name before anything is sent. {OVERWRITE_HELP}
                  </Callout>
                )
              ) : (
                <TextField
                  id={id("target")}
                  label="Name of the new database"
                  hint="Letters, digits and _, not starting with a digit."
                  error={problems.target}
                  value={draft.target}
                  onChange={(e) => set("target", e.target.value)}
                  autoComplete="off"
                  mono
                />
              )}
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="ghost" disabled={pending} onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" variant={draft.overwrite ? "danger" : "primary"} loading={pending && !confirming}>
                <ICONS.backup />
                {draft.overwrite ? "Overwrite and restore…" : "Restore into a new database"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={confirming}
        onOpenChange={(next) => {
          if (next) setError(null);
          setConfirming(next);
        }}
        title={`Overwrite ${database}?`}
        description={confirmation}
        confirmLabel="Overwrite and restore"
        destructive
        typeToConfirm={database}
        pending={pending}
        error={error}
        onConfirm={() => void run()}
      />
    </>
  );
}
