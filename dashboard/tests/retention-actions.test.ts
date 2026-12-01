import { Agent } from "undici";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentClient } from "@/lib/agent";
import type { OpAuditEntry, OpsContext } from "@/lib/ops/context";
import { retentionDraft, type RetentionDraft } from "@/lib/retention-core";
import { FakeAgent } from "./fake-agent";
import { resetStepUp, state } from "./fake-step-up";

const pool = new Agent();
let fake: FakeAgent;
let audits: OpAuditEntry[] = [];
const refreshed: string[] = [];
const revalidated: string[] = [];
let anonymous = false;

vi.mock("@/lib/session", () => ({
  requireSession: async () => {
    if (anonymous) throw new Error("NO_SESSION");
  },
}));
vi.mock("@/lib/step-up", async () => (await import("./fake-step-up")).fakeStepUp);
vi.mock("next/cache", () => ({ revalidatePath: (path: string) => revalidated.push(path) }));
vi.mock("@/lib/fleet-cache", () => ({ refreshServer: async (id: string) => void refreshed.push(id) }));
vi.mock("@/lib/ops/session-context", () => ({
  sessionContext: async (): Promise<OpsContext> => ({ agent: new AgentClient(fake.connection(), pool, "dashboard"), server: { id: "s1", name: "fake-1" }, actor: "dashboard", scope: "config", audit: (e) => audits.push(e) }),
}));

const { saveRetentionAction } = await import("@/app/retention-actions");

const before: RetentionDraft = retentionDraft({ deployments: 200, logs_seconds: 30 * 86_400, artifacts_seconds: 14 * 86_400, stats_seconds: 86_400 });
const hashNow = async (): Promise<string> => (await new AgentClient(fake.connection(), pool, "dashboard").get("GET /v2/server/config", {})).hash;

beforeAll(async () => {
  fake = await FakeAgent.start();
});
afterAll(async () => {
  await pool.close();
  await fake.close();
});
beforeEach(() => {
  resetStepUp();
  anonymous = false;
  audits = [];
  refreshed.length = 0;
  revalidated.length = 0;
  fake.requests.length = 0;
});

describe("saving the retention of a server", () => {
  it("patches platform.retention with only what changed, on the hash the form was shown with, then refreshes the server", async () => {
    const result = await saveRetentionAction("s1", await hashNow(), before, { ...before, deployments: "20", logs: { amount: "14", unit: "days" } });
    expect(result).toMatchObject({ ok: true, value: { unchanged: false } });
    const patch = fake.writes.findLast((w) => w.method === "PATCH");
    expect(patch?.path).toBe("/v2/server/config");
    const sent = typeof patch?.body === "string" ? JSON.parse(patch.body) : patch?.body;
    expect(sent).toMatchObject({
      ops: [
        { op: "set", path: ["platform", "retention", "deployments"], value: 20 },
        { op: "set", path: ["platform", "retention", "logs"], value: "14d" },
      ],
      comment: "change the retention",
    });
    expect(audits[0]).toMatchObject({ event: "server_config_patch", detail: expect.stringContaining("fake-1: server file") });
    expect(refreshed).toEqual(["s1"]);
    expect(revalidated).toEqual(["/settings/retention", "/servers/s1"]);
  });

  it("asks for the unlock, as every edit of the server's file does, and writes nothing while locked", async () => {
    state.locked = true;
    const writes = fake.writes.length;
    const result = await saveRetentionAction("s1", await hashNow(), before, { ...before, deployments: "20" });
    expect(result).toMatchObject({ ok: false, code: "forbidden" });
    expect(state.asked).toHaveLength(1);
    expect(state.asked[0].verdict.required).toBe(true);
    expect(fake.writes).toHaveLength(writes);
    expect(refreshed).toEqual([]);
  });

  it("refuses an invalid form with the fields at fault, before asking the agent or the unlock", async () => {
    const result = await saveRetentionAction("s1", "h", before, { ...before, deployments: "0", logs: { amount: "x", unit: "days" } });
    expect(result).toMatchObject({ ok: false, code: "invalid", issues: [{ path: "deployments" }, { path: "logs" }] });
    expect(state.asked).toHaveLength(0);
  });

  it("says there is nothing to change when the form is as it started", async () => {
    expect(await saveRetentionAction("s1", "h", before, before)).toMatchObject({ ok: false, code: "invalid", error: "Nothing to change." });
    expect(state.asked).toHaveLength(0);
  });

  it("refuses a file changed since it was read, with the hash it has now", async () => {
    const result = await saveRetentionAction("s1", "0".repeat(32), before, { ...before, deployments: "20" });
    expect(result).toMatchObject({ ok: false, code: "changed", hash: await hashNow() });
    expect(refreshed).toEqual([]);
  });

  it("needs a session", async () => {
    anonymous = true;
    await expect(saveRetentionAction("s1", "h", before, { ...before, deployments: "20" })).rejects.toThrow("NO_SESSION");
  });
});
