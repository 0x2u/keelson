import { generateKeyPairSync, randomBytes } from "node:crypto";
import type { RotationRequest, ServerCredentials as AgentRotation } from "@/contract/types";
import { AgentError } from "@/lib/agent-core";
import { sha256Hex } from "@/lib/relay-core";
import type { PendingCredentials, ServerCredentials } from "@/lib/servers";

// Rotating what a server and this dashboard authenticate with, in two steps that no crash, timeout or lost answer can
// leave half done:
//
//   1. the new credentials are written here (next to the old ones, which the server's row keeps), then given to the agent,
//      which accepts both;
//   2. a real call with the new ones proves them, the agent is told to confirm, and the old ones go on both sides.
//
// From any point in between, `finish` goes forward when the new credentials work and otherwise has the agent drop them
// with the old ones. The new ones are only ever forgotten here after the old ones were proven to work, so the dashboard
// always holds a pair the agent accepts. An agent that hears nothing drops them by itself after 30 minutes.

export type RotationState =
  /** The new credentials are the only ones. */
  | "rotated"
  /** The rotation was dropped: the old credentials work. */
  | "abandoned"
  /** Not finished (the server does not answer): retried later. */
  | "pending"
  /** Nothing was started. */
  | "refused";

export interface RotationOutcome {
  state: RotationState;
  message: string;
}

/** The calls of a rotation, made with one set of credentials. */
export interface RotationSide {
  status(): Promise<AgentRotation>;
  prepare(body: RotationRequest): Promise<AgentRotation>;
  confirm(id: string): Promise<unknown>;
  abort(id: string): Promise<unknown>;
}

export interface RotationDeps {
  server(id: string): ServerCredentials | null;
  pending(id: string): PendingCredentials | null;
  begin(id: string, r: Omit<PendingCredentials, "createdAt" | "clientCert">): void;
  setCertificate(id: string, rotationId: string, clientCert: string): void;
  commit(id: string, rotationId: string): boolean;
  drop(id: string, rotationId: string): void;
  /** Calls the agent with exactly the credentials given. */
  connect<T>(server: ServerCredentials, run: (side: RotationSide) => Promise<T>): Promise<T>;
  /** Makes a machine that connects out use the credential of this hash; false when it did not come back with it. */
  reconnect(serverId: string, credentialHash: string): Promise<boolean>;
  audit(event: "server_rotation_started" | "server_rotated" | "server_rotation_abandoned", detail: string): void;
}

const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

const refused = (message: string): RotationOutcome => ({ state: "refused", message });

/** A 404 on these calls is an agent from before rotation, whatever it wraps it in: the request itself was accepted. */
export const isTooOld = (err: unknown): boolean => err instanceof AgentError && err.status === 404;

/** The server as it is once the pending credentials are its own. */
function withPending(server: ServerCredentials, p: PendingCredentials): ServerCredentials {
  return {
    ...server,
    token: p.token,
    deploySecret: p.deploySecret,
    ...(p.clientCert === null ? {} : { clientCert: p.clientCert, clientKey: p.clientKey }),
  };
}

export async function rotateCredentials(serverId: string, deps: RotationDeps): Promise<RotationOutcome> {
  const server = deps.server(serverId);
  if (!server) return refused("this server is no longer registered");
  if (server.unreadable) return refused("its stored credentials cannot be read with this master key: remove the server and add it again");
  if (server.deploySecret === null) return refused("this server has no deploy secret here, and only a request signed with it can rotate: add it first");

  if (deps.pending(serverId)) {
    const earlier = await finishRotation(serverId, deps);
    // One that only now succeeds made new credentials nobody else has seen: that is what was asked for.
    if (earlier.state !== "abandoned") return earlier;
  }

  let status: AgentRotation;
  try {
    status = await deps.connect(server, (side) => side.status());
  } catch (err) {
    if (isTooOld(err)) return refused("the agent on this server is too old to rotate its credentials: update the agent first");
    return refused(`cannot rotate the credentials of this server: ${reasonOf(err)}`);
  }

  const id = randomBytes(16).toString("hex");
  const token = randomBytes(32).toString("hex");
  const deploySecret = randomBytes(32).toString("hex");
  const relayCredential = status.relay_credential && server.transport === "relay" ? randomBytes(32).toString("base64url") : null;
  const key =
    status.client_certificate && server.transport === "direct"
      ? generateKeyPairSync("ec", { namedCurve: "prime256v1", publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" } })
      : null;

  // Before the agent hears of them: whatever happens from here, both sides can be brought back together.
  deps.begin(serverId, {
    id,
    token,
    deploySecret,
    clientKey: key?.privateKey ?? null,
    relayCredentialHash: relayCredential === null ? null : sha256Hex(relayCredential),
  });
  deps.audit("server_rotation_started", server.name);

  let failed: string | undefined;
  try {
    const answer = await deps.connect(server, (side) =>
      side.prepare({
        id,
        token,
        deploy_secret: deploySecret,
        ...(relayCredential === null ? {} : { relay_credential: relayCredential }),
        ...(key === null ? {} : { client_public_key_pem: key.publicKey }),
      }),
    );
    if (answer.pending?.client_cert_pem) deps.setCertificate(serverId, id, answer.pending.client_cert_pem);
  } catch (err) {
    // The request may have arrived all the same (a lost answer): finishing finds out.
    failed = reasonOf(err);
  }
  return finishRotation(serverId, deps, failed);
}

/** Brings an unfinished rotation to its end. `failed` is what went wrong before, the better explanation when it is dropped. */
export async function finishRotation(serverId: string, deps: RotationDeps, failed?: string): Promise<RotationOutcome> {
  const server = deps.server(serverId);
  let pending = server && deps.pending(serverId);
  if (!server || !pending) return refused("there is no rotation to finish on this server");

  // The certificate of a prepare whose answer was lost: the agent still has it for whoever holds the old credentials.
  if (pending.clientKey !== null && pending.clientCert === null) {
    try {
      const view = await deps.connect(server, (side) => side.status());
      if (view.pending?.id === pending.id && view.pending.client_cert_pem) {
        deps.setCertificate(serverId, pending.id, view.pending.client_cert_pem);
        pending = { ...pending, clientCert: view.pending.client_cert_pem };
      }
    } catch {
      // without it the new credentials cannot be proven, and the rotation is dropped below
    }
  }

  const { id, relayCredentialHash } = pending;
  const next = withPending(server, pending);
  let reason: string;
  try {
    if (pending.clientKey !== null && pending.clientCert === null) throw new Error("the agent did not send the new client certificate");
    const view = await deps.connect(next, (side) => side.status());
    if (view.rotation_id !== id) {
      if (view.pending?.id !== id) throw new Error("the agent no longer holds this rotation");
      if (relayCredentialHash !== null && !(await deps.reconnect(serverId, relayCredentialHash))) {
        throw new Error("the machine did not connect with its new credential");
      }
      await deps.connect(next, (side) => side.confirm(id));
    }
    deps.commit(serverId, id);
    deps.audit("server_rotated", server.name);
    return { state: "rotated", message: `The credentials of ${server.name} were rotated: the old ones no longer work.` };
  } catch (err) {
    reason = failed ?? reasonOf(err);
  }

  try {
    await deps.connect(server, (side) => side.abort(id));
  } catch (err) {
    // An agent without the endpoint answered a signed request: the old credentials work and it holds nothing.
    if (!isTooOld(err)) {
      return {
        state: "pending",
        message: `The rotation of ${server.name} is not finished: ${reason}. The dashboard keeps both sets of credentials and tries again.`,
      };
    }
  }
  deps.drop(serverId, id);
  deps.audit("server_rotation_abandoned", server.name);
  return { state: "abandoned", message: `${server.name} was not rotated and its old credentials still work: ${reason}.` };
}
