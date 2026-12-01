import { Agent } from "undici";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentClient } from "@/lib/agent";
import type { OpAuditEntry, OpsContext } from "@/lib/ops/context";
import { FakeAgent } from "./fake-agent";
import { resetStepUp, state } from "./fake-step-up";

const pool = new Agent();
let fake: FakeAgent;
let audits: OpAuditEntry[] = [];
const refreshed: string[] = [];
let anonymous = false;

vi.mock("server-only", () => ({}));
vi.mock("@/lib/session", () => ({
  requireSession: async () => {
    if (anonymous) throw new Error("NO_SESSION");
  },
}));
vi.mock("@/lib/step-up", async () => (await import("./fake-step-up")).fakeStepUp);
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/fleet-cache", () => ({
  refreshServer: async (id: string) => void refreshed.push(id),
  fleetSnapshot: async (id: string) => (id === "s1" ? { projects: [{ name: "shop" }] } : undefined),
}));
vi.mock("@/lib/ops/session-context", () => ({
  sessionContext: async (): Promise<OpsContext> => ({ agent: new AgentClient(fake.connection(), pool, "dashboard"), server: { id: "s1", name: "fake-1" }, actor: "dashboard", scope: "config", audit: (e) => audits.push(e) }),
}));
const read = vi.fn();
vi.mock("@/lib/repo-read", async () => ({ readRepo: read, RepoReadError: class RepoReadError extends Error { constructor(m: string, readonly status: number) { super(m); } } }));

const { createProjectAction, inspectRepoAction } = await import("@/app/new-project-actions");
const { RepoReadError } = await import("@/lib/repo-read");

const FILE = "schema: 2\nproject: blog\nservices:\n  web:\n    kind: container\n    image: ghcr.io/example/blog\n";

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
  fake.requests.length = 0;
  read.mockReset();
});

describe("createProjectAction", () => {
  it("writes the file without a base hash, after the unlock check for a project creation, and refreshes the server", async () => {
    const r = await createProjectAction("s1", "blog", FILE);
    expect(r).toMatchObject({ ok: true });
    const put = fake.writes.findLast((w) => w.method === "PUT");
    expect(put?.path).toBe("/v2/projects/blog/config");
    const sent = typeof put?.body === "string" ? JSON.parse(put.body) : put?.body;
    expect(sent.content).toBe(FILE);
    expect(sent.base_hash).toBeUndefined();
    expect(state.asked[0].verdict).toMatchObject({ required: true, reason: expect.stringContaining('Creating the project "blog"') });
    expect(audits[0]).toMatchObject({ event: "config_put" });
    expect(refreshed).toEqual(["s1"]);
  });

  it("writes nothing while locked", async () => {
    state.locked = true;
    const writes = fake.writes.length;
    expect(await createProjectAction("s1", "blog", FILE)).toMatchObject({ ok: false, code: "forbidden" });
    expect(fake.writes).toHaveLength(writes);
  });

  it("refuses a name the server already has, and an unknown server", async () => {
    const writes = fake.writes.length;
    expect(await createProjectAction("s1", "shop", FILE)).toMatchObject({ ok: false, code: "conflict" });
    expect(await createProjectAction("nope", "blog", FILE)).toMatchObject({ ok: false, code: "not_found" });
    expect(fake.writes).toHaveLength(writes);
  });

  it("needs a session", async () => {
    anonymous = true;
    await expect(createProjectAction("s1", "blog", FILE)).rejects.toThrow("NO_SESSION");
  });
});

describe("inspectRepoAction", () => {
  it("answers with the detection of what was read", async () => {
    read.mockResolvedValue({ repo: "acme/shop", branch: "main", defaultBranch: "main", private: false, truncated: false, snapshot: { files: ["Dockerfile"], texts: { Dockerfile: "FROM x\nEXPOSE 9000\n" } } });
    const r = await inspectRepoAction("acme/shop");
    expect(r).toMatchObject({ ok: true, repo: "acme/shop", detection: { services: [{ stack: "dockerfile", run: { port: 9000 } }] } });
  });

  it("answers a read that failed with its message", async () => {
    read.mockRejectedValue(new RepoReadError("GitHub has no such repository", 404));
    expect(await inspectRepoAction("acme/none")).toEqual({ ok: false, error: "GitHub has no such repository" });
  });
});
