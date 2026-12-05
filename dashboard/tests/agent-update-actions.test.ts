import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { followRun, type PollResult, type Run } from "@/lib/agent-update-core";
import { isStepUpError } from "@/lib/gate-core";
import type { ServerCredentials } from "@/lib/servers";
import { FakeAgent } from "./fake-agent";
import { resetStepUp, state } from "./fake-step-up";
import { deployment, system } from "./fixtures";

const dir = mkdtempSync(path.join(tmpdir(), "keelson-agent-update-"));
process.env.KEELSON_AGENT_BIN_DIR = dir;

let anonymous = false;
const audits: { event: string; detail?: string }[] = [];
const servers = new Map<string, ServerCredentials>();
vi.mock("@/lib/session", () => ({
  requireSession: async () => {
    if (anonymous) throw new Error("NO_SESSION");
  },
  clientInfo: async () => ({ ip: "127.0.0.1" }),
}));
vi.mock("@/lib/step-up", async () => (await import("./fake-step-up")).fakeStepUp);
vi.mock("@/lib/auth/store", () => ({ audit: (event: string, detail?: string) => void audits.push({ event, detail }) }));
vi.mock("@/lib/servers", () => ({ getCredentials: (id: string) => servers.get(id) ?? null }));

const { startAgentUpdateAction, agentUpdateProgressAction } = await import("@/app/agent-update-actions");

// The binary this dashboard carries for each platform: bytes that are not an agent, the agent is a fake.
const BINARY = { "linux-amd64": Buffer.from("amd64 binary ".repeat(5000)), "linux-arm64": Buffer.from("arm64 binary ".repeat(3000)) };
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

let fake: FakeAgent;
beforeAll(async () => {
  fake = await FakeAgent.start();
  writeFileSync(path.join(dir, "VERSION"), "v0.7.1\n");
  writeFileSync(path.join(dir, "keelson-agent-linux-amd64"), BINARY["linux-amd64"]);
});
afterAll(async () => {
  await fake.close();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  resetStepUp();
  anonymous = false;
  audits.length = 0;
  fake.requests.length = 0;
  fake.state.info = { ...fake.state.info, version: "v0.7.0" };
  fake.state.system = system({}, { os: "linux", arch: "amd64" });
  fake.state.deployments = fake.state.deployments.filter((d) => d.status !== "running");
  Object.assign(fake.state.update, { supported: true, available: true, outcome: "succeed", status: { state: "idle" }, received: [] });
  servers.set("s1", { ...fake.connection(), id: "s1", name: "server-a", transport: "direct", serves: true, canDeploy: true, updatedAt: 1 } as ServerCredentials);
});
afterEach(() => fake.setDown(false));

const puts = () => fake.writes.filter((w) => w.path === "/v2/server/update");

describe("startAgentUpdateAction", () => {
  it("streams the binary this dashboard carries for the server's platform, with its version and sha256, and audits it", async () => {
    const before = Date.now();
    const r = await startAgentUpdateAction("s1");
    expect(r).toMatchObject({ ok: true, version: "v0.7.1", baseline: null });
    if (!r.ok) throw new Error(r.error);
    expect(r.requestedAt).toBeGreaterThanOrEqual(before);
    const [received] = fake.state.update.received;
    expect(received).toEqual({ version: "v0.7.1", sha256: sha(BINARY["linux-amd64"]), bytes: BINARY["linux-amd64"].length, contentType: "application/octet-stream" });
    const [put] = puts();
    expect(put.uri).toBe(`/v2/server/update?sha256=${sha(BINARY["linux-amd64"])}&version=v0.7.1`);
    expect(put.headers["x-keelson-signature"]).toBeTruthy();
    expect(audits).toEqual([{ event: "agent_update_requested", detail: "server-a: v0.7.0 -> v0.7.1" }]);
  });

  it("sends the arm64 binary to an arm64 server, and says so when the dashboard carries none for the platform", async () => {
    fake.state.system = system({}, { os: "linux", arch: "arm64" });
    const missing = await startAgentUpdateAction("s1");
    expect(missing).toMatchObject({ ok: false, code: "refused" });
    expect(missing.ok ? "" : missing.error).toContain("linux-arm64");
    expect(puts()).toEqual([]);
    writeFileSync(path.join(dir, "keelson-agent-linux-arm64"), BINARY["linux-arm64"]);
    expect(await startAgentUpdateAction("s1")).toMatchObject({ ok: true });
    expect(fake.state.update.received[0].sha256).toBe(sha(BINARY["linux-arm64"]));
    rmSync(path.join(dir, "keelson-agent-linux-arm64"));
  });

  it("refuses a server whose platform it cannot tell or has no build for", async () => {
    fake.state.system = system({}, {});
    expect(await startAgentUpdateAction("s1")).toMatchObject({ ok: false, code: "refused" });
    fake.state.system = system({}, { os: "darwin", arch: "arm64" });
    expect(await startAgentUpdateAction("s1")).toMatchObject({ ok: false, code: "refused" });
    expect(puts()).toEqual([]);
  });

  it("refuses a downgrade and the version that already runs, sending nothing", async () => {
    fake.state.info = { ...fake.state.info, version: "v0.8.0" };
    const down = await startAgentUpdateAction("s1");
    expect(down).toMatchObject({ ok: false, code: "refused" });
    expect(down.ok ? "" : down.error).toMatch(/downgrade/);
    fake.state.info = { ...fake.state.info, version: "v0.7.1" };
    const same = await startAgentUpdateAction("s1");
    expect(same.ok ? "" : same.error).toMatch(/already runs/);
    expect(puts()).toEqual([]);
    expect(audits).toEqual([]);
  });

  it("is unavailable on a server without the updater, and on an agent from before it, and sends nothing", async () => {
    fake.state.update.available = false;
    const missing = await startAgentUpdateAction("s1");
    expect(missing).toMatchObject({ ok: false, code: "unavailable" });
    expect(missing.ok ? "" : missing.error).toMatch(/sets up one-click/);
    fake.state.update.available = true;
    fake.state.update.supported = false;
    expect(await startAgentUpdateAction("s1")).toMatchObject({ ok: false, code: "unavailable" });
    expect(puts()).toEqual([]);
    expect(audits).toEqual([]);
  });

  it("does not answer for a server that is gone, read-only here, or a machine that serves nothing", async () => {
    expect(await startAgentUpdateAction("nope")).toMatchObject({ ok: false });
    servers.set("s1", { ...servers.get("s1")!, deploySecret: null });
    expect((await startAgentUpdateAction("s1")).ok).toBe(false);
    servers.set("s1", { ...servers.get("s1")!, deploySecret: "x", transport: "relay", serves: false });
    expect((await startAgentUpdateAction("s1")).ok).toBe(false);
    expect(fake.requests).toEqual([]);
  });

  it("is refused while the session is locked (step-up), before anything reaches the server", async () => {
    state.locked = true;
    const r = await startAgentUpdateAction("s1");
    expect(r.ok).toBe(false);
    expect(isStepUpError(r.ok ? "" : r.error)).toBe(true);
    expect(state.asked.map((a) => a.what)).toEqual(["updating the agent of server-a"]);
    expect(state.asked[0].verdict).toMatchObject({ required: true });
    expect(fake.requests).toEqual([]);
  });

  it("needs a session", async () => {
    anonymous = true;
    await expect(startAgentUpdateAction("s1")).rejects.toThrow("NO_SESSION");
    await expect(agentUpdateProgressAction("s1")).rejects.toThrow("NO_SESSION");
  });

  it("waits for what runs on the server unless told to go on", async () => {
    fake.state.deployments.push({ ...deployment({ id: "d-run", status: "running", service: "web" }), steps: [] });
    const busy = await startAgentUpdateAction("s1");
    expect(busy).toMatchObject({ ok: false, code: "busy" });
    expect(busy.ok ? [] : busy.busy).toEqual([expect.stringContaining("web")]);
    expect(puts()).toEqual([]);
    expect(await startAgentUpdateAction("s1", { force: true })).toMatchObject({ ok: true });
    expect(puts()).toHaveLength(1);
  });

  it("carries the agent's own refusal, and a status of an earlier run as the baseline", async () => {
    fake.state.update.status = { state: "failed", phase: "installing", from: "v0.6.9", to: "v0.7.1", started_at: "2026-12-01T10:00:00Z", message: "earlier failure" };
    const first = await startAgentUpdateAction("s1");
    expect(first).toMatchObject({ ok: true, baseline: "2026-12-01T10:00:00Z" });
    // The agent is replacing itself: a second request is its conflict, which is not a failure of the dashboard.
    const second = await startAgentUpdateAction("s1");
    expect(second).toMatchObject({ ok: false, code: "unavailable", error: "an update is already running" });
    expect(puts().map((p) => p.status)).toEqual([200, 409]);
  });
});

describe("following the update the action started", () => {
  /** Follows the run as the page does: through the progress action, with no real waiting. */
  async function follow(run: Run) {
    return followRun(run, { poll: () => agentUpdateProgressAction("s1"), now: Date.now, sleep: async () => {} });
  }
  const begin = async (): Promise<Run> => {
    const r = await startAgentUpdateAction("s1");
    if (!r.ok) throw new Error(r.error);
    return { target: r.version, requestedAt: r.requestedAt, baseline: r.baseline };
  };

  it("ends on the new version", async () => {
    expect(await follow(await begin())).toEqual({ kind: "done", text: "Updated to v0.7.1", polling: false });
    expect(fake.state.info.version).toBe("v0.7.1");
  });

  it("ends on the agent's failure, with the log to read", async () => {
    fake.state.update.outcome = "fail";
    const view = await follow(await begin());
    expect(view).toMatchObject({ kind: "failed", polling: false });
    expect(view.text).toContain("update.log");
    expect(fake.state.info.version).toBe("v0.7.0");
  });

  it("ends on a roll back, and says which version runs", async () => {
    fake.state.update.outcome = "roll_back";
    const view = await follow(await begin());
    expect(view).toMatchObject({ kind: "rolled_back" });
    expect(view.text).toContain("v0.7.0 runs again");
  });

  it("does not take the answer of a server that is down for a failure", async () => {
    const run = await begin();
    fake.setDown(true);
    expect(await agentUpdateProgressAction("s1")).toEqual({ ok: false } satisfies PollResult);
    fake.setDown(false);
    expect(await agentUpdateProgressAction("nope")).toEqual({ ok: false });
    expect((await follow(run)).kind).toBe("done");
  });
});
