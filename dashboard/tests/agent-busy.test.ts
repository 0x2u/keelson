import { Agent } from "undici";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { AgentClient } from "@/lib/agent";
import { currentlyBusy } from "@/lib/agent-busy";
import { deploy } from "@/lib/ops/deployments";
import type { ServerCredentials } from "@/lib/servers";
import { FakeAgent } from "./fake-agent";

let fake: FakeAgent;
const pool = new Agent();
beforeAll(async () => {
  fake = await FakeAgent.start();
});
afterAll(async () => {
  await pool.close();
  await fake.close();
});
afterEach(() => {
  fake.autoFinish(true);
  fake.setDown(false);
});

const server = (over: Partial<ServerCredentials> = {}) => ({ ...fake.connection(), id: "s-busy", name: "vps-1", transport: "direct", updatedAt: 1, ...over }) as ServerCredentials;

describe("what is running on an agent that is about to be replaced", () => {
  it("lists a deployment that is under way and a job that is running", async () => {
    fake.autoFinish(false);
    fake.state.projects[0].services.push({ ...fake.find("shop", "worker"), service: "nightly", kind: "job", job: { action: "run", paused: false, last_run: { project: "shop", service: "nightly", env: "production", id: "r1", trigger: "schedule", status: "running", started_at: "2026-10-20T10:00:00Z" } } });
    const started = await deploy({ agent: new AgentClient(fake.connection(), pool), server: { id: "s", name: "n" }, actor: "dashboard", scope: "deploy", audit: () => {} }, { ref: { project: "shop", service: "worker", env: "production" }, tag: "v77" });
    expect(started.ok).toBe(true);
    const { reachable, busy } = await currentlyBusy(server());
    expect(reachable).toBe(true);
    expect(busy.join(" ")).toMatch(/worker/);
    expect(busy.join(" ")).toMatch(/nightly/);
  });

  it("is empty when nothing runs", async () => {
    fake.state.deployments = fake.state.deployments.filter((d) => d.status !== "running");
    fake.state.projects[0].services = fake.state.projects[0].services.filter((s) => s.service !== "nightly");
    expect(await currentlyBusy(server())).toEqual({ reachable: true, busy: [] });
  });

  it("is reachable when the agent answers with a failure, and says unreachable only for a network failure", async () => {
    fake.setDown(true);
    expect(await currentlyBusy(server())).toEqual({ reachable: true, busy: [] });
    fake.setDown(false);
    expect(await currentlyBusy(server({ url: "http://127.0.0.1:1" }))).toEqual({ reachable: false, busy: [] });
  });
});
