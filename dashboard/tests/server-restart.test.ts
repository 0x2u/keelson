import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { isStepUpError } from "@/lib/gate-core";
import { followRestart, nextNight, parsePlanned, toLocalInput } from "@/lib/server-restart-core";
import type { ServerCredentials } from "@/lib/servers";
import { FakeAgent } from "./fake-agent";
import { resetStepUp, state } from "./fake-step-up";

const audits: { event: string; detail?: string }[] = [];
const servers = new Map<string, ServerCredentials>();
const roles: (string | undefined)[] = [];
vi.mock("@/lib/session", () => ({ requireSession: async (o?: { role?: string }) => void roles.push(o?.role), clientInfo: async () => ({ ip: "127.0.0.1" }) }));
vi.mock("@/lib/step-up", async () => (await import("./fake-step-up")).fakeStepUp);
vi.mock("@/lib/auth/store", () => ({ audit: (event: string, detail?: string) => void audits.push({ event, detail }) }));
vi.mock("@/lib/servers", () => ({ getCredentials: (id: string) => servers.get(id) ?? null }));

const { cancelRestartAction, planRestartAction, restartProgressAction } = await import("@/app/server-restart-actions");

let fake: FakeAgent;
beforeAll(async () => {
  fake = await FakeAgent.start();
});
afterAll(() => fake.close());
beforeEach(() => {
  resetStepUp();
  audits.length = 0;
  roles.length = 0;
  fake.setDown(false);
  fake.requests.length = 0;
  fake.state.restart = { supported: true, view: { available: true, state: "idle" } };
  servers.set("s1", { ...fake.connection(), id: "s1", name: "server-a", transport: "direct", serves: true, canDeploy: true, updatedAt: 1 } as ServerCredentials);
});

const AT = "2030-01-02T03:00:00.000Z";

describe("the actions", () => {
  it("plans, shows and cancels, as an admin, and records both", async () => {
    expect(await planRestartAction("s1", { at: AT, skipBackups: false })).toMatchObject({ ok: true, value: { state: "scheduled", at: AT } });
    expect(await restartProgressAction("s1")).toMatchObject({ state: "scheduled" });
    expect(await cancelRestartAction("s1")).toMatchObject({ ok: true, value: { state: "cancelled" } });
    expect(audits).toEqual([
      { event: "server_restart_planned", detail: `server-a, ${AT}` },
      { event: "server_restart_cancelled", detail: "server-a" },
    ]);
    // requireSession without a role is admin.
    expect(roles).toEqual([undefined, "read", undefined]);
  });

  it("sends no time for now", async () => {
    await planRestartAction("s1", { at: null, skipBackups: true });
    expect(JSON.parse(fake.writes[0].body)).toEqual({ skip_backups: true });
  });

  it("sends nothing while locked, for a read-only server or one that is gone", async () => {
    state.locked = true;
    const locked = await planRestartAction("s1", { at: AT, skipBackups: false });
    expect(!locked.ok && isStepUpError(locked.error)).toBe(true);
    resetStepUp();
    servers.set("s1", { ...servers.get("s1")!, deploySecret: null } as ServerCredentials);
    expect(await planRestartAction("s1", { at: AT, skipBackups: false })).toMatchObject({ ok: false });
    expect(await cancelRestartAction("s1")).toMatchObject({ ok: false });
    expect(await planRestartAction("nope", { at: AT, skipBackups: false })).toMatchObject({ ok: false, code: "not_found" });
    expect(fake.writes).toEqual([]);
    expect(audits).toEqual([]);
  });

  it("says why the agent refused, and is quiet when it does not answer or is too old", async () => {
    fake.state.restart.view.available = false;
    expect(await planRestartAction("s1", { at: AT, skipBackups: false })).toMatchObject({ ok: false, code: "conflict", error: expect.stringContaining("not installed") });
    fake.state.restart.supported = false;
    expect(await restartProgressAction("s1")).toBeNull();
    fake.setDown(true);
    expect(await restartProgressAction("s1")).toBeNull();
    expect(audits).toEqual([]);
  });
});

describe("the time", () => {
  const now = new Date(2030, 0, 31, 22, 15);
  it("proposes the next 4 in the morning, over the end of a month", () => {
    expect(toLocalInput(nextNight(now))).toBe("2030-02-01T04:00");
    expect(toLocalInput(nextNight(new Date(2030, 0, 31, 3, 59)))).toBe("2030-01-31T04:00");
    expect(toLocalInput(nextNight(new Date(2030, 0, 31, 4, 0)))).toBe("2030-02-01T04:00");
  });
  it("refuses an empty, a past and a far time", () => {
    expect(parsePlanned("2030-02-01T04:00", now)).toEqual({ at: new Date(2030, 1, 1, 4, 0).toISOString() });
    for (const value of ["", "2030-01-31T22:15", "2030-03-15T04:00"]) expect(parsePlanned(value, now)).toHaveProperty("error");
  });
  it("follows from the time planned until it is over", () => {
    const planned = { available: true, state: "scheduled", at: AT } as const;
    expect(followRestart(planned, Date.parse(AT) - 1)).toBe(false);
    expect(followRestart(planned, Date.parse(AT))).toBe(true);
    expect(followRestart({ available: true, state: "checking" }, 0)).toBe(true);
    expect(followRestart({ available: true, state: "done" }, 0)).toBe(false);
  });
});
