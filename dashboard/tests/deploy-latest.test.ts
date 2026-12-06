import { Agent } from "undici";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentClient } from "@/lib/agent";
import type { OpAuditEntry, OpScope, OpsContext } from "@/lib/ops/context";
import { FakeAgent } from "./fake-agent";

vi.mock("server-only", () => ({}));
class RepoReadError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}
const head = vi.fn();
vi.mock("@/lib/repo-read", () => ({ RepoReadError, headOf: head }));
const { deployLatest } = await import("@/lib/ops/deploy-latest");
const { githubPublicArchive } = await import("@/lib/source-archive-core");

const SHA = "d".repeat(40);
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
beforeEach(() => {
  head.mockReset();
  head.mockResolvedValue({ sha: SHA, committedAt: "2026-01-02T03:04:05Z" });
  fake.state.projects[0].source = { repo: "acme/shop", branch: "main", hosts: [] };
});
afterEach(() => {
  fake.requests.length = 0;
  fake.autoFinish(true);
});

function ctx(over: { scope?: OpScope } = {}): OpsContext {
  audits = [];
  return {
    agent: new AgentClient(fake.connection(), pool, "dashboard"),
    server: { id: "s1", name: "fake-1" },
    actor: "dashboard",
    scope: over.scope ?? "deploy",
    audit: (e) => audits.push(e),
    sourceFor: async (_ref, sha) => githubPublicArchive("acme/shop", sha),
  };
}
const web = { project: "shop", service: "web", env: "production" };

describe("deployLatest", () => {
  it("deploys the head of the branch the file names, from the public archive, with no token anywhere", async () => {
    const r = await deployLatest(ctx(), { ref: web });
    expect(r.ok).toBe(true);
    expect(head).toHaveBeenCalledWith("acme/shop", "main");
    const body = JSON.parse(fake.writes[0].body);
    expect(body).toMatchObject({ sha: SHA, branch: "main", committed_at: "2026-01-02T03:04:05Z", trigger: "api", source: { url: `https://codeload.github.com/acme/shop/tar.gz/${SHA}`, public: true } });
    expect(body.source).not.toHaveProperty("token");
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ event: "deployment_deploy" });
  });

  it("reads the default branch when the file names none, and records no branch", async () => {
    fake.state.projects[0].source = { repo: "acme/shop", hosts: [] };
    expect((await deployLatest(ctx(), { ref: web })).ok).toBe(true);
    expect(head).toHaveBeenCalledWith("acme/shop", undefined);
    expect(JSON.parse(fake.writes[0].body)).not.toHaveProperty("branch");
  });

  it("refuses a project whose code is not on GitHub, and reads nothing", async () => {
    for (const source of [undefined, { dir: "/srv/shop", hosts: [] }, { provider: "gitlab", repo: "acme/shop", hosts: [] }]) {
      fake.state.projects[0].source = source;
      expect(await deployLatest(ctx(), { ref: web })).toMatchObject({ ok: false, error: { code: "invalid", message: expect.stringContaining("does not come from a GitHub repository") } });
    }
    expect(head).not.toHaveBeenCalled();
    expect(fake.writes).toHaveLength(0);
  });

  it("answers GitHub's own sentence when the head cannot be read, and deploys nothing", async () => {
    head.mockRejectedValueOnce(new RepoReadError("This repository or branch is private or does not exist any more. Connect GitHub to use a private repository.", 404));
    expect(await deployLatest(ctx(), { ref: web })).toMatchObject({ ok: false, error: { code: "not_found", message: expect.stringContaining("Connect GitHub") } });
    head.mockRejectedValueOnce(new RepoReadError("GitHub allows only 60 anonymous requests an hour", 429));
    expect(await deployLatest(ctx(), { ref: web })).toMatchObject({ ok: false, error: { code: "unavailable", status: 502 } });
    expect(fake.writes).toHaveLength(0);
  });

  it("needs the deploy scope and reads nothing without it", async () => {
    expect(await deployLatest(ctx({ scope: "read" }), { ref: web })).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(head).not.toHaveBeenCalled();
  });

  it("says so for a project the server does not have", async () => {
    expect(await deployLatest(ctx(), { ref: { ...web, project: "nope" } })).toMatchObject({ ok: false, error: { code: "not_found" } });
  });
});
