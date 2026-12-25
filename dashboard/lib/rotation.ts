import "server-only";
import { setTimeout as sleep } from "node:timers/promises";
import { withAgent } from "@/lib/agent";
import { audit } from "@/lib/auth/store";
import { dropRelayConnection, relayConnectionCredential } from "@/lib/relay";
import { finishRotation, rotateCredentials, type RotationDeps, type RotationOutcome } from "@/lib/rotation-core";
import { beginRotation, commitRotation, dropRotation, getCredentials, pendingRotation, serversWithPendingRotation, setRotationCertificate } from "@/lib/servers";

// The dashboard's side of rotating a server's credentials (lib/rotation-core.ts) over its real connections, one at a time
// per server, and the worker that finishes the rotations a restart or a server that went quiet left open.

/** How long a machine that connects out has to come back with its new credential. */
const RECONNECT_WAIT_MS = 45_000;
const RECONNECT_LOOK_MS = 200;
/** Well inside the 30 minutes an agent keeps a rotation that was not confirmed. */
const RESUME_EVERY_MS = 5 * 60_000;

async function reconnect(serverId: string, credentialHash: string): Promise<boolean> {
  if (relayConnectionCredential(serverId) === credentialHash) return true;
  // The agent holds the new credential now and prefers it: closing the connection makes it use it.
  dropRelayConnection(serverId);
  const until = Date.now() + RECONNECT_WAIT_MS;
  while (Date.now() < until) {
    await sleep(RECONNECT_LOOK_MS);
    if (relayConnectionCredential(serverId) === credentialHash) return true;
  }
  return false;
}

function deps(ip?: string): RotationDeps {
  return {
    server: getCredentials,
    pending: pendingRotation,
    begin: beginRotation,
    setCertificate: setRotationCertificate,
    commit: commitRotation,
    drop: dropRotation,
    connect: (server, run) =>
      withAgent(server, "dashboard", (client) =>
        run({
          status: () => client.get("GET /v2/server/credentials", { fresh: true }),
          prepare: (body) => client.send("POST /v2/server/credentials/rotation", { body, redact: [body.token, body.deploy_secret, body.relay_credential ?? ""].filter(Boolean) }),
          confirm: (id) => client.send("POST /v2/server/credentials/rotation/{id}/confirm", { params: { id } }),
          abort: (id) => client.send("DELETE /v2/server/credentials/rotation/{id}", { params: { id } }),
        }),
      ),
    reconnect,
    audit: (event, detail) => audit(event, detail, ip),
  };
}

// One rotation at a time per server: the button, the other button and the worker must not abort each other's work.
const holder = globalThis as unknown as { keelsonRotations?: Map<string, Promise<unknown>>; keelsonRotationTimer?: NodeJS.Timeout };

function inTurn<T>(serverId: string, work: () => Promise<T>): Promise<T> {
  const running = (holder.keelsonRotations ??= new Map());
  const result = (running.get(serverId) ?? Promise.resolve()).catch(() => {}).then(work);
  running.set(serverId, result);
  return result.finally(() => {
    if (running.get(serverId) === result) running.delete(serverId);
  });
}

/** Rotates a server's credentials, finishing first what an earlier attempt left. */
export function rotateServer(serverId: string, ip?: string): Promise<RotationOutcome> {
  return inTurn(serverId, () => rotateCredentials(serverId, deps(ip)));
}

export function finishServerRotation(serverId: string, ip?: string): Promise<RotationOutcome> {
  return inTurn(serverId, () => finishRotation(serverId, deps(ip)));
}

async function resume(): Promise<void> {
  for (const serverId of serversWithPendingRotation()) {
    try {
      await finishServerRotation(serverId);
    } catch (err) {
      console.warn(`could not finish the rotation of a server's credentials: ${(err as Error).message}`);
    }
  }
}

/** Finishes, now and then, the rotations left open (the dashboard restarted, a server did not answer). */
export function startRotationWorker(): void {
  if (holder.keelsonRotationTimer) return;
  // Not at once: a machine that connects out needs a moment to be back after a restart.
  setTimeout(() => void resume(), 30_000).unref();
  holder.keelsonRotationTimer = setInterval(() => void resume(), RESUME_EVERY_MS);
  holder.keelsonRotationTimer.unref();
}
