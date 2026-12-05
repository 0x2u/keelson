"use server";

import { audit } from "@/lib/auth/store";
import { checkConnectRequest, type ArrivedServer, type ConnectPayload } from "@/lib/connect-machine-core";
import { connectState, writeConnectRequest } from "@/lib/connect-machine";
import { createRelayCode } from "@/lib/relay";
import { listServers } from "@/lib/servers";
import { clientInfo, requireSession } from "@/lib/session";
import { stepUpError } from "@/lib/step-up";
import { servers } from "@/lib/step-up-core";

// "Use this machine as a server" (Add server, Overview). The dashboard makes the single-use code and writes a request file into the
// directory it shares with the host; the host's unit installs the agent there and has it connect with the code
// (lib/connect-machine-core.ts). The agent that results is a server like any other that connects out, so the action asks for
// the unlock the way adding a server does.

/** The address inside the code: the host builds the real one itself from its own settings and never reads this one. */
const HOST_ORIGIN = "http://127.0.0.1:3000";

export type ConnectThisMachineResult = { ok: true; requestedAt: number } | { ok: false; error: string };

export async function connectThisMachineAction(): Promise<ConnectThisMachineResult> {
  await requireSession();
  const locked = await stepUpError(servers("add"), "installing the agent on the machine that runs this dashboard");
  if (locked) return { ok: false, error: locked };
  const requestedAt = Date.now();
  const verdict = checkConnectRequest({ payload: connectState(requestedAt), now: requestedAt });
  if (!verdict.ok) return verdict;
  const { code } = createRelayCode(HOST_ORIGIN);
  try {
    writeConnectRequest(code, new Date(requestedAt));
  } catch {
    return { ok: false, error: "Could not write the request: the folder shared with the host is not writable. Run the install command of Keelson again, as root, on this machine." };
  }
  audit("connect_this_machine_requested", "", (await clientInfo()).ip);
  return { ok: true, requestedAt };
}

export interface ConnectMachineProgress {
  payload: ConnectPayload;
  /** The machine that connected since the run began, when it has. */
  server: ArrivedServer | null;
}

/**
 * What the host says about the run, and whether the machine has connected since `since` (a server that connects out was added after
 * it). Reads only: it makes no code and starts nothing.
 */
export async function connectMachineProgressAction(since: number): Promise<ConnectMachineProgress> {
  await requireSession();
  const from = Number.isFinite(since) ? since : Date.now();
  const arrived = listServers()
    .filter((s) => s.transport === "relay" && s.createdAt >= from)
    .sort((a, b) => b.createdAt - a.createdAt)[0];
  return { payload: connectState(), server: arrived ? { id: arrived.id, name: arrived.name, serves: arrived.serves } : null };
}
