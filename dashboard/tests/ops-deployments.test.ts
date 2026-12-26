import { Agent } from "undici";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { AgentClient } from "@/lib/agent";
import type { OpAuditEntry, OpScope, OpsContext } from "@/lib/ops/context";
import { approve, cancel, deploy, promote, reject, retry, rollback } from "@/lib/ops/deployments";
import { FakeAgent } from "./fake-agent";

const pool = new Agent();
let fake: FakeAgent;
let audits: OpAuditEntry[];

beforeAll(async () => {
  fake = await FakeAgent.start();
});
afterAll(async () => {
  await pool.close();
  await fake.close();
});
afterEach(() => {
  fake.requests.length = 0;
  fake.autoFinish(true);
});

function ctx(over: { scope?: OpScope; actor?: string; token?: true } = {}): OpsContext {
  audits = [];
  const actor = over.actor ?? "dashboard";
  return { agent: new AgentClient(fake.connection(), pool, actor), server: { id: "s1", name: "fake-1" }, actor, ...(over.token ? { token: true as const } : {}), scope: over.scope ?? "deploy", audit: (e) => audits.push(e) };
}

const web = { project: "shop", service: "web", env: "production" };
const worker = { project: "shop", service: "worker", env: "production" };
const staging = { project: "shop", service: "web", env: "staging" };

describe("deploy", () => {
  it("sends the one thing to deploy, signed as the actor, and audits it", async () => {
    const r = await deploy(ctx({ actor: "token:ci" }), { ref: worker, tag: "v20", branch: "main" });
    expect(r).toMatchObject({ ok: true, value: { service: "worker", version: "v20", status: "succeeded", trigger: "api", actor: "token:ci" } });
    expect(JSON.parse(fake.writes[0].body)).toEqual({ tag: "v20", branch: "main", trigger: "api" });
    expect(audits).toEqual([{ event: "deployment_deploy", detail: "fake-1: shop/worker@production v20", actor: "token:ci" }]);
  });

  it("tells the agent where to download the code of a commit, and never audits the token", async () => {
    const sha = "b".repeat(40);
    const source = { url: `https://api.github.com/repos/acme/shop/tarball/${sha}`, token: "ghs_short_lived" };
    const c = { ...ctx(), sourceFor: async () => source };
    expect((await deploy(c, { ref: worker, sha })).ok).toBe(true);
    expect(JSON.parse(fake.writes[0].body)).toMatchObject({ sha, source });
    expect(JSON.stringify(audits)).not.toContain("ghs_short_lived");
    // Only a commit is built from a source: a tag is deployed as it is.
    expect((await deploy(c, { ref: worker, tag: "v20" })).ok).toBe(true);
    expect(JSON.parse(fake.writes[1].body)).not.toHaveProperty("source");
  });

  it("accepts a digest, a version and a commit, each alone", async () => {
    const digest = `sha256:${"a".repeat(64)}`;
    expect((await deploy(ctx(), { ref: worker, digest })).ok).toBe(true);
    expect((await deploy(ctx(), { ref: worker, version: "2026.11" })).ok).toBe(true);
    expect((await deploy(ctx(), { ref: worker, sha: "abc1234" })).ok).toBe(true);
    expect(fake.writes.map((w) => Object.keys(JSON.parse(w.body))[0])).toEqual(["digest", "version", "sha"]);
  });

  it("sends nothing to deploy when nothing is named: the agent deploys what the project file names", async () => {
    const r = await deploy(ctx(), { ref: worker, branch: " " });
    expect(r).toMatchObject({ ok: true, value: { service: "worker" } });
    expect(JSON.parse(fake.writes[0].body)).toEqual({ trigger: "api" });
  });

  it("refuses an input that says several things or a malformed one, before asking the agent, and audits the attempt", async () => {
    const c = ctx();
    for (const [input, path] of [
      [{ ref: web, tag: "v1", digest: `sha256:${"a".repeat(64)}` }, "version"],
      [{ ref: web, digest: "sha256:short" }, "digest"],
      [{ ref: web, tag: "has space" }, "tag"],
      [{ ref: web, sha: "nothex!" }, "sha"],
    ] as const) {
      const r = await deploy(c, input);
      expect(r).toMatchObject({ ok: false, error: { code: "invalid", status: 400, issues: [{ path }] } });
    }
    expect(fake.writes).toEqual([]);
    expect(audits).toHaveLength(4);
    expect(audits[0].event).toBe("deployment_deploy_failed");
  });

  it("refuses a credential that may only read, and writes who tried", async () => {
    const c = ctx({ scope: "read", actor: "token:ro" });
    expect(await deploy(c, { ref: web, tag: "v1" })).toMatchObject({ ok: false, error: { code: "forbidden", status: 403, message: "this credential has the read scope; this needs the deploy scope" } });
    expect(fake.writes).toEqual([]);
    expect(audits).toEqual([{ event: "deployment_deploy_failed", detail: "fake-1: shop/web@production (forbidden: this credential has the read scope; this needs the deploy scope)", actor: "token:ro" }]);
  });

  it("brings the agent's refusal back as its own: a deployment already running is busy", async () => {
    fake.autoFinish(false);
    expect((await deploy(ctx(), { ref: worker, tag: "slow" })).ok).toBe(true);
    const r = await deploy(ctx(), { ref: worker, tag: "again" });
    expect(r).toMatchObject({ ok: false, error: { code: "busy", status: 409 } });
    expect(audits[0].event).toBe("deployment_deploy_failed");
    const running = fake.state.deployments.find((d) => d.version === "slow");
    if (running) await cancel(ctx(), { id: running.id });
  });

  it("answers a repeat of the same call once, with the idempotency key", async () => {
    const input = { ref: worker, tag: "v30", idempotencyKey: "form-1" };
    const a = await deploy(ctx(), input);
    const b = await deploy(ctx(), input);
    expect(b).toEqual(a);
    expect(fake.state.deployments.filter((d) => d.version === "v30")).toHaveLength(1);
  });

  it("says an agent that cannot be reached is unreachable, with a 502", async () => {
    const c = ctx();
    const down = { ...c, agent: new AgentClient({ ...fake.connection(), url: "http://127.0.0.1:1" }, pool) };
    expect(await deploy(down, { ref: web, tag: "v1" })).toMatchObject({ ok: false, error: { code: "unreachable", status: 502 } });
    expect(audits[0].event).toBe("deployment_deploy_failed");
  });
});

describe("rollback", () => {
  it("goes back to the version served before, and says which in the audit line", async () => {
    const r = await rollback(ctx(), { ref: web });
    expect(r).toMatchObject({ ok: true, value: { version: "v1", trigger: "rollback" } });
    expect(audits).toEqual([{ event: "deployment_rollback", detail: "fake-1: shop/web@production to v1", actor: "dashboard" }]);
  });

  it("is refused by the agent when there is nothing to go back to", async () => {
    const r = await rollback(ctx(), { ref: { ...web, service: "db" } });
    expect(r).toMatchObject({ ok: false, error: { code: "conflict", message: "there is no version to go back to" } });
  });
});

describe("promote", () => {
  it("deploys what serves here to another environment", async () => {
    const r = await promote(ctx(), { ref: web, to: "staging" });
    expect(r).toMatchObject({ ok: true, value: { env: "staging", version: fake.find("shop", "web").version, trigger: "promotion", status: "pending", waiting_for: "approval" } });
    expect(audits[0]).toMatchObject({ event: "deployment_promote", detail: expect.stringContaining("shop/web@production to staging") });
  });

  it("refuses itself and an environment that is not a name, before asking", async () => {
    fake.requests.length = 0;
    expect(await promote(ctx(), { ref: web, to: "production" })).toMatchObject({ ok: false, error: { code: "invalid", issues: [{ path: "to" }] } });
    expect(await promote(ctx(), { ref: web, to: "../x" })).toMatchObject({ ok: false, error: { code: "invalid" } });
    expect(fake.writes).toEqual([]);
  });
});

describe("a deployment behind a gate", () => {
  async function pending() {
    const r = await deploy(ctx(), { ref: staging, tag: "v50" });
    if (!r.ok) throw new Error("setup");
    expect(r.value).toMatchObject({ status: "pending", waiting_for: "approval" });
    return r.value.id;
  }

  it("goes on when approved, with the comment, and says who decided", async () => {
    const id = await pending();
    const r = await approve(ctx({ actor: "token:lead", token: true }), { id, comment: " ship it " });
    expect(r).toMatchObject({ ok: true, value: { status: "succeeded", approval: { decision: "approved: ship it", decided_by: "token:lead" } } });
    expect(JSON.parse(fake.writes.at(-1)?.body ?? "")).toEqual({ comment: "ship it" });
    expect(audits).toEqual([{ event: "deployment_approve", detail: `fake-1: deployment ${id}`, actor: "token:lead" }]);
  });

  it("counts people where the gate does: an API token is nobody, and nothing reaches the agent", async () => {
    const svc = fake.state.projects.flatMap((p) => p.services).find((s) => s.service === "web" && s.env === "staging");
    if (!svc) throw new Error("setup");
    svc.approvals = 2;
    try {
      const id = await pending();
      fake.requests.length = 0;
      expect(await approve(ctx({ actor: "token:lead", token: true }), { id })).toMatchObject({ ok: false, error: { code: "forbidden" } });
      expect(fake.writes).toEqual([]);
      expect(audits[0].event).toBe("deployment_approve_failed");
      expect(await approve(ctx({ actor: "ana" }), { id })).toMatchObject({ ok: true, value: { status: "pending", approval: { needed: 2, approvals: [{ by: "ana" }] } } });
      expect(await approve(ctx({ actor: "ana" }), { id })).toMatchObject({ ok: false, error: { code: "conflict" } });
      expect(await approve(ctx({ actor: "bob" }), { id })).toMatchObject({ ok: true, value: { status: "succeeded" } });
      // One token may still stop what should not go out.
      expect(await reject(ctx({ actor: "token:lead", token: true }), { id: await pending() })).toMatchObject({ ok: true, value: { status: "cancelled" } });
    } finally {
      delete svc.approvals;
    }
  });

  it("is cancelled when rejected", async () => {
    const id = await pending();
    expect(await reject(ctx(), { id })).toMatchObject({ ok: true, value: { status: "cancelled", approval: { decision: "rejected" } } });
  });

  it("can be cancelled, but not twice: the agent says it is over", async () => {
    const id = await pending();
    expect(await cancel(ctx(), { id })).toMatchObject({ ok: true, value: { status: "cancelled" } });
    expect(await cancel(ctx(), { id })).toMatchObject({ ok: false, error: { code: "conflict", message: "the deployment is over" } });
    expect(audits[0].event).toBe("deployment_cancel_failed");
  });

  it("cannot be approved once decided, and a comment too long is refused first", async () => {
    const id = await pending();
    await approve(ctx(), { id });
    expect(await approve(ctx(), { id })).toMatchObject({ ok: false, error: { code: "conflict" } });
    fake.requests.length = 0;
    expect(await approve(ctx(), { id, comment: "x".repeat(501) })).toMatchObject({ ok: false, error: { code: "invalid", issues: [{ path: "comment" }] } });
    expect(fake.writes).toEqual([]);
  });
});

describe("retry", () => {
  it("deploys the same version again as a new deployment", async () => {
    const r = await retry(ctx(), { id: "d-2" });
    expect(r).toMatchObject({ ok: true, value: { service: "worker", version: "v2", trigger: "retry" } });
    if (r.ok) expect(r.value.id).not.toBe("d-2");
  });

  it("is refused for a deployment that is not over, and for an id that is not one", async () => {
    fake.autoFinish(false);
    const running = await deploy(ctx(), { ref: worker, tag: "going" });
    if (!running.ok) throw new Error("setup");
    expect(await retry(ctx(), { id: running.value.id })).toMatchObject({ ok: false, error: { code: "conflict" } });
    await cancel(ctx(), { id: running.value.id });
    expect(await retry(ctx(), { id: "../etc" })).toMatchObject({ ok: false, error: { code: "invalid", issues: [{ path: "id" }] } });
    expect(await retry(ctx(), { id: "nope" })).toMatchObject({ ok: false, error: { code: "not_found", status: 404 } });
  });
});
