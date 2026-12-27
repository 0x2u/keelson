"use client";

import { FlaskConicalIcon } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { RestoreDialog } from "@/components/databases/RestoreDialog";
import { TestRestoreDialog } from "@/components/databases/TestRestoreDialog";
import { RunJobButton } from "@/components/jobs/RunJobButton";
import { GatedButton } from "@/components/kit/actions";
import { StatusText } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { RelativeTime } from "@/components/ui/time";
import { refKey } from "@/lib/agent-core";
import type { RunFacts, Unit } from "@/lib/console-core";
import { BACKUP_KINDS, type DatabaseFacts } from "@/lib/database-view-core";
import { formatBytes } from "@/lib/format";
import { restoreTestView, testProgress } from "@/lib/readiness-run-core";

// A database in the panel of the console: backed up, tested and restored from there, its last backups under the hand.

const SHOWN = 5;
/** The choice rests on it before anything is asked: going through the list reads no destination on the way. */
const REST_MS = 350;
const FOLLOW_MS = 8000;

export interface BackupsRead {
  facts?: DatabaseFacts;
  /** Nothing could be read. */
  error?: string;
  again: () => void;
}

/**
 * The backups of the unit, read when it is picked, when a backup of it ends, and while a test runs. Nothing for what is not a
 * database. What was read stays when it can no longer be: a dialog that is open is not taken away with its key half typed.
 */
export function useBackups(unit: Unit): BackupsRead {
  const [read, setRead] = useState<{ facts?: DatabaseFacts; error?: string }>({});
  const [turn, setTurn] = useState(0);
  const again = useCallback(() => setTurn((n) => n + 1), []);
  const url = unit.run?.kind === "backup" && unit.reachable ? `/api/servers/${encodeURIComponent(unit.serverId)}/services/${encodeURIComponent(refKey(unit.ref))}/backups` : null;
  const last = `${unit.run?.lastRun?.startedAt}:${unit.run?.lastRun?.status}`;
  useEffect(() => {
    if (url === null) return;
    const gone = new AbortController();
    const t = setTimeout(async () => {
      try {
        const res = await fetch(url, { cache: "no-store", signal: gone.signal });
        const body = (await res.json()) as DatabaseFacts | { error: string };
        if (gone.signal.aborted) return;
        if (!("info" in body)) setRead((was) => ({ ...was, error: body.error }));
        else setRead((was) => ({ facts: body.error !== undefined && was.facts ? { ...body, backups: was.facts.backups } : body }));
      } catch {
        if (!gone.signal.aborted) setRead((was) => ({ ...was, error: "The dashboard does not answer." }));
      }
    }, REST_MS);
    return () => {
      clearTimeout(t);
      gone.abort();
    };
  }, [url, last, turn]);

  // A test that the dialog no longer follows is followed here.
  const testing = read.facts?.lastTest !== undefined && testProgress(read.facts.lastTest).phase === "running";
  useEffect(() => {
    if (!testing) return;
    const t = setInterval(again, FOLLOW_MS);
    return () => clearInterval(t);
  }, [testing, again]);
  return { ...read, again };
}

/** Back up, test, restore. The last two keep their place while the backups are read. */
export function DatabaseKeys({ unit, run, read: { facts, error, again } }: { unit: Unit; run: RunFacts; read: BackupsRead }) {
  const waits = facts === undefined && error === undefined && unit.reachable;
  const some = facts !== undefined && facts.backups.length > 0;
  return (
    <div role="group" aria-label={`Controls of ${unit.ref.service}`} className="flex flex-wrap gap-2">
      <RunJobButton serverId={unit.serverId} service={unit.ref} kind="backup" blocked={run.blocked} canDeploy={unit.canDeploy} variant="primary" size="md" />
      {some && <TestRestoreDialog serverId={unit.serverId} service={unit.ref} engine={facts.info.engine} backups={facts.backups} canDeploy={unit.canDeploy} size="md" onSettled={again} />}
      {some && facts.restorable && <RestoreDialog serverId={unit.serverId} service={unit.ref} info={facts.info} backups={facts.backups} canDeploy={unit.canDeploy} size="md" />}
      {waits && (
        <>
          <GatedButton canDeploy={unit.canDeploy} type="button" disabled>
            <FlaskConicalIcon />
            Test restore
          </GatedButton>
          <GatedButton canDeploy={unit.canDeploy} type="button" disabled>
            <ICONS.backup />
            Restore
          </GatedButton>
        </>
      )}
    </div>
  );
}

/** How the last restore test ended, and why when it failed. */
export function LastTest({ facts }: { facts: DatabaseFacts }) {
  const test = facts.lastTest;
  if (!test) return <span className="text-muted">Never tested</span>;
  const progress = testProgress(test, facts.info.engine);
  return (
    <span className="grid gap-0.5">
      <span className="flex flex-wrap items-center gap-x-2">
        <StatusText view={restoreTestView(test)} />
        <RelativeTime at={test.started_at} className="text-muted" />
      </span>
      {progress.phase === "failed" && progress.error && <span className="line-clamp-4 text-xs leading-4 text-danger-text [overflow-wrap:anywhere]">{progress.error}</span>}
    </span>
  );
}

/** The last backups, each restorable. */
export function BackupLines({ unit, href, read: { facts, error, again } }: { unit: Unit; href: string; read: BackupsRead }) {
  const problem = error ?? facts?.error;
  if (!unit.reachable || (facts && !facts.info.backups)) return null;
  return (
    <section aria-label="Backups" className="shrink-0 border-b pt-3 pb-2" data-testid="panel-backups">
      <div className="flex items-baseline justify-between gap-3 px-4 text-[13px] leading-5">
        <h3 className="font-medium">Backups</h3>
        {facts && facts.backups.length > SHOWN && (
          <Link href={href} className="text-xs font-medium text-accent-text hover:underline hover:underline-offset-4">
            All {facts.backups.length}
          </Link>
        )}
      </div>
      {problem !== undefined && (
        <div className="flex items-start gap-3 px-4 py-2 text-[13px] leading-5">
          <p className="min-w-0 flex-1 text-danger-text [overflow-wrap:anywhere]">They could not be listed: {problem}</p>
          <Button size="xs" onClick={again}>
            Try again
          </Button>
        </div>
      )}
      {!facts ? (
        problem === undefined && (
        <div role="status" aria-label="Loading the backups" className="grid gap-3 px-4 py-2.5">
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-4 w-2/3" />
        </div>
        )
      ) : facts.backups.length === 0 ? (
        problem === undefined && <p className="px-4 py-2 text-[13px] text-muted">No backup yet: back it up now, or wait for the next one.</p>
      ) : (
        <ul className="mt-1">
          {facts.backups.slice(0, SHOWN).map((b) => (
            <li key={b.key} title={b.key} className="flex min-h-8 items-center gap-3 pr-2 pl-4 text-[13px] hover:bg-raised">
              <RelativeTime at={b.created_at} className="shrink-0" />
              <span className="shrink-0 text-muted tabular">{formatBytes(b.size_bytes)}</span>
              <span className="min-w-0 flex-1 truncate text-xs text-faint">{b.kind && BACKUP_KINDS[b.kind]}</span>
              {facts.restorable && <RestoreDialog serverId={unit.serverId} service={unit.ref} info={facts.info} backups={facts.backups} canDeploy={unit.canDeploy} initialBackup={b.key} size="xs" variant="ghost" />}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
