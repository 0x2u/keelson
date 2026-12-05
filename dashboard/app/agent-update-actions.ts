"use server";

import { createReadStream } from "node:fs";
import { agentFor } from "@/lib/agent";
import { AgentError } from "@/lib/agent-core";
import { agentBinary, bundledAgentVersion } from "@/lib/agent-binaries";
import { currentlyBusy } from "@/lib/agent-busy";
import { parseAgentTarget } from "@/lib/agent-binaries-core";
import { readAgentUpdate } from "@/lib/agent-update";
import { refusal, updateOffer, type PollResult, type StartResult } from "@/lib/agent-update-core";
import { audit } from "@/lib/auth/store";
import { canRunServices } from "@/lib/machine-core";
import { getCredentials } from "@/lib/servers";
import { clientInfo, requireSession } from "@/lib/session";
import { stepUpError } from "@/lib/step-up";
import * as stepUp from "@/lib/step-up-core";

// "Update to vX" of a server's Update page, and "Update N servers" of the Servers page. The dashboard streams the agent it
// carries to the server; the host's updater installs it (lib/agent-update-core.ts). It replaces the program that holds root-equivalent
// access to the server, so it needs the unlock like the other dangerous actions.

/** Sending the binary: tens of megabytes, possibly down a relay. */
const UPLOAD_TIMEOUT_MS = 10 * 60 * 1000;
/** One look at a server's progress: a server that restarts does not answer, and the next look is two seconds later. */
const POLL_TIMEOUT_MS = 4000;

function describe(err: unknown): string {
  return err instanceof AgentError || err instanceof Error ? err.message : "unexpected error";
}

const refused = (error: string): StartResult => ({ ok: false, error, code: "refused" });

/**
 * Asks the agent of a server to replace itself with the one this dashboard carries. Refuses a downgrade, a server that cannot
 * update itself, and (unless `force`) a server that is running a deployment, a build or a backup: restarting the agent cancels
 * them. Answers once the agent accepted the binary; the update goes on on the server, and `agentUpdateProgressAction` follows it.
 */
export async function startAgentUpdateAction(serverId: string, opts: { force?: boolean } = {}): Promise<StartResult> {
  await requireSession();
  const carried = bundledAgentVersion();
  const server = getCredentials(serverId);
  if (!server) return refused("This server is not in the dashboard any more.");
  const locked = await stepUpError(stepUp.agentSelfUpdate(server.name, carried ?? "a newer version"), `updating the agent of ${server.name}`);
  if (locked) return refused(locked);
  if (!canRunServices(server)) return refused("A machine that does not serve traffic is updated on the machine itself.");
  if (!server.deploySecret) return refused("This server is read-only here: the dashboard has no deploy secret for it, and an update is a signed request.");
  if (carried === null) return refused("This dashboard carries no agent to send.");

  const agent = agentFor(server);
  const update = await readAgentUpdate(agent);
  let running: string;
  let platform: { os?: string; arch?: string };
  try {
    [running, platform] = await Promise.all([agent.get("GET /v2/info", {}).then((i) => i.version), agent.get("GET /v2/system", {})]);
  } catch (err) {
    return refused(`The agent does not answer: ${describe(err)}`);
  }
  const offer = updateOffer({ running, carried, update });
  const why = refusal(offer, carried);
  if (why !== null) return { ok: false, error: why, code: offer.kind === "legacy" ? "unavailable" : "refused" };
  const target = parseAgentTarget(platform.os ?? null, platform.arch ?? null);
  if (target === null || target.os !== "linux") return refused(`This server's platform (${[platform.os, platform.arch].filter(Boolean).join("/") || "unknown"}) has no agent this dashboard can install: it carries linux builds for amd64 and arm64.`);

  // Restarting the agent cancels a build or a backup and cuts a migration short (Prisma then refuses every later deployment
  // until it is resolved): wait for what is running, unless the operator says to go on.
  if (!opts.force) {
    const { busy } = await currentlyBusy(server);
    if (busy.length > 0) {
      return { ok: false, error: "The agent is busy: replacing it now would interrupt what it is running. Wait for it to finish, or update anyway.", code: "busy", busy };
    }
  }

  let binary;
  try {
    binary = agentBinary(target.arch, target.os);
  } catch (err) {
    return refused(describe(err));
  }
  const requestedAt = Date.now();
  try {
    await agent.updateAgent({ version: carried, sha256: binary.sha256 }, createReadStream(binary.path), AbortSignal.timeout(UPLOAD_TIMEOUT_MS));
  } catch (err) {
    if (err instanceof AgentError && err.status === 409) return { ok: false, error: err.message, code: "unavailable" };
    return refused(`The agent did not take the update: ${describe(err)}`);
  }
  audit("agent_update_requested", `${server.name}: ${running} -> ${carried}`, (await clientInfo()).ip);
  return { ok: true, version: carried, requestedAt, baseline: update?.started_at ?? null };
}

/**
 * One look at an update that goes on: what the server says about it and the version it runs, or nothing when it does not
 * answer (it restarts during the update). Reads only; starts nothing.
 */
export async function agentUpdateProgressAction(serverId: string): Promise<PollResult> {
  await requireSession();
  const server = getCredentials(serverId);
  if (!server) return { ok: false };
  const agent = agentFor(server);
  try {
    const [update, info] = await Promise.all([agent.get("GET /v2/server/update", { fresh: true, timeoutMs: POLL_TIMEOUT_MS }), agent.get("GET /v2/info", { fresh: true, timeoutMs: POLL_TIMEOUT_MS })]);
    return { ok: true, update, version: info.version };
  } catch {
    return { ok: false };
  }
}
