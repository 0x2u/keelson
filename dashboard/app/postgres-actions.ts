"use server";

import type { MySQLStatus, PostgresStatus } from "@/contract/types";
import { databasesHref } from "@/lib/database-view-core";
import { runOp } from "@/lib/ops/action";
import { refusal, type ActionOutcome } from "@/lib/ops/outcome";
import { dropPreviousPostgres, revertPostgres, updateDatabaseServer, upgradePostgres } from "@/lib/ops/postgres";
import type { ManagedEngine } from "@/lib/postgres-view-core";
import { requireSession } from "@/lib/session";
import { stepUpError } from "@/lib/step-up";
import * as stepUp from "@/lib/step-up-core";

const after = (serverId: string) => ({ paths: [databasesHref(serverId)] });

/** Starts the managed PostgreSQL or MySQL on the latest release of the version it runs, on the same data. */
export async function updateDatabaseServerAction(serverId: string, engine: ManagedEngine): Promise<ActionOutcome<MySQLStatus | PostgresStatus>> {
  await requireSession();
  return runOp(serverId, (ctx) => updateDatabaseServer(ctx, engine), after(serverId));
}

/** Upgrades the managed PostgreSQL. A trial interrupts and changes nothing: no unlock. */
export async function upgradePostgresAction(serverId: string, version: number, tryOnly: boolean): Promise<ActionOutcome<PostgresStatus>> {
  await requireSession();
  if (!tryOnly) {
    const locked = await stepUpError(stepUp.postgresVersion(version), `upgrade PostgreSQL to ${version}`);
    if (locked) return refusal(locked);
  }
  return runOp(serverId, (ctx) => upgradePostgres(ctx, { version, tryOnly }), after(serverId));
}

/** Goes back to the data from before the last change of version. */
export async function revertPostgresAction(serverId: string, version: number): Promise<ActionOutcome<PostgresStatus>> {
  await requireSession();
  const locked = await stepUpError(stepUp.postgresVersion(version), `go back to PostgreSQL ${version}`);
  if (locked) return refusal(locked);
  return runOp(serverId, (ctx) => revertPostgres(ctx, { version }), after(serverId));
}

/** Deletes the data kept from before the last change of version. */
export async function dropPreviousPostgresAction(serverId: string): Promise<ActionOutcome<PostgresStatus>> {
  await requireSession();
  const locked = await stepUpError(stepUp.postgresPrevious(), "delete the data from before the upgrade of PostgreSQL");
  if (locked) return refusal(locked);
  return runOp(serverId, dropPreviousPostgres, after(serverId));
}
