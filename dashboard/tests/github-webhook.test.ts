import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Agent } from "undici";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AgentClient } from "@/lib/agent";
import { toView, type HandoffRow } from "@/lib/handoff-core";
import type { HandoffHost, HandoffRequest, OpAuditEntry } from "@/lib/ops/context";
import { failure, ok } from "@/lib/ops/result";
import type { FollowedPreview } from "@/lib/preview-status";
import { MAX_BODY_BYTES, signBody } from "@/lib/github-webhook-core";
import { FakeAgent } from "./fake-agent";
import { environment, meta, project, service, snapshot } from "./fixtures";

const dir = mkdtempSync(path.join(tmpdir(), "keelson-webhook-"));
process.env.KEELSON_DASHBOARD_DATA_DIR = dir;

const { db } = await import("@/lib/db");
const { handleGithubWebhook } = await import("@/lib/github-webhook");
const { recentDeliveries, recentPreviewDeliveries } = await import("@/lib/webhook-deliveries");

const pool = new Agent();
let fake: FakeAgent;
let audits: OpAuditEntry[];
let followed: FollowedPreview[];
/** Delivery ids are made per test: the fake agent answers a repeated idempotency key with the first answer, across tests. */
let prefix = 0;
const SECRET = "whsec_test";
const HANDOFF_ROW: HandoffRow = {
  id: "h-0123456789ab",
  createdAt: 1,
  updatedAt: 1,
  servingServerId: "s1",
  servingServerName: "vps-1",
  builderServerId: "b1",
  builderServerName: "humand",
  project: "shop",
  service: "web",
  env: "production",
  sha: "a".repeat(40),
  branch: "main",
  committedAt: null,
  trigger: "push",
  actor: "github-webhook",
  requestKey: null,
  builderDeploymentId: "d-9",
  servingDeploymentId: null,
  version: null,
  status: "building",
  error: null,
};
const SHA = "a".repeat(40);
const NEXT = "c".repeat(40);

beforeAll(async () => {
  fake = await FakeAgent.start({ name: "vps-1" });
});
afterAll(async () => {
  await pool.close();
  await fake.close();
  rmSync(dir, { recursive: true, force: true });
});

const push = (extra: Record<string, unknown> = {}) => ({ ref: "refs/heads/main", after: SHA, repository: { full_name: "acme/shop" }, head_commit: { timestamp: "2026-11-20T10:00:00Z" }, ...extra });

beforeEach(() => {
  db().exec("DELETE FROM webhook_deliveries");
  audits = [];
  followed = [];
  prefix += 1;
  fake.requests.length = 0;
  fake.setDown(false);
  fake.autoFinish(true);
  fake.state.deployments = [];
  fake.state.projects = [
    project({
      source: { provider: "github", repo: "acme/shop", branch: "main", hosts: [] },
      environments: [environment({ name: "production", services: ["db", "tick", "web", "worker"] }), environment({ name: "preview", kind: "template", per: "pull_request", services: ["web", "worker"] })],
      services: [
        service({ service: "web", triggers: { manual: false, push: true, push_branches: [], push_paths: [], pull_request: true, workflow: "CI" } }),
        service({ service: "worker", triggers: { manual: true, push: false, push_branches: [], push_paths: [], pull_request: false, tag: "v*" } }),
        service({ service: "db", kind: "database" }),
        service({ service: "tick", kind: "job" }),
      ],
    }),
  ];
});

/** What the handler is given: the fake agent's projects as a snapshot, an operations context per server, a fixed clock. */
const deps = (over: Partial<Parameters<typeof handleGithubWebhook>[1]> = {}): NonNullable<Parameters<typeof handleGithubWebhook>[1]> => ({
  secrets: () => [SECRET],
  snapshots: async () => [snapshot({ server: meta({ id: "s1", name: "vps-1" }), projects: fake.state.projects })],
  context: (id) =>
    id === "s1" ? { agent: new AgentClient(fake.connection(), pool), server: { id: "s1", name: "vps-1" }, actor: "github-webhook", scope: "deploy", audit: (e) => audits.push(e) } : undefined,
  follow: (preview) => followed.push(preview),
  now: () => Date.parse("2026-11-20T12:00:00Z"),
  ...over,
});

function delivery(event: string, payload: unknown, over: { id?: string; rawId?: string; secret?: string; signature?: string | null; body?: string } = {}): Request {
  const body = over.body ?? JSON.stringify(payload);
  const id = over.rawId ?? `t${prefix}-${over.id ?? "first"}`;
  const headers: Record<string, string> = { "content-type": "application/json", "x-github-event": event, "x-github-delivery": id };
  if (over.signature !== null) headers["x-hub-signature-256"] = over.signature ?? signBody(over.secret ?? SECRET, body);
  return new Request("https://keelson.example.com/api/webhooks/github", { method: "POST", headers, body });
}

const handle = async (event: string, payload: unknown, over: Parameters<typeof delivery>[2] = {}, d = deps()) => {
  const res = await handleGithubWebhook(delivery(event, payload, over), d);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

/** The deployments the agent accepted: a request it answered with an error did not start one. */
const deployments = () => fake.writes.filter((w) => w.method === "POST" && w.path.endsWith("/deployments") && w.status < 300).map((w) => JSON.parse(w.body) as Record<string, unknown>);

describe("who may call", () => {
  it("refuses everything while no webhook secret is configured", async () => {
    const out = await handle("push", push(), {}, deps({ secrets: () => [] }));
    expect(out.status).toBe(503);
    expect(deployments()).toEqual([]);
  });

  it("refuses a body that is not signed with one of the secrets, before reading it", async () => {
    for (const over of [{ signature: null }, { secret: "other" }, { signature: "sha256=" + "0".repeat(64) }]) {
      expect((await handle("push", push(), over)).status).toBe(401);
    }
    expect(deployments()).toEqual([]);
    expect(db().prepare("SELECT count(*) AS n FROM webhook_deliveries").get()).toEqual({ n: 0 });
  });

  it("believes any of the secrets: the App's and one set up by hand", async () => {
    const out = await handle("push", push(), { secret: "second" }, deps({ secrets: () => ["first", "second"] }));
    expect(out.status).toBe(200);
  });

  it("refuses a delivery larger than the limit", async () => {
    const big = JSON.stringify({ pad: "x".repeat(MAX_BODY_BYTES) });
    expect((await handle("push", null, { body: big })).status).toBe(413);
  });

  it("answers a ping, and ignores the events it does not use", async () => {
    expect(await handle("ping", { zen: "x" })).toEqual({ status: 200, body: { pong: true } });
    expect(await handle("issues", {})).toMatchObject({ status: 202, body: { ignored: "issues deliveries are not used" } });
  });

  it("refuses a delivery with no usable id or a payload it cannot read", async () => {
    expect((await handle("push", push(), { rawId: "x" })).status).toBe(400);
    expect((await handle("push", { nonsense: true })).body).toEqual({ error: "the push payload is not what was expected" });
    expect((await handle("push", null, { body: "not json" })).status).toBe(400);
  });
});

describe("a push", () => {
  it("deploys the service whose push trigger matches, through the deploy operation, and records it", async () => {
    const out = await handle("push", push());
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ event: "push", repo: "acme/shop", results: [{ server: "vps-1", project: "shop", target: "web@production", outcome: "deployed" }] });
    expect(deployments()).toEqual([{ sha: SHA, branch: "main", trigger: "push", committed_at: "2026-11-20T10:00:00Z" }]);
    expect(audits.map((a) => a.event)).toEqual(["deployment_deploy"]);
    expect(audits[0]).toMatchObject({ actor: "github-webhook" });
    const [row] = recentDeliveries("s1", { project: "shop", service: "web", env: "production" });
    expect(row).toMatchObject({ outcome: "deployed", sha: SHA, branch: "main", repo: "acme/shop", deploymentId: expect.stringMatching(/^d-/) });
  });

  it("says a commit of a service that builds on another server is being built, not deployed, and sends nothing to the serving agent", async () => {
    fake.state.projects[0].services[0].build_on = "humand";
    const started: HandoffRequest[] = [];
    const handoff: HandoffHost = {
      start: async (request) => {
        started.push(request);
        return ok(toView({ ...HANDOFF_ROW, sha: request.sha, trigger: request.trigger }));
      },
      cancel: async () => failure("not_found", "no", 404),
    };
    const base = deps();
    const out = await handle("push", push(), {}, deps({
        context: (id) => {
          const ctx = base.context(id);
          return ctx && { ...ctx, handoff };
        },
      }));

    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({
      results: [{ target: "web@production", outcome: "deployed", detail: `push of ${SHA.slice(0, 7)}: Building ${SHA.slice(0, 7)} on humand (h-0123456789ab)`, handoff: { id: "h-0123456789ab", builder: "humand", builder_deployment_id: "d-9" } }],
    });
    expect(out.body.results).not.toEqual([expect.objectContaining({ deployment_id: expect.anything() })]);
    expect(started).toMatchObject([{ builder: "humand", sha: SHA, branch: "main", trigger: "push", committedAt: "2026-11-20T10:00:00Z", actor: "github-webhook" }]);
    expect(deployments()).toEqual([]);
    expect(audits.map((a) => a.event)).toEqual(["handoff_start"]);
    // A redelivery does not build it a second time.
    const again = await handle("push", push());
    expect(again.body).toMatchObject({ results: [{ outcome: "skipped" }] });
  });

  it("does nothing for a branch the trigger does not name, and says so", async () => {
    const out = await handle("push", push({ ref: "refs/heads/feature" }));
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ results: [], skipped: [{ service: "web@production", reason: "feature is not one of its branches" }] });
    expect(deployments()).toEqual([]);
  });

  it("answers 202 for a repository no project declares, and for a push that deletes a branch", async () => {
    expect((await handle("push", push({ repository: { full_name: "acme/other" } }))).body).toEqual({ ignored: "no project declares this repository as its source" });
    expect((await handle("push", push({ deleted: true }))).status).toBe(202);
  });

  it("deploys the services whose tag glob matches a pushed tag", async () => {
    const out = await handle("push", push({ ref: "refs/tags/v1.4.0" }));
    expect(out.body).toMatchObject({ results: [{ target: "worker@production", outcome: "deployed" }] });
    expect(deployments()).toEqual([{ sha: SHA, trigger: "tag", committed_at: "2026-11-20T10:00:00Z" }]);
  });

  it("deploys once: GitHub's redelivery of the same id, and a new id for the same commit, are not a second deployment", async () => {
    await handle("push", push());
    const again = await handle("push", push());
    expect(again.body).toMatchObject({ results: [{ outcome: "skipped", detail: expect.stringContaining("already handled (deployed") }] });
    const renamed = await handle("push", push(), { id: "00000000-0000-0000-0000-000000000002" });
    expect(renamed.body).toMatchObject({ results: [{ outcome: "skipped" }] });
    expect(deployments()).toHaveLength(1);
  });

  it("deploys a later commit on the same branch", async () => {
    await handle("push", push());
    const next = await handle("push", push({ after: NEXT }), { id: "00000000-0000-0000-0000-000000000003" });
    expect(next.body).toMatchObject({ results: [{ outcome: "deployed" }] });
    expect(deployments().map((d) => d.sha)).toEqual([SHA, NEXT]);
  });

  it("answers 502 when the agent could not be asked, records the failure, and deploys on the redelivery", async () => {
    fake.setDown(true);
    const out = await handle("push", push());
    expect(out.status).toBe(502);
    expect(out.body).toMatchObject({ results: [{ outcome: "failed" }] });
    expect(recentDeliveries("s1", { project: "shop", service: "web", env: "production" })[0]).toMatchObject({ outcome: "failed" });
    expect(audits.at(-1)!.event).toBe("deployment_deploy_failed");
    fake.setDown(false);
    const redelivered = await handle("push", push());
    expect(redelivered.status).toBe(200);
    expect(redelivered.body).toMatchObject({ results: [{ outcome: "deployed" }] });
    expect(deployments()).toHaveLength(1);
  });

  it("records a refusal of the agent (a busy service) as a failure of that service only", async () => {
    fake.autoFinish(false);
    await handle("push", push());
    const out = await handle("push", push({ after: NEXT }), { id: "00000000-0000-0000-0000-000000000004" });
    expect(out.status).toBe(502);
    expect(out.body).toMatchObject({ results: [{ outcome: "failed", detail: expect.stringContaining("another deployment") }] });
  });
});

const run = (over: Record<string, unknown> = {}) => ({
  action: "completed",
  repository: { full_name: "acme/shop" },
  workflow_run: { id: 9, run_attempt: 1, name: "CI", path: ".github/workflows/ci.yml", conclusion: "success", event: "push", head_sha: SHA, head_branch: "main", head_repository: { full_name: "acme/shop" }, ...over },
});

describe("a finished CI run", () => {
  it("deploys the service whose workflow trigger names it, with the trigger the agent calls workflow", async () => {
    const out = await handle("workflow_run", run());
    expect(out.body).toMatchObject({ results: [{ target: "web@production", outcome: "deployed" }] });
    expect(deployments()).toEqual([{ sha: SHA, branch: "main", trigger: "workflow" }]);
  });

  it("does nothing for a failed run, a fork, or a workflow nothing names", async () => {
    expect((await handle("workflow_run", run({ conclusion: "failure" }))).status).toBe(202);
    expect((await handle("workflow_run", run({ head_repository: { full_name: "evil/shop" } }))).status).toBe(202);
    expect((await handle("workflow_run", run({ name: "Lint", path: ".github/workflows/lint.yml" }))).body).toMatchObject({ results: [] });
    expect(deployments()).toEqual([]);
  });

  it("deploys once per run, whatever the delivery id", async () => {
    await handle("workflow_run", run());
    const again = await handle("workflow_run", run(), { id: "00000000-0000-0000-0000-000000000005" });
    expect(again.body).toMatchObject({ results: [{ outcome: "skipped" }] });
    expect(deployments()).toHaveLength(1);
  });
});

const pull = (action: string, over: Record<string, unknown> = {}) => ({
  action,
  repository: { full_name: "acme/shop" },
  pull_request: { number: 12, head: { sha: SHA, ref: "feature", repo: { full_name: "acme/shop" } }, base: { ref: "main", repo: { full_name: "acme/shop" } }, ...over },
});

describe("a pull request", () => {
  it("creates the preview with every service of its template at the head commit, and records it under the preview's name", async () => {
    const out = await handle("pull_request", pull("opened"));
    expect(out.body).toMatchObject({ results: [{ target: "pr-12", outcome: "deployed", detail: `created at ${SHA.slice(0, 7)}` }] });
    const put = fake.writes.find((w) => w.method === "PUT" && w.path === "/v2/projects/shop/environments/12")!;
    expect(JSON.parse(put.body)).toEqual({ template: "preview", services: { web: { sha: SHA, branch: "feature" }, worker: { sha: SHA, branch: "feature" } } });
    expect(fake.state.projects[0]!.environments.some((e) => e.name === "pr-12" && e.kind === "instance")).toBe(true);
    expect(recentPreviewDeliveries("s1", "shop")[0]).toMatchObject({ env: "pr-12", service: "*", outcome: "deployed", sha: SHA });
    expect(audits.map((a) => a.event)).toEqual(["preview_put"]);
    expect(followed).toEqual([{ serverId: "s1", project: "shop", name: "pr-12", repo: "acme/shop", sha: SHA, domain: null, deploymentIds: [] }]);
  });

  it("has the pull request told when the server refuses the preview", async () => {
    const targets = await deps().snapshots();
    fake.state.projects[0]!.environments = [environment({ name: "production" })];
    const out = await handle("pull_request", pull("opened"), {}, deps({ snapshots: async () => structuredClone(targets).map((s) => ({ ...s, projects: s.projects.map((p) => ({ ...p, environments: [environment({ name: "preview", kind: "template", per: "pull_request", services: ["web"] })] })) })) }));
    expect(out).toMatchObject({ status: 502, body: { results: [{ outcome: "failed" }] } });
    expect(followed).toMatchObject([{ name: "pr-12", sha: SHA, deploymentIds: null }]);
  });

  it("renews the preview when the pull request is pushed to", async () => {
    await handle("pull_request", pull("opened"));
    fake.state.projects[0]!.environments.push(environment({ name: "pr-12", kind: "instance", template: "preview" }));
    const out = await handle("pull_request", pull("synchronize", { head: { sha: NEXT, ref: "feature", repo: { full_name: "acme/shop" } } }), { id: "00000000-0000-0000-0000-000000000006" });
    expect(out.body).toMatchObject({ results: [{ target: "pr-12", outcome: "deployed", detail: expect.stringContaining("updated at ccccccc") }] });
  });

  it("removes the preview when the pull request closes, and does nothing when there is none", async () => {
    expect((await handle("pull_request", pull("closed"))).body).toMatchObject({ results: [] });
    fake.state.projects[0]!.environments.push(environment({ name: "pr-12", kind: "instance", template: "preview" }));
    const out = await handle("pull_request", pull("closed"), { id: "00000000-0000-0000-0000-000000000007" });
    expect(out.body).toMatchObject({ results: [{ target: "pr-12", outcome: "deployed", detail: "removed" }] });
    expect(fake.state.projects[0]!.environments.some((e) => e.name === "pr-12")).toBe(false);
    expect(audits.map((a) => a.event)).toEqual(["preview_delete"]);
  });

  it("closing, reopening and closing again removes the preview each time", async () => {
    for (const id of ["00000000-0000-0000-0000-000000000008", "00000000-0000-0000-0000-000000000009"]) {
      fake.state.projects[0]!.environments.push(environment({ name: "pr-12", kind: "instance", template: "preview" }));
      expect((await handle("pull_request", pull("closed"), { id })).body).toMatchObject({ results: [{ outcome: "deployed" }] });
    }
  });

  it("never builds a pull request from a fork", async () => {
    const out = await handle("pull_request", pull("opened", { head: { sha: SHA, ref: "x", repo: { full_name: "evil/shop" } } }));
    expect(out.status).toBe(202);
    expect(fake.writes).toEqual([]);
  });

  it("does nothing for a project without a template", async () => {
    fake.state.projects[0]!.environments = [environment({ name: "production" })];
    expect((await handle("pull_request", pull("opened"))).body).toMatchObject({ results: [], skipped: [] });
  });
});
