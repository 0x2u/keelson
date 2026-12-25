"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { refusal, type ActionOutcome } from "@/lib/ops/outcome";
import { revokeAccess, revokedLines } from "@/lib/revoke-core";
import { finishServerRotation, rotateServer } from "@/lib/rotation";
import type { RotationOutcome } from "@/lib/rotation-core";
import { getServer, listServers } from "@/lib/servers";
import { clientInfo, currentSession, requireSession } from "@/lib/session";
import { stepUpError } from "@/lib/step-up";
import * as stepUp from "@/lib/step-up-core";

// After a suspected leak: "Revoke all access" on the Security page, and rotating a server's credentials (from there, one
// server after the other, or from its Settings tab).

export interface RevokeReport {
  lines: string[];
  /** The servers whose credentials can be rotated next. */
  servers: { id: string; name: string }[];
}

export async function revokeAllAccessAction(typed: string): Promise<ActionOutcome<RevokeReport>> {
  await requireSession();
  if (typed !== "revoke") return refusal('Type "revoke" to confirm.');
  const locked = await stepUpError(stepUp.revokeEverything(), "revoking all access");
  if (locked) return refusal(locked);
  const session = await currentSession();
  if (!session) return refusal("Your session has ended. Sign in again.");
  const revoked = revokeAccess(db(), { keepSessionId: session.id, origin: "from the Security page", ip: (await clientInfo()).ip });
  revalidatePath("/settings/security");
  return { ok: true, value: { lines: revokedLines(revoked), servers: listServers().map(({ id, name }) => ({ id, name })) } };
}

export async function rotateServerCredentialsAction(serverId: string): Promise<ActionOutcome<RotationOutcome>> {
  await requireSession();
  const server = getServer(serverId);
  if (!server) return refusal("This server is not in the dashboard any more.");
  const locked = await stepUpError(stepUp.rotateCredentials(server.name), `rotating the credentials of ${server.name}`);
  if (locked) return refusal(locked);
  const value = await rotateServer(serverId, (await clientInfo()).ip);
  revalidatePath(`/servers/${serverId}/settings`);
  return { ok: true, value };
}

/** Ends a rotation left open, without starting another one. */
export async function finishRotationAction(serverId: string): Promise<ActionOutcome<RotationOutcome>> {
  await requireSession();
  const server = getServer(serverId);
  if (!server) return refusal("This server is not in the dashboard any more.");
  const locked = await stepUpError(stepUp.rotateCredentials(server.name), `rotating the credentials of ${server.name}`);
  if (locked) return refusal(locked);
  const value = await finishServerRotation(serverId, (await clientInfo()).ip);
  revalidatePath(`/servers/${serverId}/settings`);
  return { ok: true, value };
}
