"use server";

import type { ConfigOutcome, ValidateResult } from "@/contract/types";
import { agentFor } from "@/lib/agent";
import { AgentError } from "@/lib/agent-core";
import { serverHref } from "@/lib/nav-core";
import { runOp } from "@/lib/ops/action";
import { refusal, type ActionOutcome } from "@/lib/ops/outcome";
import { putServerConfig, restoreServerConfig, validateServerConfig } from "@/lib/ops/server-config";
import { getCredentials } from "@/lib/servers";
import { requireSession } from "@/lib/session";
import { stepUpError } from "@/lib/step-up";
import * as stepUp from "@/lib/step-up-core";

// The server's own file (server.yaml): the editor's check and save, and the history. Like a project's file, a whole document
// written by hand or an older version put back can change anything, so both need the unlock.

const refreshing = (serverId: string) => ({ refresh: [{ kind: "all" as const }], paths: [`${serverHref(serverId)}/config`, serverHref(serverId)] });

/** A dry run: the agent's verdict on the text, nothing is written. */
export async function validateServerConfigAction(serverId: string, content: string): Promise<ActionOutcome<ValidateResult>> {
  await requireSession();
  return runOp(serverId, (ctx) => validateServerConfig(ctx, { content }), { refresh: [] });
}

/** Saves the whole text of the file. `baseHash` is the hash the editor read: a file changed since is refused, not overwritten. */
export async function saveServerConfigAction(serverId: string, content: string, baseHash: string, comment?: string, force?: boolean): Promise<ActionOutcome<ConfigOutcome>> {
  await requireSession();
  const locked = await stepUpError(stepUp.rawDocument("editor"), "edit the server's file");
  if (locked) return refusal(locked);
  return runOp(serverId, (ctx) => putServerConfig(ctx, { content, baseHash, comment, force }), refreshing(serverId));
}

/** Puts an older version of the file back. */
export async function restoreServerConfigAction(serverId: string, version: number, baseHash: string, force?: boolean): Promise<ActionOutcome<ConfigOutcome>> {
  await requireSession();
  const locked = await stepUpError(stepUp.rawDocument("restore"), `restore version ${version} of the server's file`);
  if (locked) return refusal(locked);
  return runOp(serverId, (ctx) => restoreServerConfig(ctx, { version, baseHash, force }), refreshing(serverId));
}

export type VersionText = { ok: true; content: string } | { ok: false; error: string };

/** Reads the text of one stored version, for the diff a restore would make. */
export async function serverConfigVersionAction(serverId: string, version: number): Promise<VersionText> {
  await requireSession();
  const server = getCredentials(serverId);
  if (!server) return { ok: false, error: "Unknown server." };
  try {
    const v = await agentFor(server).get("GET /v2/server/config/versions/{id}", { params: { id: String(version) } });
    return { ok: true, content: v.content ?? "" };
  } catch (err) {
    if (err instanceof AgentError) return { ok: false, error: err.message };
    throw err;
  }
}
