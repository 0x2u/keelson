"use server";

import { revalidatePath } from "next/cache";
import type { ErrorReason, ProxyEnableResult } from "@/contract/types";
import { agentFor } from "@/lib/agent";
import { audit } from "@/lib/auth/store";
import { refreshServer } from "@/lib/fleet-cache";
import { canRunServices } from "@/lib/machine-core";
import { serverTabHref } from "@/lib/nav-core";
import { describeFailure, dnsTarget, noProxy } from "@/lib/proxy-enable-core";
import { readProxyStatus } from "@/lib/proxy-enable";
import { getCredentials } from "@/lib/servers";
import { clientInfo, requireSession } from "@/lib/session";
import { stepUpError } from "@/lib/step-up";
import * as stepUp from "@/lib/step-up-core";

// "Enable the proxy" of a server's Proxy tab: the agent starts the Caddy container it owns, writes platform.proxy in the
// server's file and waits until the proxy is in sync (lib/proxy-enable-core.ts). It starts a container that takes ports 80 and
// 443 and changes the server's file, so it needs the unlock like the other dangerous actions.

/** What enabling answers: what the agent did, with where a DNS record points, or why it did not (the agent's own sentence). */
export type EnableResult = { ok: true; result: ProxyEnableResult; dnsTarget: string | null } | { ok: false; error: string; reason?: ErrorReason };

const refused = (error: string): EnableResult => ({ ok: false, error });

/** Makes the server ready to serve routes. Repeating it is safe: with everything in place the agent says so and changes nothing. */
export async function enableProxyAction(serverId: string): Promise<EnableResult> {
  await requireSession();
  const server = getCredentials(serverId);
  if (!server) return refused("This server is not in the dashboard any more.");
  const locked = await stepUpError(stepUp.enableProxy(server.name), `enabling the proxy of ${server.name}`);
  if (locked) return refused(locked);
  if (!canRunServices(server)) return refused("A machine that does not serve traffic has no proxy.");
  if (!server.deploySecret) return refused("This server is read-only here: the dashboard has no deploy secret for it, and enabling the proxy is a signed request.");

  let result: ProxyEnableResult;
  try {
    result = await agentFor(server).send("POST /v2/server/proxy/enable", {});
  } catch (err) {
    return { ok: false, ...describeFailure(err) };
  }
  audit("proxy_enable_requested", `${server.name}: ${result.outcome}`, (await clientInfo()).ip);
  // The pages read what the agent has now, not the snapshot from before: the proxy and the server's file changed.
  await refreshServer(serverId, [{ kind: "all" }]);
  revalidatePath(serverTabHref(serverId, "proxy"), "layout");
  return { ok: true, result, dnsTarget: dnsTarget(server) };
}

/**
 * Whether a server has no proxy yet, for the route editor of a project, which then points at the Proxy tab. False when the agent
 * did not say: a pointer to a card that may not be there would be a wrong answer. Reads only; starts and changes nothing.
 */
export async function serverHasNoProxyAction(serverId: string): Promise<boolean> {
  await requireSession();
  const server = getCredentials(serverId);
  if (!server || !canRunServices(server)) return false;
  return noProxy(await readProxyStatus(agentFor(server)));
}
