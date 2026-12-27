/**
 * Pure rules of the GitHub webhook: checking GitHub's signature, reading a delivery, and deciding from what the servers
 * declare which services it deploys and which previews it creates or removes. No database, no network.
 *
 * What a repository deploys is not stored here: the project file says it (`source.repo`, and `on:` on the services), the
 * agent publishes it, and the fleet cache holds it. A delivery is matched to projects by repository, and to services by
 * the triggers they declare: `push` (branches, paths), `tag`, `workflow` and `pull_request` (a template environment).
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { CommitInfo } from "@/lib/github-core";
import type { ProjectView, ServiceView } from "@/contract/types";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";

/** The largest delivery accepted. GitHub's own limit is 25 MB, but the three events read here are a few tens of KB. */
export const MAX_BODY_BYTES = 1024 * 1024;

export const WEBHOOK_PATH = "/api/webhooks/github";

/** The signature GitHub puts in X-Hub-Signature-256 for a body: "sha256=" and the hex HMAC-SHA256 of the raw bytes. */
export function signBody(secret: string, body: Uint8Array | string): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

/** Whether the header is the signature of exactly these bytes under the secret. Constant time; false for any malformed header. */
export function verifySignature(secret: string, body: Uint8Array | string, header: string | null | undefined): boolean {
  if (!header || !/^sha256=[0-9a-fA-F]{64}$/.test(header)) return false;
  const given = Buffer.from(header.slice("sha256=".length), "hex");
  const expected = createHmac("sha256", secret).update(body).digest();
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Whether any of the secrets signed this body: every one is tried (no early exit), so the time says nothing about which matched. */
export function verifyAnySignature(secrets: readonly string[], body: Uint8Array | string, header: string | null | undefined): boolean {
  let any = false;
  for (const secret of secrets) any = verifySignature(secret, body, header) || any;
  return any;
}

// ---- What a delivery was --------------------------------------------------------------------------------------------------

/**
 * What a delivery did to a service. `pending`: claimed, being handled right now. `unknown`: kept for rows of an agent that
 * did not answer in time, which the schema allows.
 */
export type DeliveryOutcome = "pending" | "deployed" | "skipped" | "failed" | "unknown";

const SHA = /^[0-9a-f]{40}$/;
const ZERO_SHA = /^0{40}$/;
const Repo = z.object({ full_name: z.string() });

/** The largest pull request number the agent accepts. */
export const MAX_PULL_REQUEST = 999999;

/** Whether a string is an instant the agent will accept (RFC 3339, as GitHub writes commit timestamps). */
export function isInstant(value: string | null | undefined): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(value) && !Number.isNaN(Date.parse(value));
}

/** The name of the preview of a pull request, as the agent names it. */
export const previewName = (pr: number): string => `pr-${pr}`;

// ---- Push -----------------------------------------------------------------------------------------------------------------

/** The commit a delivery is about. Its time is what the lead time of a change is measured from; its message and author are what people know it by, and a shape GitHub changes there must not refuse the delivery. */
const HeadCommit = z
  .object({
    timestamp: z.string().nullish(),
    message: z.string().nullish().catch(undefined),
    author: z.object({ name: z.string().nullish(), username: z.string().nullish() }).nullish().catch(undefined),
  })
  .nullish();

/** What a commit is called, from the delivery that tells of it; undefined when it does not say. */
export function commitTold(head: z.infer<typeof HeadCommit>): CommitInfo | undefined {
  if (!head?.message?.trim()) return undefined;
  return { message: head.message.trim(), author: head.author?.username ?? head.author?.name ?? "", date: head.timestamp ?? "" };
}

export const PushPayload = z.object({
  ref: z.string(),
  after: z.string(),
  deleted: z.boolean().nullish(),
  repository: Repo,
  head_commit: HeadCommit,
  /** The files each commit touched (at most the first 20 commits). Only `on.push.paths` reads them, so a shape GitHub changes must not refuse the delivery: it reads as "not said". */
  commits: z
    .array(z.object({ added: z.array(z.string()).nullish(), modified: z.array(z.string()).nullish(), removed: z.array(z.string()).nullish() }))
    .nullish()
    .catch(undefined),
});
export type PushPayload = z.infer<typeof PushPayload>;

/** A branch or a tag moved to a commit. */
export interface AcceptedPush {
  repo: string;
  /** "branch" for refs/heads/*, "tag" for refs/tags/*. */
  kind: "branch" | "tag";
  /** The branch or tag name, without its prefix. */
  name: string;
  sha: string;
  /** When the commit was made (RFC 3339), when the payload said. */
  committedAt?: string;
  /** Every file the push touched; null when the payload does not say (no commits listed, or GitHub's limit of 20 was reached so more may have been left out). */
  paths: string[] | null;
}

export type PushDecision = { accepted: true; push: AcceptedPush } | { accepted: false; reason: string };

const BRANCH_REF = "refs/heads/";
const TAG_REF = "refs/tags/";

/** GitHub lists at most this many commits of a push in the payload; a push that lists them all may have had more. */
const PUSH_COMMIT_LIMIT = 20;

/** The files a push touched (added, modified or removed by any listed commit), or null when the payload cannot say which. */
export function pushedPaths(commits: PushPayload["commits"]): string[] | null {
  if (!commits || commits.length === 0 || commits.length >= PUSH_COMMIT_LIMIT) return null;
  return [...new Set(commits.flatMap((c) => [...(c.added ?? []), ...(c.modified ?? []), ...(c.removed ?? [])]))];
}

/** Whether a push can deploy at all: it moves a branch or a tag (not deleting it) to a full commit. The reason is safe to show to the caller. */
export function acceptPush(payload: PushPayload): PushDecision {
  const kind = payload.ref.startsWith(BRANCH_REF) ? "branch" : payload.ref.startsWith(TAG_REF) ? "tag" : null;
  if (kind === null) return { accepted: false, reason: "the push is not to a branch or a tag" };
  const name = payload.ref.slice(kind === "branch" ? BRANCH_REF.length : TAG_REF.length);
  if (name === "") return { accepted: false, reason: "the push has no branch name" };
  if (payload.deleted === true || ZERO_SHA.test(payload.after)) return { accepted: false, reason: "the push deletes the ref" };
  if (!SHA.test(payload.after)) return { accepted: false, reason: "the push has no full commit SHA" };
  return {
    accepted: true,
    push: {
      repo: payload.repository.full_name,
      kind,
      name,
      sha: payload.after,
      ...(isInstant(payload.head_commit?.timestamp) ? { committedAt: payload.head_commit.timestamp } : {}),
      paths: pushedPaths(payload.commits),
    },
  };
}

// ---- Workflow run ---------------------------------------------------------------------------------------------------------

/** The part of a `workflow_run` delivery the decision needs. */
export const WorkflowRunPayload = z.object({
  action: z.string(),
  repository: Repo,
  workflow_run: z.object({
    id: z.number().int(),
    run_attempt: z.number().int().positive().nullish(),
    name: z.string().nullish(),
    /** The workflow's file ("ci.yml"), which a project file may name instead of the display name. */
    path: z.string().nullish(),
    conclusion: z.string().nullish(),
    event: z.string(),
    head_sha: z.string(),
    head_branch: z.string().nullish(),
    head_repository: Repo.nullish(),
    head_commit: HeadCommit,
  }),
});
export type WorkflowRunPayload = z.infer<typeof WorkflowRunPayload>;

/** A finished, successful run of a workflow on a branch of the repository itself: the thing that can trigger a deployment. */
export interface AcceptedRun {
  repo: string;
  branch: string;
  sha: string;
  /** The workflow's display name and its file name, either of which a trigger may name. */
  workflows: string[];
  committedAt?: string;
  /** Identifies the run itself (repository, run id, attempt): every delivery of that run shares it. */
  runKey: string;
}

export type RunDecision = { accepted: true; run: AcceptedRun } | { accepted: false; reason: string };

const PULL_REQUEST_EVENTS: Record<string, true> = { pull_request: true, pull_request_target: true };

/** Whether a run can trigger a deployment at all: it completed with success, did not come from a pull request or a fork, and names a full commit. */
export function acceptRun(payload: WorkflowRunPayload): RunDecision {
  const run = payload.workflow_run;
  if (payload.action !== "completed") return { accepted: false, reason: "the run has not completed" };
  if (run.conclusion !== "success") return { accepted: false, reason: "the run did not succeed" };
  if (Object.hasOwn(PULL_REQUEST_EVENTS, run.event)) return { accepted: false, reason: "pull request runs never deploy" };
  if (run.head_repository?.full_name.toLowerCase() !== payload.repository.full_name.toLowerCase()) return { accepted: false, reason: "the run comes from a fork" };
  if (!SHA.test(run.head_sha)) return { accepted: false, reason: "the run has no full commit SHA" };
  if (!run.head_branch) return { accepted: false, reason: "the run is not on a branch" };
  const file = run.path?.split("/").pop();
  const workflows = [run.name, file].filter((w): w is string => typeof w === "string" && w !== "");
  if (workflows.length === 0) return { accepted: false, reason: "the run names no workflow" };
  return {
    accepted: true,
    run: {
      repo: payload.repository.full_name,
      branch: run.head_branch,
      sha: run.head_sha,
      workflows,
      ...(isInstant(run.head_commit?.timestamp) ? { committedAt: run.head_commit.timestamp } : {}),
      runKey: `${payload.repository.full_name.toLowerCase()}#${run.id}#${run.run_attempt ?? 1}`,
    },
  };
}

// ---- Pull request ---------------------------------------------------------------------------------------------------------

export const PullRequestPayload = z.object({
  action: z.string(),
  repository: Repo,
  pull_request: z.object({
    number: z.number().int(),
    head: z.object({ sha: z.string().nullish(), ref: z.string().nullish(), repo: Repo.nullish() }).nullish(),
    base: z.object({ ref: z.string().nullish(), repo: Repo.nullish() }).nullish(),
  }),
});
export type PullRequestPayload = z.infer<typeof PullRequestPayload>;

export const validPullRequest = (n: number): boolean => Number.isInteger(n) && n >= 1 && n <= MAX_PULL_REQUEST;

/** What a pull request event asks for: a preview of its head, or the removal of the preview. */
export type AcceptedPull =
  | { action: "preview"; repo: string; number: number; sha: string; headBranch: string | null; base: string }
  | { action: "remove"; repo: string; number: number; base: string | null };

export type PullDecision = { accepted: true; pull: AcceptedPull } | { accepted: false; reason: string };

const PREVIEW_ACTIONS: Record<string, true> = { opened: true, reopened: true, synchronize: true };

/**
 * Whether a pull request event does anything: opened, reopened or pushed to creates (or renews) a preview, closed removes it.
 * A head in another repository (a fork) never builds: its code is not the repository's. The reason is safe to show.
 */
export function acceptPull(payload: PullRequestPayload): PullDecision {
  const { pull_request: pull } = payload;
  if (!validPullRequest(pull.number)) return { accepted: false, reason: "the pull request number is out of range" };
  const repo = payload.repository.full_name;
  if (payload.action === "closed") return { accepted: true, pull: { action: "remove", repo, number: pull.number, base: pull.base?.ref ?? null } };
  if (!Object.hasOwn(PREVIEW_ACTIONS, payload.action)) return { accepted: false, reason: "only opened, reopened, updated and closed pull requests matter" };
  const lower = repo.toLowerCase();
  const head = pull.head?.repo?.full_name.toLowerCase();
  const baseRepo = pull.base?.repo?.full_name.toLowerCase() ?? lower;
  if (head === undefined || head !== lower || baseRepo !== lower) return { accepted: false, reason: "the pull request comes from a fork" };
  const sha = pull.head?.sha;
  if (!sha || !SHA.test(sha)) return { accepted: false, reason: "the pull request has no full commit SHA" };
  if (!pull.base?.ref) return { accepted: false, reason: "the pull request has no base branch" };
  return { accepted: true, pull: { action: "preview", repo, number: pull.number, sha, headBranch: pull.head?.ref ?? null, base: pull.base.ref } };
}

// ---- Globs ----------------------------------------------------------------------------------------------------------------

const escapeRegExp = (text: string): string => text.replace(/[.+^${}()|[\]\\?]/g, "\\$&");

/**
 * A glob as a regular expression: `*` is any run of characters inside one path segment, `**` any run across segments. A `**`
 * followed by a slash also stands for no directory at all, so that `**` + `/x.ts` matches `x.ts` as well as `a/b/x.ts`.
 * Everything else is literal.
 */
function globRegExp(glob: string): RegExp {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    if (glob.startsWith("**/", i)) {
      out += "(?:.*/)?";
      i += 2;
    } else if (glob.startsWith("**", i)) {
      out += ".*";
      i += 1;
    } else if (glob[i] === "*") out += "[^/]*";
    else out += escapeRegExp(glob[i]);
  }
  return new RegExp(`^${out}$`);
}

/** Whether a name (a branch, a tag, a changed file) matches a glob of a trigger. */
export const globMatches = (glob: string, name: string): boolean => globRegExp(glob).test(name);

// ---- Which projects and services a delivery concerns ------------------------------------------------------------------------

/** One project of one server whose file names the repository as its source. */
export interface RepoTarget {
  serverId: string;
  serverName: string;
  project: string;
  /** source.branch: the branch a trigger without branches means. */
  branch: string | undefined;
  /** The services that apply to the server, in declared environments (a preview's own are not listed: a preview follows its template). */
  services: ServiceView[];
  /** The environments that generate one environment per pull request, each with the services a preview deploys. */
  templates: { name: string; services: string[] }[];
  /** The names of the previews that exist (`pr-<n>`). */
  previews: string[];
}

const sameRepo = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

function targetOf(snapshot: ServerSnapshot, p: ProjectView): RepoTarget {
  const kind = new Map(p.environments.map((e) => [e.name, e.kind]));
  return {
    serverId: snapshot.server.id,
    serverName: snapshot.server.name,
    project: p.name,
    branch: p.source?.branch || undefined,
    services: p.services.filter((s) => s.enabled && kind.get(s.env) === "declared"),
    templates: p.environments.filter((e) => e.kind === "template" && e.enabled).map((e) => ({ name: e.name, services: e.services })),
    previews: p.environments.filter((e) => e.kind === "instance").map((e) => e.name),
  };
}

/**
 * The index from a repository to what declares it: every enabled project of every server whose `source.repo` is this
 * repository (any letter case). Rebuilt from the snapshots at each delivery: the cache is the index, so there is nothing to
 * keep in step.
 */
export function targetsFor(snapshots: readonly ServerSnapshot[], repo: string): RepoTarget[] {
  return snapshots.flatMap((snapshot) => snapshot.projects.filter((p) => p.enabled && p.source?.repo && sameRepo(p.source.repo, repo)).map((p) => targetOf(snapshot, p)));
}

/** One deployment a delivery asks for. */
export interface DeployAction {
  kind: "deploy";
  serverId: string;
  serverName: string;
  project: string;
  service: string;
  env: string;
  sha: string;
  /** Absent for a tag. */
  branch?: string;
  trigger: "push" | "tag" | "workflow";
  committedAt?: string;
  /** The key that makes a second delivery of the same event the same deployment: the run key of the event. */
  runKey: string;
}

/** A preview a delivery asks to create or renew. */
export interface PreviewAction {
  kind: "preview";
  serverId: string;
  serverName: string;
  project: string;
  template: string;
  /** `pr-<n>`. */
  name: string;
  /** Every service of the project, each deployed at this commit: a pull request environment deploys all its services together. */
  services: string[];
  sha: string;
  headBranch: string | null;
  runKey: string;
}

/** A preview a delivery asks to remove. It has no event key: closing, reopening and closing again are three removals, each its own delivery. */
export interface RemoveAction {
  kind: "remove";
  serverId: string;
  serverName: string;
  project: string;
  name: string;
}

export type Action = DeployAction | PreviewAction | RemoveAction;

/** Something the delivery matched that does nothing, and why: shown in the answer, so a missed deploy is explained. */
export interface Skipped {
  serverName: string;
  project: string;
  service?: string;
  reason: string;
}

export interface Plan {
  actions: Action[];
  skipped: Skipped[];
}

/** The branches a service's push trigger means: its own list, or the project's source branch. */
const branchesOf = (s: ServiceView, target: RepoTarget): string[] => (s.triggers.push_branches.length > 0 ? s.triggers.push_branches : target.branch ? [target.branch] : []);

function deployBase(target: RepoTarget, s: ServiceView): Pick<DeployAction, "kind" | "serverId" | "serverName" | "project" | "service" | "env"> {
  return { kind: "deploy", serverId: target.serverId, serverName: target.serverName, project: s.project, service: s.service, env: s.env };
}

/** What a push does: the services whose `push` trigger matches the branch and, when it lists paths, a changed file; or whose `tag` glob matches the tag. */
export function planPush(targets: readonly RepoTarget[], push: AcceptedPush): Plan {
  const plan: Plan = { actions: [], skipped: [] };
  const runKey = `${push.repo.toLowerCase()}#push#${push.sha}`;
  for (const target of targets) {
    for (const s of target.services) {
      const t = s.triggers;
      const skip = (reason: string): void => void plan.skipped.push({ serverName: target.serverName, project: target.project, service: `${s.service}@${s.env}`, reason });
      if (push.kind === "tag") {
        if (!t.tag) continue;
        if (!globMatches(t.tag, push.name)) skip(`the tag ${push.name} does not match ${t.tag}`);
        else plan.actions.push({ ...deployBase(target, s), sha: push.sha, trigger: "tag", ...(push.committedAt ? { committedAt: push.committedAt } : {}), runKey: `${runKey}#${s.env}` });
        continue;
      }
      if (!t.push) continue;
      const branches = branchesOf(s, target);
      if (!branches.some((b) => globMatches(b, push.name))) {
        skip(branches.length === 0 ? "its push trigger names no branch and the project's source has none" : `${push.name} is not one of its branches`);
      } else if (t.push_paths.length > 0 && push.paths !== null && !push.paths.some((path) => t.push_paths.some((glob) => globMatches(glob, path)))) {
        // A push whose files are not known deploys: a deployment too many costs minutes, a missed one is a release nobody noticed was not made.
        skip("no changed file matches its paths");
      } else {
        plan.actions.push({ ...deployBase(target, s), sha: push.sha, branch: push.name, trigger: "push", ...(push.committedAt ? { committedAt: push.committedAt } : {}), runKey: `${runKey}#${s.env}` });
      }
    }
  }
  return plan;
}

/** What a finished CI run does: the services whose `workflow` trigger names it, on the branch the project's source says. */
export function planRun(targets: readonly RepoTarget[], run: AcceptedRun): Plan {
  const plan: Plan = { actions: [], skipped: [] };
  for (const target of targets) {
    for (const s of target.services) {
      const wanted = s.triggers.workflow;
      if (!wanted || !run.workflows.includes(wanted)) continue;
      if (target.branch !== undefined && target.branch !== run.branch) {
        plan.skipped.push({ serverName: target.serverName, project: target.project, service: `${s.service}@${s.env}`, reason: `the run is on ${run.branch}, the project's source is ${target.branch}` });
        continue;
      }
      plan.actions.push({ ...deployBase(target, s), sha: run.sha, branch: run.branch, trigger: "workflow", ...(run.committedAt ? { committedAt: run.committedAt } : {}), runKey: `${run.runKey}#${s.env}` });
    }
  }
  return plan;
}

/** What a pull request does: creates or renews the preview in the project's template environment, or removes it. */
export function planPull(targets: readonly RepoTarget[], pull: AcceptedPull): Plan {
  const plan: Plan = { actions: [], skipped: [] };
  const name = previewName(pull.number);
  for (const target of targets) {
    const skip = (reason: string): void => void plan.skipped.push({ serverName: target.serverName, project: target.project, reason });
    if (pull.action === "remove") {
      if (target.previews.includes(name)) plan.actions.push({ kind: "remove", serverId: target.serverId, serverName: target.serverName, project: target.project, name });
      continue;
    }
    if (target.templates.length === 0) continue;
    if (target.templates.length > 1) {
      skip("it has several environments that generate previews, so the pull request cannot say which one it is for");
      continue;
    }
    if (target.branch !== undefined && target.branch !== pull.base) {
      skip(`the pull request merges into ${pull.base}, the project's source is ${target.branch}`);
      continue;
    }
    const [template] = target.templates;
    if (template.services.length === 0) {
      skip("it has no service to deploy in a preview");
      continue;
    }
    plan.actions.push({
      kind: "preview",
      serverId: target.serverId,
      serverName: target.serverName,
      project: target.project,
      template: template.name,
      name,
      services: template.services,
      sha: pull.sha,
      headBranch: pull.headBranch,
      runKey: `${pull.repo.toLowerCase()}#pr${pull.number}#${pull.sha}`,
    });
  }
  return plan;
}

// ---- Where the dashboard is reached from ---------------------------------------------------------------------------------

export interface OriginArgs {
  publicUrl: URL | null;
  host: string | null;
  forwardedHost: string | null;
  forwardedProto: string | null;
  trustProxy: boolean;
  secure: boolean;
}

/**
 * Where this dashboard is reached from outside, such as https://keelson.example.com. The configured public URL wins;
 * otherwise the request's own host, with the forwarded one only when a trusted proxy sets it. Null when nothing says
 * where the dashboard is.
 */
export function dashboardOrigin(args: OriginArgs): string | null {
  if (args.publicUrl) return args.publicUrl.origin;
  const host = (args.trustProxy ? args.forwardedHost?.split(",")[0]?.trim() || args.host : args.host)?.trim();
  if (!host || !/^[A-Za-z0-9.\-:[\]]+$/.test(host)) return null;
  const forwarded = args.forwardedProto?.split(",")[0]?.trim();
  // `secure` (cookies are Secure) says an https proxy is expected in front, not that this address is https: the dashboard
  // itself speaks plain http. On loopback, with no proxy to say otherwise, it is reached directly (a development run, a
  // tunnel), and an https command for it fails in curl with a TLS "protocol version" alert.
  const direct = !args.trustProxy && /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host);
  const proto = args.trustProxy && (forwarded === "http" || forwarded === "https") ? forwarded : args.secure && !direct ? "https" : "http";
  return `${proto}://${host}`;
}

/** The address to paste into GitHub. */
export function webhookUrl(args: OriginArgs): string | null {
  const origin = dashboardOrigin(args);
  return origin === null ? null : new URL(WEBHOOK_PATH, origin).toString();
}
