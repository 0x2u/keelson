"use client";

import { FlaskConicalIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { restoreTestAction, restoreTestStatusAction } from "@/app/database-actions";
import type { Backup, Ref } from "@/contract/types";
import { AgeKeyField } from "@/components/databases/AgeKeyField";
import { ActionError, GatedButton } from "@/components/kit/actions";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Callout, Indeterminate } from "@/components/ui/feedback";
import { SelectField } from "@/components/ui/form";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { refKey } from "@/lib/agent-core";
import { backupLabel, defaultTestBackup, keyInput } from "@/lib/database-restore-core";
import { readinessToast, TEST_GIVE_UP_MS, TEST_POLL_MS, testProgress, VERDICT_RULE, VOLUME_VERDICT_RULE, type TestProgress } from "@/lib/readiness-run-core";

type Phase = { name: "idle" } | { name: "starting" } | { name: "running"; testId: string; since: number } | { name: "done"; progress: Exclude<TestProgress, { phase: "running" }> } | { name: "stalled" };

/** How the agent tests a backup of each engine, and what the dialog says while it does. */
const TEST_WORDING = {
  postgres: {
    description: "The agent restores the backup into a scratch database on the server, compares its row counts with the live database, and drops the scratch database.",
    running: "Restoring into a scratch database and counting rows…",
  },
  sqlite: { description: "The agent decrypts the backup, checks the copy and compares its row counts with the live file.", running: "Checking the copy and counting rows…" },
  volume: { description: "The agent decrypts the backup, reads the archive to its end and compares its number of files and their size with the volume.", running: "Reading the archive…" },
} as const;

/**
 * Tests that a backup restores: it shows, table by table (or, for a volume, files and size), what is in the backup and what
 * is there now, with the verdict. The age secret key lives in this component's state until the request is sent and is
 * cleared at that moment; it is never stored. No unlock is needed: nothing existing is touched.
 */
export function TestRestoreDialog({ serverId, service, engine, backups, canDeploy, label = "Test restore", variant = "secondary", size = "sm", onSettled }: { serverId: string; service: Ref; engine: string; backups: Backup[]; canDeploy: boolean; label?: string; variant?: "secondary" | "ghost"; size?: "sm" | "md"; /** A test ended, or goes on without the dialog: what shows the tests reads them again. */ onSettled?: () => void }) {
  const volume = engine === "volume";
  const wording = TEST_WORDING[engine === "sqlite" || engine === "volume" ? engine : "postgres"];
  const router = useRouter();
  const base = useId();
  const name = refKey(service);
  const [open, setOpen] = useState(false);
  const [backup, setBackup] = useState(() => defaultTestBackup(backups));
  const [identity, setIdentity] = useState("");
  const [phase, setPhase] = useState<Phase>({ name: "idle" });
  const [error, setError] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const started = useRef(false);
  const settled = useRef(onSettled);
  useEffect(() => {
    settled.current = onSettled;
  });
  const problem = keyInput(identity).problem;
  const busy = phase.name === "starting" || phase.name === "running";

  // Follow a running test until the agent says it is over, or until the dialog goes away.
  const testId = phase.name === "running" ? phase.testId : null;
  const since = phase.name === "running" ? phase.since : 0;
  useEffect(() => {
    if (testId === null) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function poll() {
      const out = await restoreTestStatusAction(serverId, service, testId as string);
      if (!live) return;
      if (!out.ok) {
        setPhase({ name: "idle" });
        setError(out.error);
        return;
      }
      const progress = testProgress(out.value, engine);
      if (progress.phase !== "running") {
        setPhase({ name: "done", progress });
        if (progress.phase === "passed") toast.success(readinessToast.restorePassed(name));
        else toast.error(readinessToast.restoreFailed(name));
        router.refresh();
        settled.current?.();
        return;
      }
      if (Date.now() - since > TEST_GIVE_UP_MS) {
        setPhase({ name: "stalled" });
        return;
      }
      timer = setTimeout(() => void poll(), TEST_POLL_MS);
    }
    timer = setTimeout(() => void poll(), TEST_POLL_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [testId, since, serverId, service, engine, name, router]);

  function onOpenChange(next: boolean) {
    setOpen(next);
    if (next) return;
    setIdentity("");
    setError(null);
    setTried(false);
    setBackup(defaultTestBackup(backups));
    setPhase({ name: "idle" });
    // The test goes on in the agent whatever the dialog does: the page shows how it ended.
    if (started.current) {
      router.refresh();
      settled.current?.();
    }
    started.current = false;
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTried(true);
    if (problem !== undefined || backup === "" || busy) return;
    const sent = identity;
    setIdentity("");
    setError(null);
    setPhase({ name: "starting" });
    const out = await restoreTestAction(serverId, service, { identity: sent, backup });
    if (!out.ok) {
      setPhase({ name: "idle" });
      setError(out.error);
      return;
    }
    started.current = true;
    setPhase({ name: "running", testId: out.value.test_id, since: Date.now() });
  }

  const result = phase.name === "done" ? phase.progress : null;
  const asking = result === null && phase.name !== "running" && phase.name !== "stalled";

  return (
    <>
      <GatedButton canDeploy={canDeploy} type="button" variant={variant} size={size} aria-label={`${label} of ${name}`} onClick={() => setOpen(true)}>
        <FlaskConicalIcon />
        {label}
      </GatedButton>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent size="lg">
          <form onSubmit={(e) => void onSubmit(e)} noValidate className="flex min-h-0 flex-1 flex-col">
            <DialogHeader
              title={`Test a restore of ${name}`}
              description={`${wording.description} Nothing existing is touched, and your key is never stored or logged.`}
            />
            <DialogBody className="grid gap-5">
              {error !== null && (
                <Callout tone="danger" title="The test did not run">
                  <ActionError error={error} />
                </Callout>
              )}

              {asking && (
                <>
                  <SelectField
                    id={`${base}-backup`}
                    label="Backup"
                    value={backup}
                    onValueChange={setBackup}
                    options={backups.map((b) => ({ value: b.key, label: backupLabel(b) }))}
                    placeholder="Choose a backup"
                    hint="The newest scheduled backup unless you choose another."
                    error={tried && backup === "" ? "Choose the backup to test." : undefined}
                  />
                  <AgeKeyField id={`${base}-identity`} value={identity} onChange={setIdentity} problem={problem} showError={tried} disabled={busy} />
                </>
              )}

              {(phase.name === "starting" || phase.name === "running") && (
                <div className="grid gap-3 rounded-xl bg-sunken px-4 py-4 shadow-[inset_0_0_0_1px_var(--line)]">
                  <p role="status" className="text-[13px] text-muted" data-testid="restore-test-running">
                    {phase.name === "starting" ? "Starting the test…" : wording.running}
                  </p>
                  <Indeterminate label="Restore test running" />
                </div>
              )}
              {phase.name === "stalled" && (
                <Callout tone="warning" title="The test is taking very long">
                  The agent has not finished it yet. Close this and look at the database again later: it records how the test ended.
                </Callout>
              )}

              {result !== null && (
                <div className="grid gap-4" data-testid="restore-test-result">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <StatusBadge view={result.phase === "passed" ? { tone: "success", label: "Passed" } : { tone: "danger", label: "Failed" }} />
                    <p className="text-sm font-medium text-fg">{result.headline}</p>
                  </div>
                  {result.phase === "failed" && result.error !== undefined && <p className="text-[13px] text-danger-text [overflow-wrap:anywhere]">{result.error}</p>}
                  {result.rows.length > 0 ? (
                    <div className="overflow-hidden rounded-xl bg-surface shadow-[inset_0_0_0_1px_var(--line)]">
                      <Table>
                        <THead>
                          <TR>
                            <TH>{volume ? "Measure" : "Table"}</TH>
                            <TH className="text-right">In the backup</TH>
                            <TH className="text-right">Now</TH>
                          </TR>
                        </THead>
                        <TBody>
                          {result.rows.map((r) => (
                            <TR key={r.table}>
                              <TD className="font-mono text-xs">{r.table}</TD>
                              <TD className="tabular text-right">{r.backup}</TD>
                              <TD className="tabular text-right">{r.live}</TD>
                            </TR>
                          ))}
                        </TBody>
                      </Table>
                    </div>
                  ) : (
                    <p className="text-[13px] text-muted">{volume ? "Nothing was counted." : "No table was counted."}</p>
                  )}
                  <p className="text-xs leading-5 text-muted">{volume ? VOLUME_VERDICT_RULE : VERDICT_RULE}</p>
                </div>
              )}
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
                {asking ? "Cancel" : "Close"}
              </Button>
              {asking && (
                <Button type="submit" variant="primary" loading={busy}>
                  <FlaskConicalIcon />
                  Start the test
                </Button>
              )}
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
