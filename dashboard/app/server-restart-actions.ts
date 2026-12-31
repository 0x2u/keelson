"use server";

import type { ServerRestart } from "@/contract/types";
import { agentFor } from "@/lib/agent";
import { AgentError } from "@/lib/agent-core";
import { record } from "@/lib/auth/record";
import { refusal, type ActionOutcome } from "@/lib/ops/outcome";
import { getCredentials } from "@/lib/servers";
import { requireSession } from "@/lib/session";
import { stepUpError } from "@/lib/step-up";
import * as stepUp from "@/lib/step-up-core";

// The restart of a server, on its System tab. The agent keeps the plan and carries it out: the dashboard only hands it over,
// so it happens even when the dashboard is away (it may run on that very server).

const POLL_TIMEOUT_MS = 4000;

const GONE = "This server is not in the dashboard any more.";
const READ_ONLY = "This server is read-only here: the dashboard has no deploy secret for it.";

function failed(err: unknown): ActionOutcome<never> {
  if (err instanceof AgentError) return refusal(err.message, err.status === 409 ? "conflict" : "unavailable");
  return refusal("The agent does not answer.", "unavailable");
}

/** Plans a restart at `at` (an ISO date), or now when it is null, in place of the one that was planned. */
export async function planRestartAction(serverId: string, plan: { at: string | null; skipBackups: boolean }): Promise<ActionOutcome<ServerRestart>> {
  await requireSession();
  const server = getCredentials(serverId);
  if (!server) return refusal(GONE, "not_found");
  const locked = await stepUpError(stepUp.restartServer(server.name), `restarting ${server.name}`);
  if (locked) return refusal(locked);
  if (!server.deploySecret) return refusal(READ_ONLY);
  try {
    const restart = await agentFor(server).send("PUT /v2/server/restart", { body: { ...(plan.at === null ? {} : { at: plan.at }), skip_backups: plan.skipBackups } });
    await record("server_restart_planned", `${server.name}, ${plan.at ?? "now"}`);
    return { ok: true, value: restart };
  } catch (err) {
    return failed(err);
  }
}

/** Calls off the restart that is planned or being prepared. */
export async function cancelRestartAction(serverId: string): Promise<ActionOutcome<ServerRestart>> {
  await requireSession();
  const server = getCredentials(serverId);
  if (!server) return refusal(GONE, "not_found");
  if (!server.deploySecret) return refusal(READ_ONLY);
  try {
    const restart = await agentFor(server).send("DELETE /v2/server/restart", {});
    await record("server_restart_cancelled", server.name);
    return { ok: true, value: restart };
  } catch (err) {
    return failed(err);
  }
}

/** One look at where it stands; null when the agent does not answer, which is what a server that restarts does. */
export async function restartProgressAction(serverId: string): Promise<ServerRestart | null> {
  await requireSession({ role: "read" });
  const server = getCredentials(serverId);
  if (!server) return null;
  try {
    return await agentFor(server).get("GET /v2/server/restart", { fresh: true, timeoutMs: POLL_TIMEOUT_MS });
  } catch {
    return null;
  }
}
