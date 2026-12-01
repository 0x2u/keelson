import { Agent } from "undici";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AgentClient } from "@/lib/agent";
import type { OpAuditEntry, OpScope, OpsContext } from "@/lib/ops/context";
import { runJob } from "@/lib/ops/jobs";
import { FakeAgent } from "./fake-agent";
import { ago, MIN, service } from "./fixtures";

const pool = new Agent();
let fake: FakeAgent;
let audits: OpAuditEntry[];

beforeAll(async () => {
  fake = await FakeAgent.start();
  const shop = fake.state.projects[0];
  shop.services.push(
    service({ service: "nightly", kind: "job", job: { schedule: "0 3 * * *", timezone: "UTC", action: "run", paused: false } }),
    service({ service: "off", kind: "job", enabled: false, job: { schedule: "0 3 * * *", timezone: "UTC", action: "run", paused: false } }),
  );
});
afterAll(async () => {
  await pool.close();
  await fake.close();
});
beforeEach(() => {
  fake.state.runs = [];
});
afterEach(() => {
  fake.requests.length = 0;
});

function ctx(over: { scope?: OpScope; actor?: string } = {}): OpsContext {
  audits = [];
  const actor = over.actor ?? "dashboard";
  return { agent: new AgentClient(fake.connection(), pool, actor), server: { id: "s1", name: "fake-1" }, actor, scope: over.scope ?? "deploy", audit: (e) => audits.push(e) };
}

const nightly = { project: "shop", service: "nightly", env: "production" };

describe("runJob", () => {
  it("starts a run signed as the actor and audits it with the run's id", async () => {
    const r = await runJob(ctx({ actor: "token:ci" }), { ref: nightly });
    expect(r).toMatchObject({ ok: true, value: { id: "run-1", service: "nightly", trigger: "manual", status: "succeeded" } });
    expect(fake.writes).toHaveLength(1);
    expect(fake.writes[0].path).toBe("/v2/services/shop%2Fnightly%40production/runs");
    expect(JSON.parse(fake.writes[0].body)).toEqual({});
    expect(audits).toEqual([{ event: "job_run", detail: "fake-1: shop/nightly@production (run run-1)", actor: "token:ci" }]);
  });

  it("sends a note with the request", async () => {
    await runJob(ctx(), { ref: nightly, note: "before the migration" });
    expect(JSON.parse(fake.writes[0].body)).toEqual({ note: "before the migration" });
  });

  it("refuses a note that is too long before asking the agent, and audits the attempt", async () => {
    const r = await runJob(ctx(), { ref: nightly, note: "x".repeat(501) });
    expect(r).toMatchObject({ ok: false, error: { code: "invalid", status: 400, issues: [{ path: "note" }] } });
    expect(fake.writes).toEqual([]);
    expect(audits[0].event).toBe("job_run_failed");
  });

  it("is day-to-day work: deploy scope runs, read scope is refused and its attempt is written", async () => {
    expect((await runJob(ctx({ scope: "deploy" }), { ref: nightly })).ok).toBe(true);
    expect((await runJob(ctx({ scope: "config" }), { ref: nightly })).ok).toBe(true);
    const refused = await runJob(ctx({ scope: "read", actor: "token:ro" }), { ref: nightly });
    expect(refused).toMatchObject({ ok: false, error: { code: "forbidden", status: 403, message: "this credential has the read scope; this needs the deploy scope" } });
    expect(fake.writes).toHaveLength(2);
    expect(audits).toEqual([{ event: "job_run_failed", detail: "fake-1: shop/nightly@production (forbidden: this credential has the read scope; this needs the deploy scope)", actor: "token:ro" }]);
  });

  it("brings the agent's refusals back as its own: a job that is off, a run already going, a service that is not a job", async () => {
    expect(await runJob(ctx(), { ref: { ...nightly, service: "off" } })).toMatchObject({ ok: false, error: { code: "conflict", message: "the job is switched off" } });
    expect(await runJob(ctx(), { ref: { ...nightly, service: "web" } })).toMatchObject({ ok: false, error: { code: "conflict", message: "this service is not a job" } });
    fake.state.runs = [{ ...nightly, id: "going", trigger: "schedule", status: "running", started_at: ago(MIN) }];
    expect(await runJob(ctx(), { ref: nightly })).toMatchObject({ ok: false, error: { code: "busy", status: 409 } });
    expect(audits[0].event).toBe("job_run_failed");
    expect(await runJob(ctx(), { ref: { ...nightly, service: "ghost" } })).toMatchObject({ ok: false, error: { code: "not_found" } });
  });
});
