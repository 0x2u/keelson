import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Op } from "@/contract/types";
import { isStepUpError } from "@/lib/gate-core";
import type { ServerCredentials } from "@/lib/servers";
import { FakeAgent } from "./fake-agent";
import { resetStepUp, state } from "./fake-step-up";

const audits: unknown[] = [];
const servers = new Map<string, ServerCredentials>();
vi.mock("@/lib/session", () => ({ requireSession: async () => {}, currentSession: async () => ({ id: "s" }), currentAccount: async () => (await import("./fake-account")).account(), clientInfo: async () => ({ ip: "127.0.0.1" }) }));
vi.mock("@/lib/step-up", async () => (await import("./fake-step-up")).fakeStepUp);
vi.mock("@/lib/auth/store", () => ({ audit: (event: string, detail?: string) => void audits.push({ event, detail }) }));
vi.mock("@/lib/servers", () => ({ getCredentials: (id: string) => servers.get(id) ?? null, listServers: () => [...servers.values()] }));
vi.mock("@/lib/fleet-cache", () => ({ refreshServer: async () => {}, fleetSnapshot: async () => [], fleetSnapshots: async () => [] }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const { saveRoutesAction } = await import("@/app/project-config-actions");

const FILE = "project: shop\nsecrets: [SESSION_SECRET]\nroutes: []\n";
const PASSWORD = "correct-horse-battery";
const SECRET = "PASSWORD_A_EXAMPLE_ALICE";
const add: Op[] = [{ op: "insert", path: ["routes"], index: -1, value: { host: "a.example", to: "web", access: { basic_auth: { users: { alice: SECRET } } } } }];

let fake: FakeAgent;
beforeAll(async () => {
  fake = await FakeAgent.start();
});
afterAll(() => fake.close());
beforeEach(() => {
  resetStepUp();
  audits.length = 0;
  fake.requests.length = 0;
  fake.state.configs.projects.shop = { content: FILE, version: 1 };
  servers.set("s1", { ...fake.connection(), id: "s1", name: "server-a", transport: "direct", serves: true, canDeploy: true, updatedAt: 1 } as ServerCredentials);
});

const hash = async () => {
  const { projectDocument } = await import("@/lib/project-pipeline-data");
  return (await projectDocument("s1", "shop"))!.hash;
};
const save = async (baseHash: string, ops = add) => saveRoutesAction("s1", "shop", baseHash, "a.example", ops, [{ secret: SECRET, value: PASSWORD }]);

describe("saving a route with a password", () => {
  it("declares the name with the route, then stores the value as a secret and nowhere else", async () => {
    expect(await save(await hash())).toMatchObject({ ok: true });
    expect(fake.writes.map((w) => `${w.method} ${w.path}`)).toEqual(["PATCH /v2/projects/shop/config", "PUT /v2/secrets"]);
    const [patch, put] = fake.writes;
    expect(JSON.parse(patch.body).ops).toEqual([{ op: "set", path: ["secrets"], value: ["SESSION_SECRET", SECRET] }, ...add]);
    expect(patch.body).not.toContain(PASSWORD);
    expect(JSON.parse(put.body)).toEqual({ scope: "project:shop", set: { [SECRET]: PASSWORD } });
    expect(JSON.stringify(audits)).not.toContain(PASSWORD);
  });

  it("stores nothing when the file changed since the form read it", async () => {
    expect(await save("0".repeat(32))).toMatchObject({ ok: false, code: "changed" });
    expect(fake.writes.filter((w) => w.path === "/v2/secrets")).toEqual([]);
  });

  it("asks for the unlock before writing anything, for a password alone too", async () => {
    const at = await hash();
    state.locked = true;
    for (const ops of [add, []]) {
      const out = await save(at, ops);
      expect(out.ok === false && isStepUpError(out.error)).toBe(true);
    }
    expect(fake.writes).toEqual([]);
  });
});
