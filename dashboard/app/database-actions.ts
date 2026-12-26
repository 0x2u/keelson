"use server";

import type { ExploreRows, ExploreRowsRequest, JobRun, KeyCheck, Ref, RestoreRequest, RestoreStarted, RestoreTest, RestoreTestStarted, RotatePasswordResult } from "@/contract/types";
import { refKey } from "@/lib/agent-core";
import { databaseHref, databasesHref } from "@/lib/database-view-core";
import { runOp } from "@/lib/ops/action";
import { backupDatabase, cloneDatabase, exploreRows, restoreDatabase, restoreTest, restoreTestStatus, rotatePassword, verifyKey } from "@/lib/ops/databases";
import { refusal, type ActionOutcome } from "@/lib/ops/outcome";
import { requireSession } from "@/lib/session";
import { stepUpError } from "@/lib/step-up";
import * as stepUp from "@/lib/step-up-core";

// The actions of a database's page. Each is one operation (lib/ops/databases.ts) over one signed request to the agent. The age
// secret key a restore, a test, a proof or a clone from a backup needs travels in the request only: it is never stored, audited,
// echoed or put in an error (the operation redacts it), and the dialogs clear it from their state when they send it.

const after = (serverId: string, ref: Ref) => ({ refresh: [{ kind: "project", project: ref.project } as const], paths: [databasesHref(serverId), databaseHref(serverId, ref)] });

/** Backs the database up now, to all its destinations. It makes a copy and changes nothing: no unlock. */
export async function backupDatabaseAction(serverId: string, ref: Ref): Promise<ActionOutcome<JobRun>> {
  await requireSession({ role: "deploy", project: ref.project });
  return runOp(serverId, (ctx) => backupDatabase(ctx, { ref }), after(serverId, ref));
}

/**
 * Restores a backup into a new database (nothing existing is touched: no unlock) or, with `overwrite`, over the live one,
 * which replaces its data and needs the unlock.
 */
export async function restoreDatabaseAction(serverId: string, ref: Ref, request: RestoreRequest): Promise<ActionOutcome<RestoreStarted>> {
  await requireSession();
  if (request.overwrite) {
    const locked = await stepUpError(stepUp.liveRestore(), `restore ${refKey(ref)} over the live database`);
    if (locked) return refusal(locked);
  }
  return runOp(serverId, (ctx) => restoreDatabase(ctx, { ref, backup: request.backup, identity: request.identity, target: request.target, overwrite: request.overwrite, confirm: request.confirm }), after(serverId, ref));
}

/** Starts a restore of a backup into a scratch database, compared with the live one and dropped: the test's id, which `restoreTestStatusAction` follows. */
export async function restoreTestAction(serverId: string, ref: Ref, request: { identity: string; backup?: string }): Promise<ActionOutcome<RestoreTestStarted>> {
  await requireSession();
  return runOp(serverId, (ctx) => restoreTest(ctx, { ref, identity: request.identity, backup: request.backup }), after(serverId, ref));
}

/** One restore test as the agent records it so far, for the dialog that follows it. */
export async function restoreTestStatusAction(serverId: string, ref: Ref, testId: string): Promise<ActionOutcome<RestoreTest>> {
  await requireSession();
  return runOp(serverId, (ctx) => restoreTestStatus(ctx, { ref, testId }), { refresh: [], paths: [] });
}

/** Whether the age secret key opens a backup of the database (the newest scheduled one unless `backup` names one). */
export async function verifyKeyAction(serverId: string, ref: Ref, request: { identity: string; backup?: string }): Promise<ActionOutcome<KeyCheck>> {
  await requireSession();
  return runOp(serverId, (ctx) => verifyKey(ctx, { ref, identity: request.identity, backup: request.backup }), after(serverId, ref));
}

/** Replaces the database's data with a copy of another's, after its reference is typed out. */
export async function cloneDatabaseAction(serverId: string, ref: Ref, request: { from: Ref; confirm: string; backup?: string; identity?: string }): Promise<ActionOutcome<JobRun>> {
  await requireSession();
  const locked = await stepUpError(stepUp.databaseClone(refKey(ref), refKey(request.from)), `clone ${refKey(request.from)} over ${refKey(ref)}`);
  if (locked) return refusal(locked);
  return runOp(serverId, (ctx) => cloneDatabase(ctx, { ref, ...request }), after(serverId, ref));
}

/** Changes the password of a managed database after its reference is typed out; the services that use it read the new one when they are redeployed. */
export async function rotatePasswordAction(serverId: string, ref: Ref, confirm: string): Promise<ActionOutcome<RotatePasswordResult>> {
  await requireSession();
  const locked = await stepUpError(stepUp.passwordRotation(refKey(ref)), `rotate the password of ${refKey(ref)}`);
  if (locked) return refusal(locked);
  return runOp(serverId, (ctx) => rotatePassword(ctx, { ref, confirm }), after(serverId, ref));
}

/** One page of a table of the database, read-only. Showing the columns that look like secrets needs the unlock. */
export async function exploreRowsAction(serverId: string, ref: Ref, request: ExploreRowsRequest): Promise<ActionOutcome<ExploreRows>> {
  await requireSession();
  if (request.reveal) {
    const locked = await stepUpError(stepUp.dataReveal(refKey(ref)), `reveal the hidden columns of ${refKey(ref)}`);
    if (locked) return refusal(locked);
  }
  return runOp(serverId, (ctx) => exploreRows(ctx, { ref, request }), { refresh: [], paths: [] });
}
