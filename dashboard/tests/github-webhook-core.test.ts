import { describe, expect, it } from "vitest";
import {
  PullRequestPayload,
  PushPayload,
  WorkflowRunPayload,
  acceptPull,
  acceptPush,
  acceptRun,
  dashboardOrigin,
  globMatches,
  planPull,
  planPush,
  planRun,
  previewName,
  pushedPaths,
  signBody,
  targetsFor,
  verifyAnySignature,
  verifySignature,
  webhookUrl,
  type AcceptedPush,
  type RepoTarget,
} from "@/lib/github-webhook-core";
import { environment, project, service, snapshot } from "./fixtures";

const SHA = "a".repeat(40);

const push = (over: Partial<PushPayload> = {}): PushPayload => ({ ref: "refs/heads/main", after: SHA, repository: { full_name: "Acme/Shop" }, ...over });
const accepted = (over: Partial<PushPayload> = {}): AcceptedPush => {
  const d = acceptPush(push(over));
  if (!d.accepted) throw new Error(d.reason);
  return d.push;
};

describe("the signature", () => {
  it("is GitHub's: sha256= and the hex HMAC of the raw bytes", () => {
    expect(signBody("s", "{}")).toBe("sha256=143ca8d517ba1b181025d732b1cf275d90104fca57bb02a565542978aa18c4b6");
    expect(verifySignature("s", "{}", signBody("s", "{}"))).toBe(true);
  });

  it("refuses another body, another secret and anything malformed, without throwing", () => {
    const header = signBody("s", "{}");
    expect(verifySignature("s", "{ }", header)).toBe(false);
    expect(verifySignature("t", "{}", header)).toBe(false);
    for (const bad of [null, undefined, "", "sha256=", "sha1=" + "0".repeat(40), "sha256=" + "z".repeat(64), header.slice(0, -2)]) expect(verifySignature("s", "{}", bad)).toBe(false);
  });

  it("is believed when any secret signed it", () => {
    const header = signBody("second", "body");
    expect(verifyAnySignature(["first", "second"], "body", header)).toBe(true);
    expect(verifyAnySignature(["first", "third"], "body", header)).toBe(false);
    expect(verifyAnySignature([], "body", header)).toBe(false);
  });
});

describe("a push", () => {
  it("is a branch moved to a full commit, with the time of the commit when GitHub gives one", () => {
    expect(accepted({ head_commit: { timestamp: "2026-11-20T10:00:00Z" } })).toEqual({ repo: "Acme/Shop", kind: "branch", name: "main", sha: SHA, committedAt: "2026-11-20T10:00:00Z", paths: null });
    expect(accepted({ head_commit: { timestamp: "yesterday" } })).not.toHaveProperty("committedAt");
  });

  it("can be a tag", () => {
    expect(accepted({ ref: "refs/tags/v1.2.0" })).toMatchObject({ kind: "tag", name: "v1.2.0" });
  });

  it("is ignored when it deletes a ref, is not to a branch or a tag, or names no full commit", () => {
    const reason = (p: PushPayload) => {
      const d = acceptPush(p);
      return d.accepted ? "accepted" : d.reason;
    };
    expect(reason(push({ deleted: true }))).toMatch(/deletes/);
    expect(reason(push({ after: "0".repeat(40) }))).toMatch(/deletes/);
    expect(reason(push({ ref: "refs/notes/x" }))).toMatch(/not to a branch or a tag/);
    expect(reason(push({ ref: "refs/heads/" }))).toMatch(/no branch name/);
    expect(reason(push({ after: "abc1234" }))).toMatch(/full commit/);
  });

  it("lists the files its commits touched, or says it cannot when GitHub's limit may have cut the list", () => {
    expect(pushedPaths([{ added: ["a.ts"], modified: ["a.ts", "b.ts"], removed: null }, { removed: ["c.ts"] }])).toEqual(["a.ts", "b.ts", "c.ts"]);
    expect(pushedPaths(undefined)).toBeNull();
    expect(pushedPaths([])).toBeNull();
    expect(pushedPaths(Array.from({ length: 20 }, () => ({ added: ["x"] })))).toBeNull();
  });

  it("reads a payload whose commits have a shape it does not know as 'no files said'", () => {
    const parsed = PushPayload.parse({ ref: "refs/heads/main", after: SHA, repository: { full_name: "a/b" }, commits: "nonsense" });
    expect(parsed.commits).toBeUndefined();
  });
});

describe("globs", () => {
  it("match a branch, a tag or a file: * within a segment, ** across segments", () => {
    expect(globMatches("main", "main")).toBe(true);
    expect(globMatches("release/*", "release/1.0")).toBe(true);
    expect(globMatches("release/*", "release/1.0/hotfix")).toBe(false);
    expect(globMatches("v*", "v1.2.3")).toBe(true);
    expect(globMatches("src/**", "src/a/b.ts")).toBe(true);
    expect(globMatches("**/x.ts", "x.ts")).toBe(true);
    expect(globMatches("**/x.ts", "a/b/x.ts")).toBe(true);
    expect(globMatches("*.md", "docs/a.md")).toBe(false);
  });

  it("treat the rest literally: a dot is a dot", () => {
    expect(globMatches("a.b", "axb")).toBe(false);
    expect(globMatches("a+b", "a+b")).toBe(true);
  });
});

/** A project of server s1 that names the repository as its source. */
function declared(over: Parameters<typeof project>[0] = {}, serverName = "vps-1") {
  const snap = snapshot({
    server: { id: serverName === "vps-1" ? "s1" : "s2", name: serverName, url: "https://x", transport: "direct", serves: true, canDeploy: true },
    projects: [
      project({
        source: { provider: "github", repo: "acme/shop", branch: "main", hosts: [] },
        environments: [environment({ name: "production" }), environment({ name: "staging" })],
        services: [
          service({ service: "web", env: "production", triggers: { manual: false, push: true, push_branches: [], push_paths: [], pull_request: false } }),
          service({ service: "web", env: "staging", triggers: { manual: false, push: true, push_branches: ["develop", "release/*"], push_paths: [], pull_request: false } }),
          service({ service: "worker", env: "production", triggers: { manual: true, push: false, push_branches: [], push_paths: [], pull_request: false } }),
        ],
        ...over,
      }),
    ],
  });
  return snap;
}

describe("which projects a repository concerns", () => {
  it("are the enabled ones whose source names it, in any letter case, on every server that holds them", () => {
    const targets = targetsFor([declared(), declared({}, "vps-2"), snapshot({ projects: [project({ name: "other" })] })], "ACME/Shop");
    expect(targets.map((t) => [t.serverName, t.project])).toEqual([["vps-1", "shop"], ["vps-2", "shop"]]);
    expect(targetsFor([declared({ enabled: false })], "acme/shop")).toEqual([]);
  });

  it("carry the services of declared environments only, the templates and the previews that exist", () => {
    const [t] = targetsFor(
      [
        declared({
          environments: [
            environment({ name: "production" }),
            environment({ name: "preview", kind: "template", per: "pull_request", services: ["web"] }),
            environment({ name: "pr-7", kind: "instance", template: "preview" }),
          ],
          services: [service({ service: "web" }), service({ service: "web", env: "pr-7" }), service({ service: "off", enabled: false })],
        }),
      ],
      "acme/shop",
    );
    expect(t.services.map((s) => `${s.service}@${s.env}`)).toEqual(["web@production"]);
    expect(t.templates).toEqual([{ name: "preview", services: ["web"] }]);
    expect(t.previews).toEqual(["pr-7"]);
    expect(t.branch).toBe("main");
  });
});

describe("what a push deploys", () => {
  const targets = (): RepoTarget[] => targetsFor([declared()], "acme/shop");

  it("is each service whose push trigger matches: its own branches, or the project's source branch", () => {
    const plan = planPush(targets(), accepted());
    expect(plan.actions).toMatchObject([{ kind: "deploy", serverId: "s1", project: "shop", service: "web", env: "production", sha: SHA, branch: "main", trigger: "push" }]);
    expect(plan.skipped).toEqual([{ serverName: "vps-1", project: "shop", service: "web@staging", reason: "main is not one of its branches" }]);
  });

  it("matches a branch glob, and carries the commit's time", () => {
    const plan = planPush(targets(), accepted({ ref: "refs/heads/release/2.0", head_commit: { timestamp: "2026-11-20T10:00:00Z" } }));
    expect(plan.actions).toMatchObject([{ service: "web", env: "staging", branch: "release/2.0", committedAt: "2026-11-20T10:00:00Z" }]);
  });

  it("never deploys a service without a push trigger, whatever the branch", () => {
    const plan = planPush(targets(), accepted({ ref: "refs/heads/develop" }));
    expect(plan.actions.map((a) => a.kind === "deploy" && a.service)).toEqual(["web"]);
    expect(plan.actions.some((a) => a.kind === "deploy" && a.service === "worker")).toBe(false);
  });

  it("asks for a changed file to match the paths of the trigger, and deploys when the files are not known", () => {
    const withPaths = targetsFor(
      [declared({ services: [service({ service: "web", triggers: { manual: false, push: true, push_branches: [], push_paths: ["web/**", "package.json"], pull_request: false } })] })],
      "acme/shop",
    );
    expect(planPush(withPaths, accepted({ commits: [{ modified: ["docs/readme.md"] }] })).actions).toEqual([]);
    expect(planPush(withPaths, accepted({ commits: [{ modified: ["docs/readme.md"] }] })).skipped[0]!.reason).toBe("no changed file matches its paths");
    expect(planPush(withPaths, accepted({ commits: [{ modified: ["web/src/app.ts"] }] })).actions).toHaveLength(1);
    expect(planPush(withPaths, accepted()).actions).toHaveLength(1);
  });

  it("says why a push trigger with no branch and a source with none matches nothing", () => {
    const t = targetsFor([declared({ source: { provider: "github", repo: "acme/shop", hosts: [] } })], "acme/shop");
    expect(planPush(t, accepted()).skipped[0]!.reason).toMatch(/names no branch/);
  });

  it("deploys the services whose tag glob matches a tag, and only those", () => {
    const tagged = targetsFor([declared({ services: [service({ service: "web", triggers: { manual: false, push: false, push_branches: [], push_paths: [], pull_request: false, tag: "v*" } }), service({ service: "api" })] })], "acme/shop");
    expect(planPush(tagged, accepted({ ref: "refs/tags/v1.0.0" })).actions).toMatchObject([{ kind: "deploy", service: "web", sha: SHA, trigger: "tag" }]);
    expect(planPush(tagged, accepted({ ref: "refs/tags/v1.0.0" })).actions[0]).not.toHaveProperty("branch");
    expect(planPush(tagged, accepted({ ref: "refs/tags/nightly" })).skipped[0]!.reason).toBe("the tag nightly does not match v*");
    expect(planPush(tagged, accepted()).actions).toEqual([]);
  });

  it("keys each deployment by the commit and the environment, so a redelivery under another id is the same event", () => {
    const [a] = planPush(targets(), accepted()).actions;
    expect(a).toMatchObject({ runKey: `acme/shop#push#${SHA}#production` });
  });
});

const run = (over: Record<string, unknown> = {}): WorkflowRunPayload =>
  WorkflowRunPayload.parse({
    action: "completed",
    repository: { full_name: "acme/shop" },
    workflow_run: { id: 77, run_attempt: 2, name: "CI", path: ".github/workflows/ci.yml", conclusion: "success", event: "push", head_sha: SHA, head_branch: "main", head_repository: { full_name: "Acme/Shop" }, ...over },
  });

describe("a finished CI run", () => {
  it("can deploy when it succeeded on a branch of the repository itself, and is keyed by its id and attempt", () => {
    const d = acceptRun(run());
    expect(d).toEqual({ accepted: true, run: { repo: "acme/shop", branch: "main", sha: SHA, workflows: ["CI", "ci.yml"], runKey: "acme/shop#77#2" } });
  });

  it.each([
    [{ conclusion: "failure" }, /did not succeed/],
    [{ conclusion: null }, /did not succeed/],
    [{ event: "pull_request" }, /pull request/],
    [{ event: "pull_request_target" }, /pull request/],
    [{ head_repository: { full_name: "evil/shop" } }, /fork/],
    [{ head_repository: null }, /fork/],
    [{ head_sha: "abc1234" }, /full commit/],
    [{ head_branch: null }, /not on a branch/],
    [{ name: null, path: null }, /no workflow/],
  ])("is ignored when %j", (over, reason) => {
    const d = acceptRun(run(over));
    expect(d.accepted).toBe(false);
    expect(d.accepted ? "" : d.reason).toMatch(reason);
  });

  it("is ignored until it completes", () => {
    expect(acceptRun({ ...run(), action: "requested" }).accepted).toBe(false);
  });

  it("deploys the services whose workflow trigger names it, by display name or file, on the branch of the source", () => {
    const wf = (workflow: string) => service({ service: "web", triggers: { manual: false, push: false, push_branches: [], push_paths: [], pull_request: false, workflow } });
    const decision = acceptRun(run());
    if (!decision.accepted) throw new Error("accepted");
    for (const name of ["CI", "ci.yml"]) {
      const t = targetsFor([declared({ services: [wf(name), service({ service: "other" })] })], "acme/shop");
      expect(planRun(t, decision.run).actions).toMatchObject([{ kind: "deploy", service: "web", sha: SHA, branch: "main", trigger: "workflow", runKey: "acme/shop#77#2#production" }]);
    }
    expect(planRun(targetsFor([declared({ services: [wf("release")] })], "acme/shop"), decision.run).actions).toEqual([]);
    const elsewhere = acceptRun(run({ head_branch: "feature" }));
    if (!elsewhere.accepted) throw new Error("accepted");
    const plan = planRun(targetsFor([declared({ services: [wf("CI")] })], "acme/shop"), elsewhere.run);
    expect(plan.actions).toEqual([]);
    expect(plan.skipped[0]!.reason).toBe("the run is on feature, the project's source is main");
  });
});

const pull = (action: string, over: Record<string, unknown> = {}): PullRequestPayload =>
  PullRequestPayload.parse({
    action,
    repository: { full_name: "acme/shop" },
    pull_request: { number: 12, head: { sha: SHA, ref: "feature", repo: { full_name: "acme/shop" } }, base: { ref: "main", repo: { full_name: "acme/shop" } }, ...over },
  });

describe("a pull request", () => {
  it("opened, reopened or pushed to asks for a preview of its head", () => {
    for (const action of ["opened", "reopened", "synchronize"]) {
      expect(acceptPull(pull(action))).toEqual({ accepted: true, pull: { action: "preview", repo: "acme/shop", number: 12, sha: SHA, headBranch: "feature", base: "main" } });
    }
  });

  it("closed asks for the removal of its preview, even when its head is gone", () => {
    expect(acceptPull(pull("closed", { head: null }))).toEqual({ accepted: true, pull: { action: "remove", repo: "acme/shop", number: 12, base: "main" } });
  });

  it("is ignored from a fork, with an out-of-range number, with no full commit, no base, or for any other action", () => {
    const reason = (p: PullRequestPayload) => {
      const d = acceptPull(p);
      return d.accepted ? "accepted" : d.reason;
    };
    expect(reason(pull("opened", { head: { sha: SHA, ref: "x", repo: { full_name: "evil/shop" } } }))).toMatch(/fork/);
    expect(reason(pull("opened", { head: { sha: SHA, ref: "x", repo: null } }))).toMatch(/fork/);
    expect(reason(pull("opened", { number: 0 }))).toMatch(/out of range/);
    expect(reason(pull("opened", { number: 1_000_000 }))).toMatch(/out of range/);
    expect(reason(pull("opened", { head: { sha: "abc", ref: "x", repo: { full_name: "acme/shop" } } }))).toMatch(/full commit/);
    expect(reason(pull("opened", { base: { ref: null, repo: { full_name: "acme/shop" } } }))).toMatch(/base branch/);
    expect(reason(pull("labeled"))).toMatch(/only opened/);
  });

  const templated = (over: Parameters<typeof project>[0] = {}, snap = declared) =>
    targetsFor(
      [
        snap({
          environments: [environment({ name: "production" }), environment({ name: "preview", kind: "template", per: "pull_request", services: ["api", "web"] }), environment({ name: "pr-12", kind: "instance", template: "preview" })],
          services: [service({ service: "web" }), service({ service: "api" }), service({ service: "db", kind: "database" })],
          ...over,
        }),
      ],
      "acme/shop",
    );

  it("creates the preview in the project's template, deploying every service the template lists at the head commit", () => {
    const d = acceptPull(pull("synchronize"));
    if (!d.accepted) throw new Error("accepted");
    const plan = planPull(templated(), d.pull);
    expect(plan.actions).toEqual([
      { kind: "preview", serverId: "s1", serverName: "vps-1", project: "shop", template: "preview", name: "pr-12", services: ["api", "web"], sha: SHA, headBranch: "feature", runKey: `acme/shop#pr12#${SHA}` },
    ]);
  });

  it("does nothing for a project without a template, and says why for the cases that are a mistake in the file", () => {
    const d = acceptPull(pull("opened"));
    if (!d.accepted) throw new Error("accepted");
    expect(planPull(targetsFor([declared()], "acme/shop"), d.pull)).toEqual({ actions: [], skipped: [] });
    const empty = templated({ environments: [environment({ name: "preview", kind: "template", per: "pull_request", services: [] })] });
    expect(planPull(empty, d.pull)).toMatchObject({ actions: [], skipped: [{ reason: "it has no service to deploy in a preview" }] });
    const two = templated({
      environments: [environment({ name: "a", kind: "template", per: "pull_request" }), environment({ name: "b", kind: "template", per: "pull_request" })],
    });
    expect(planPull(two, d.pull).skipped[0]!.reason).toMatch(/several environments/);
    const other = acceptPull(pull("opened", { base: { ref: "develop", repo: { full_name: "acme/shop" } } }));
    if (!other.accepted) throw new Error("accepted");
    expect(planPull(templated(), other.pull).skipped[0]!.reason).toBe("the pull request merges into develop, the project's source is main");
  });

  it("removes the preview where it exists, and nowhere else", () => {
    const d = acceptPull(pull("closed"));
    if (!d.accepted) throw new Error("accepted");
    expect(planPull(templated(), d.pull).actions).toEqual([{ kind: "remove", serverId: "s1", serverName: "vps-1", project: "shop", name: "pr-12" }]);
    const none = targetsFor([declared({ environments: [environment({ name: "production" }), environment({ name: "preview", kind: "template", per: "pull_request" })] })], "acme/shop");
    expect(planPull(none, d.pull).actions).toEqual([]);
  });

  it("names a preview as the agent does", () => {
    expect(previewName(12)).toBe("pr-12");
  });
});

describe("where the dashboard is reached from", () => {
  const args = { publicUrl: null, host: "keelson.example.com", forwardedHost: null, forwardedProto: null, trustProxy: false, secure: true };

  it("is the public URL when set, otherwise the request's own host", () => {
    expect(dashboardOrigin({ ...args, publicUrl: new URL("https://public.example.com/x") })).toBe("https://public.example.com");
    expect(dashboardOrigin(args)).toBe("https://keelson.example.com");
    expect(webhookUrl(args)).toBe("https://keelson.example.com/api/webhooks/github");
  });

  it("trusts a forwarded host only behind a trusted proxy, and reaches loopback directly over http", () => {
    expect(dashboardOrigin({ ...args, forwardedHost: "evil.example.com" })).toBe("https://keelson.example.com");
    expect(dashboardOrigin({ ...args, trustProxy: true, forwardedHost: "front.example.com", forwardedProto: "https" })).toBe("https://front.example.com");
    expect(dashboardOrigin({ ...args, host: "localhost:3000" })).toBe("http://localhost:3000");
  });

  it("is unknown without a usable host", () => {
    expect(dashboardOrigin({ ...args, host: null })).toBeNull();
    expect(dashboardOrigin({ ...args, host: "bad host/x" })).toBeNull();
    expect(webhookUrl({ ...args, host: null })).toBeNull();
  });
});
