import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { RotationRequest, ServerCredentials as AgentRotation } from "@/contract/types";
import { AgentError } from "@/lib/agent-core";
import { sha256Hex } from "@/lib/relay-core";
import { finishRotation, rotateCredentials, type RotationDeps, type RotationSide } from "@/lib/rotation-core";
import type { ServerCredentials } from "@/lib/servers";

const dir = mkdtempSync(path.join(tmpdir(), "keelson-rotation-"));
process.env.KEELSON_DASHBOARD_DATA_DIR = dir;

// Imported after the data dir is set: the database opens lazily on first use.
const store = await import("@/lib/servers");
const { db } = await import("@/lib/db");

beforeEach(() => db().exec("DELETE FROM servers"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

interface Set_ {
  token: string;
  secret: string;
  cert: string | null;
  relay: string | null;
}

/** An agent as agent/internal/credentials behaves: a pending set accepted beside the current one until it is confirmed. */
class FakeAgent {
  current: Set_;
  pending: (Set_ & { id: string }) | null = null;
  rotationId: string | undefined;
  /** The credential hash the machine is connected with. */
  connected: string | null;

  constructor(
    readonly transport: "direct" | "relay",
    start: Set_,
  ) {
    this.current = start;
    this.connected = start.relay;
  }

  private sets(): Set_[] {
    return this.pending ? [this.current, this.pending] : [this.current];
  }

  accepts(s: ServerCredentials): boolean {
    return (this.transport === "relay" || this.sets().some((x) => x.cert === s.clientCert)) && this.sets().some((x) => x.token === s.token && x.secret === s.deploySecret);
  }

  side(s: ServerCredentials): RotationSide {
    const reached = () => {
      if (this.transport === "direct" && !this.sets().some((x) => x.cert === s.clientCert)) throw new AgentError(0, "tls: the certificate was refused");
    };
    const auth = (signed: boolean) => {
      reached();
      if (!this.sets().some((x) => x.token === s.token && (!signed || x.secret === s.deploySecret))) throw new AgentError(401, "unauthorized");
    };
    const view = (): AgentRotation => ({
      client_certificate: this.transport === "direct",
      relay_credential: this.transport === "relay",
      ...(this.rotationId === undefined ? {} : { rotation_id: this.rotationId }),
      ...(this.pending ? { pending: { id: this.pending.id, expires_at: "2030-01-01T00:00:00Z", ...(this.pending.cert === null ? {} : { client_cert_pem: this.pending.cert }) } } : {}),
    });
    return {
      status: async () => {
        auth(false);
        return view();
      },
      prepare: async (body: RotationRequest) => {
        auth(true);
        if (s.token !== this.current.token) throw new AgentError(401, "unauthorized");
        this.pending = {
          id: body.id,
          token: body.token,
          secret: body.deploy_secret,
          cert: body.client_public_key_pem === undefined ? null : `CERT ${body.id}`,
          relay: body.relay_credential === undefined ? null : sha256Hex(body.relay_credential),
        };
        return view();
      },
      confirm: async (id) => {
        auth(true);
        if (this.rotationId === id) return;
        const p = this.pending;
        if (p?.id !== id) throw new AgentError(404, "no such rotation");
        const proven = s.token === p.token && s.deploySecret === p.secret && (p.cert === null || s.clientCert === p.cert) && (p.relay === null || this.connected === p.relay);
        if (!proven) throw new AgentError(409, "the new credentials were not proven");
        this.current = { token: p.token, secret: p.secret, cert: p.cert ?? this.current.cert, relay: p.relay ?? this.current.relay };
        this.rotationId = id;
        this.pending = null;
      },
      abort: async (id) => {
        auth(true);
        if (this.pending?.id === id) this.pending = null;
      },
    };
  }
}

function setup(transport: "direct" | "relay") {
  const old: Set_ = {
    token: "o".repeat(64),
    secret: "p".repeat(64),
    cert: transport === "direct" ? "CERT old" : null,
    relay: transport === "relay" ? sha256Hex("old-relay") : null,
  };
  const id =
    transport === "direct"
      ? store.createServer({ name: "prod", url: "https://10.0.0.1:7443", token: old.token, deploySecret: old.secret, clientCert: old.cert!, clientKey: "KEY old" })
      : store.createRelayServer({ name: "prod", token: old.token, deploySecret: old.secret, credentialHash: old.relay!, serves: true }).id;
  return { id, old, agent: new FakeAgent(transport, old) };
}

/**
 * The dependencies of a rotation over the real store, where the `at`-th step of them ends the process (`die`) before or
 * after doing its work, or loses the network (`cut`: that call and every later one to the agent).
 */
function world(agent: FakeAgent, fault?: { at: number; when: "before" | "after"; kind: "die" | "cut" }) {
  let steps = 0;
  let dead = false;
  let cut = false;
  const audits: string[] = [];
  const crash = () => {
    throw new Error("the dashboard stopped");
  };
  const step = async <T>(network: boolean, work: () => T | Promise<T>): Promise<T> => {
    if (dead) crash();
    if (network && cut) throw new AgentError(0, "unreachable");
    const hit = fault !== undefined && ++steps === fault.at;
    const fail = () => {
      if (fault!.kind === "die") {
        dead = true;
        crash();
      }
      cut = true;
      if (network) throw new AgentError(0, "unreachable");
    };
    if (hit && fault!.when === "before") fail();
    const result = await work();
    if (hit && fault!.when === "after") fail();
    return result;
  };
  // The store calls are synchronous: they die, they do not time out.
  const stored = <T>(work: () => T): T => {
    if (dead) crash();
    const hit = fault !== undefined && fault.kind === "die" && ++steps === fault.at;
    if (hit && fault!.when === "before") {
      dead = true;
      crash();
    }
    const result = work();
    if (hit && fault!.when === "after") {
      dead = true;
      crash();
    }
    return result;
  };
  const deps: RotationDeps = {
    server: (id) => store.getCredentials(id),
    pending: (id) => store.pendingRotation(id),
    begin: (id, r) => stored(() => store.beginRotation(id, r)),
    setCertificate: (id, r, cert) => stored(() => store.setRotationCertificate(id, r, cert)),
    commit: (id, r) => stored(() => store.commitRotation(id, r)),
    drop: (id, r) => stored(() => store.dropRotation(id, r)),
    connect: (server, run) => {
      const side = agent.side(server);
      return run({
        status: () => step(true, () => side.status()),
        prepare: (body) => step(true, () => side.prepare(body)),
        confirm: (id) => step(true, () => side.confirm(id)),
        abort: (id) => step(true, () => side.abort(id)),
      });
    },
    reconnect: (_server, hash) =>
      step(true, () => {
        agent.connected = hash;
        return true;
      }),
    audit: (event) => void audits.push(event),
  };
  return { deps, audits, steps: () => steps };
}

/** What the dashboard would use must work: the stored credentials, or those it holds for an unfinished rotation. */
function holdsAWorkingPair(id: string, agent: FakeAgent): boolean {
  const server = store.getCredentials(id)!;
  if (agent.accepts(server)) return true;
  const p = store.pendingRotation(id);
  return p !== null && agent.accepts({ ...server, token: p.token, deploySecret: p.deploySecret, clientCert: p.clientCert ?? server.clientCert });
}

describe.each(["direct", "relay"] as const)("rotating a %s server's credentials", (transport) => {
  it("replaces them on both sides, and the old ones stop working", async () => {
    const { id, old, agent } = setup(transport);
    const before = store.getCredentials(id)!;
    const { deps, audits } = world(agent);

    expect((await rotateCredentials(id, deps)).state).toBe("rotated");

    const after = store.getCredentials(id)!;
    expect(after.token).not.toBe(old.token);
    expect(after.deploySecret).not.toBe(old.secret);
    expect(agent.accepts(after)).toBe(true);
    expect(agent.accepts(before)).toBe(false);
    expect(store.pendingRotation(id)).toBeNull();
    expect(audits).toEqual(["server_rotation_started", "server_rotated"]);
    if (transport === "direct") {
      expect(after.clientCert).toMatch(/^CERT [0-9a-f]{32}$/);
      expect(after.clientKey).toContain("PRIVATE KEY");
    } else {
      expect(agent.current.relay).not.toBe(old.relay);
      expect(store.serverByCredentialHash(agent.current.relay!)?.id).toBe(id);
      expect(store.serverByCredentialHash(old.relay!)).toBeNull();
    }
  });

  // Every step of a rotation, on either side of it, as the process dying there and as the network going away there.
  it("always ends with a working pair, wherever it is interrupted", async () => {
    const clean = setup(transport);
    const counted = world(clean.agent, { at: Number.MAX_SAFE_INTEGER, when: "before", kind: "die" });
    await rotateCredentials(clean.id, counted.deps);
    expect(counted.steps()).toBeGreaterThan(4);

    for (let at = 1; at <= counted.steps(); at++) {
      for (const when of ["before", "after"] as const) {
        for (const kind of ["die", "cut"] as const) {
          db().exec("DELETE FROM servers");
          const { id, agent } = setup(transport);
          const where = `${kind} ${when} step ${at}`;
          await rotateCredentials(id, world(agent, { at, when, kind }).deps).catch(() => {});
          expect(holdsAWorkingPair(id, agent), where).toBe(true);

          // Back up, the network too: finishing ends it one way or the other.
          if (store.pendingRotation(id)) expect(["rotated", "abandoned"], where).toContain((await finishRotation(id, world(agent).deps)).state);
          expect(store.pendingRotation(id), where).toBeNull();
          expect(agent.accepts(store.getCredentials(id)!), where).toBe(true);
        }
      }
    }
  });

  it("is abandoned when the agent let it expire, the old credentials staying", async () => {
    const { id, old, agent } = setup(transport);
    // The process stops right after the agent took the new credentials.
    await rotateCredentials(id, world(agent, { at: 3, when: "after", kind: "die" }).deps).catch(() => {});
    expect(store.pendingRotation(id)).not.toBeNull();
    agent.pending = null;

    expect((await finishRotation(id, world(agent).deps)).state).toBe("abandoned");
    expect(store.getCredentials(id)!.token).toBe(old.token);
    expect(store.pendingRotation(id)).toBeNull();
  });
});

describe("a server that cannot rotate", () => {
  it("has an agent too old: nothing is written", async () => {
    const { id, agent } = setup("direct");
    const { deps, audits } = world(agent);
    const old: RotationDeps = { ...deps, connect: () => Promise.reject(new AgentError(404, "404 page not found")) };
    const outcome = await rotateCredentials(id, old);
    expect(outcome.state).toBe("refused");
    expect(outcome.message).toContain("update the agent");
    expect(store.pendingRotation(id)).toBeNull();
    expect(audits).toEqual([]);
  });

  it("does not answer: nothing is written", async () => {
    const { id, agent } = setup("direct");
    const outcome = await rotateCredentials(id, world(agent, { at: 1, when: "before", kind: "cut" }).deps);
    expect(outcome.state).toBe("refused");
    expect(store.pendingRotation(id)).toBeNull();
  });

  it("has no deploy secret here: the read token alone rotates nothing", async () => {
    const id = store.createServer({ name: "readonly", url: "https://10.0.0.2:7443", token: "t".repeat(64) });
    let calls = 0;
    const { deps } = world(new FakeAgent("direct", { token: "t".repeat(64), secret: "s", cert: null, relay: null }));
    const outcome = await rotateCredentials(id, { ...deps, connect: () => Promise.reject(new Error(`call ${++calls}`)) });
    expect(outcome.state).toBe("refused");
    expect(calls).toBe(0);
  });

  it("keeps a machine's old credential when it never comes back with the new one", async () => {
    const { id, old, agent } = setup("relay");
    const { deps } = world(agent);
    const outcome = await rotateCredentials(id, { ...deps, reconnect: async () => false });
    expect(outcome.state).toBe("abandoned");
    expect(store.getCredentials(id)!.token).toBe(old.token);
    expect(agent.pending).toBeNull();
    expect(store.serverByCredentialHash(old.relay!)?.id).toBe(id);
  });
});
