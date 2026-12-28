import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DeploymentStatus } from "@/contract/types";
import { db, openDatabase } from "@/lib/db";
import { GithubAppError, postCommitStatus } from "@/lib/github-app";
import { saveGithubToken } from "@/lib/integrations";
import { FOLLOW_MS, followPreview, tickPreviewStatuses, type FollowedPreview, type StatusHost } from "@/lib/preview-status";
import { endedStatus, type CommitStatus } from "@/lib/preview-status-core";
import { createServer } from "@/lib/servers";
import { FakeAgent } from "./fake-agent";

const T0 = 1_800_000_000_000;
const SHA = "a".repeat(40);
const NEXT = "b".repeat(40);

let database: DatabaseSync;
let posted: { sha: string; status: CommitStatus }[];
/** What the server knows of each deployment; one that is not here is not on it any more. */
let known: Record<string, DeploymentStatus>;
let host: StatusHost;

beforeEach(() => {
  database = openDatabase(":memory:");
  posted = [];
  known = { "d-web": "running", "d-worker": "running" };
  host = {
    deployment: async (_server, id) => (id in known ? { service: id.slice(2), status: known[id]! } : null),
    post: async (_repo, sha, status) => {
      posted.push({ sha, status });
      return true;
    },
  };
});

const follow = (over: Partial<FollowedPreview> = {}): void =>
  followPreview({ serverId: "s1", project: "shop", name: "pr-12", repo: "acme/shop", sha: SHA, domain: "pr-12.shop.example.com", deploymentIds: ["d-web", "d-worker"], ...over }, T0, database);
const tick = (now = T0 + 5_000): Promise<void> => tickPreviewStatuses(host, now, database);
const left = (): number => (database.prepare("SELECT count(*) AS n FROM preview_statuses").get() as { n: number }).n;
const states = (): string[] => posted.map((p) => p.status.state);

describe("the status of a preview on its pull request", () => {
  it("says once that it deploys, then that it is online and where, and nothing more", async () => {
    follow();
    await tick();
    await tick();
    known["d-web"] = "succeeded";
    await tick();
    expect(states()).toEqual(["pending"]);
    known["d-worker"] = "succeeded";
    await tick();
    await tick();
    expect(posted.map((p) => p.status)).toEqual([
      { state: "pending", context: "Keelson preview: shop", description: "Deploying the preview" },
      { state: "success", context: "Keelson preview: shop", description: "The preview is online", target_url: "https://pr-12.shop.example.com" },
    ]);
    expect(left()).toBe(0);
  });

  it("says it failed as soon as one service did, with no link", async () => {
    follow();
    known["d-worker"] = "rolled_back";
    await tick();
    expect(posted.map((p) => p.status)).toEqual([{ state: "failure", context: "Keelson preview: shop", description: "worker did not deploy: its log is in Keelson" }]);
    expect(left()).toBe(0);
  });

  it("says so when the server refused the request", async () => {
    follow({ deploymentIds: null });
    await tick();
    expect(states()).toEqual(["failure"]);
    expect(left()).toBe(0);
  });

  it("ends the status of a commit another push replaced, and keeps following the new one", async () => {
    follow();
    follow({ sha: NEXT, deploymentIds: ["d-next"] });
    known = { "d-web": "cancelled", "d-worker": "cancelled", "d-next": "running" };
    await tick();
    expect(posted.map((p) => [p.sha, p.status.state])).toEqual(expect.arrayContaining([[SHA, "error"], [NEXT, "pending"]]));
    expect(left()).toBe(1);
  });

  it("a commit deployed again during a pass is not forgotten with its first deployment", async () => {
    known = { "d-web": "failed", "d-again": "succeeded" };
    follow({ deploymentIds: ["d-web"] });
    const post = host.post;
    host.post = async (...args) => {
      host.post = post;
      follow({ deploymentIds: ["d-again"] });
      return post(...args);
    };
    await tick();
    expect(left()).toBe(1);
    await tick();
    expect(states()).toEqual(["failure", "success"]);
  });

  it("asks again while the server or GitHub does not answer, and gives up after a while", async () => {
    follow();
    host.deployment = async () => Promise.reject(new Error("down"));
    await tick();
    expect(states()).toEqual(["pending"]);
    const post = host.post;
    host.post = async () => Promise.reject(new GithubAppError("out of reach", 0));
    host.deployment = async (_s, id) => ({ service: id, status: "succeeded" });
    await tick();
    expect(left()).toBe(1);
    host.post = post;
    await tick();
    expect(states()).toEqual(["pending", "success"]);

    follow({ sha: NEXT });
    host.deployment = async () => Promise.reject(new Error("down"));
    await tick(T0 + FOLLOW_MS + 1);
    expect(states().at(-1)).toBe("error");
    expect(left()).toBe(0);
  });

  it("stops at a refusal of GitHub, with no credential, and for a server that is gone", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    follow();
    host.post = async () => Promise.reject(new GithubAppError("may not write there", 403));
    await tick();
    expect(left()).toBe(0);
    expect(warn).toHaveBeenCalledOnce();
    follow();
    host.post = async () => false;
    await tick();
    expect(left()).toBe(0);
    follow();
    host.deployment = async () => undefined;
    await tick();
    expect(left()).toBe(0);
    warn.mockRestore();
  });

  it("has no link when no service has a route, and keeps to what GitHub accepts", () => {
    expect(endedStatus("shop", null, [{ service: "web", status: "succeeded" }])).not.toHaveProperty("target_url");
    expect(endedStatus("shop", null, [{ service: "w".repeat(200), status: "failed" }])!.description).toHaveLength(140);
    expect(endedStatus("shop", null, [null])).toMatchObject({ state: "error", description: "The preview was removed" });
  });
});

describe("the worker with a real server and a stored token", () => {
  it("reads the deployments from the agent, and takes one it does not have for a preview that was removed", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "keelson-preview-status-"));
    vi.stubEnv("KEELSON_DASHBOARD_DATA_DIR", dir);
    const agent = await FakeAgent.start({ name: "vps-1" });
    const sent: { url: string; status: CommitStatus }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      sent.push({ url, status: JSON.parse(String(init.body)) });
      return Response.json({ id: 1 }, { status: 201 });
    });
    try {
      saveGithubToken("ghp_token", "me");
      const { url, token, deploySecret } = agent.connection();
      const serverId = createServer({ name: "vps-1", url, token, deploySecret });
      const done = agent.state.deployments.find((d) => d.status === "succeeded")!;
      const preview = { serverId, project: "shop", name: "pr-12", repo: "acme/shop", domain: "pr-12.shop.example.com" };
      followPreview({ ...preview, sha: SHA, deploymentIds: [done.id] });
      followPreview({ ...preview, sha: NEXT, deploymentIds: ["d-not-there"] });
      await tickPreviewStatuses();
      expect(Object.fromEntries(sent.map((s) => [s.url, s.status.description]))).toEqual({
        [`https://api.github.com/repos/acme/shop/statuses/${SHA}`]: "The preview is online",
        [`https://api.github.com/repos/acme/shop/statuses/${NEXT}`]: "The preview was removed",
      });
      expect(db().prepare("SELECT count(*) AS n FROM preview_statuses").get()).toEqual({ n: 0 });
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      await agent.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("posting a commit status", () => {
  it("writes on the commit, and says which permission is missing without showing the token", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const status: CommitStatus = { state: "success", context: "c", description: "d", target_url: "https://x.example.com" };
    await postCommitStatus("acme/shop", SHA, status, "tok-1", { fetch: async (url, init) => (calls.push({ url, init }), Response.json({ id: 1 }, { status: 201 })) });
    expect(calls[0]).toMatchObject({ url: `https://api.github.com/repos/acme/shop/statuses/${SHA}`, init: { method: "POST", headers: { Authorization: "Bearer tok-1" } } });
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual(status);
    const refused = await postCommitStatus("acme/shop", SHA, status, "tok-1", { fetch: async () => new Response("{}", { status: 403 }) }).catch((e: unknown) => e as Error);
    expect(refused).toMatchObject({ status: 403, message: expect.stringContaining("Commit statuses") });
    expect((refused as Error).message).not.toContain("tok-1");
  });
});
