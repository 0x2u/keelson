import { gateWords } from "@/lib/approval-core";
import type { RolloutPlan, RouteView, ServicePlan, ServiceView, SourceView, StepPlan, TriggerSummary } from "@/contract/types";
import { describeSchedule } from "@/lib/cron-describe";
import { isBuiltJob, JOB_STATES, jobState } from "@/lib/job-view-core";
import type { JobKey, Pipeline } from "@/lib/pipeline-core";
import { serviceStatus, type StatusView } from "@/lib/status-core";

// The pipeline of each service of a project, as its page shows it: the stages a version goes through, from what starts it
// to what serves, each with what the file says it does (where, with what, the steps around it) and how it went the last
// time. The stages of a deployment's page (lib/pipeline-core) are the jobs of one run; here they are the same jobs as
// configured, next to their last run. Pure.

export type StageKey = "trigger" | JobKey | "live";

/** How a stage went in the latest pipeline of the service. */
export interface StageRun {
  view?: StatusView;
  /** A sentence for what has no status: the trigger of the last run ("Push to main · octocat"). */
  text?: string;
  took?: string;
  /** When it happened: the start of the pipeline, or since when the service serves. */
  at?: string;
  href?: string;
}

export interface Stage {
  key: StageKey;
  label: string;
  /** Where it runs: a server, the way between two, a repository. */
  where?: string;
  /** The steps the file runs before the stage's own work, and after it. */
  before: StepPlan[];
  after: StepPlan[];
  /** What the stage does, as the file says, each in a few words. */
  facts: string[];
  /** Hostnames, for the live stage. */
  hosts: string[];
  last?: StageRun;
}

export interface ServicePipeline {
  service: string;
  env: string;
  kind: ServiceView["kind"];
  state: StatusView;
  version?: string;
  /** Where the service's file starts, for the link to edit it. */
  line?: number;
  /** A route sends traffic to it by name (`to`): its roll out is blue/green unless the file says otherwise. */
  routed: boolean;
  stages: Stage[];
}

const stage = (key: StageKey, label: string, over: Partial<Stage> = {}): Stage => ({ key, label, before: [], after: [], facts: [], hosts: [], ...over });

/** What starts a deployment of the service, in a few words each. */
export function triggerFacts(t: TriggerSummary, source: SourceView | undefined): string[] {
  const out: string[] = [];
  if (t.push) {
    const branches = t.push_branches.length > 0 ? t.push_branches.join(", ") : (source?.branch ?? "any branch");
    out.push(`Push to ${branches}${t.push_paths.length > 0 ? `, in ${t.push_paths.join(", ")}` : ""}`);
  }
  if (t.tag) out.push(`Tag ${t.tag}`);
  if (t.workflow) out.push(`After the ${t.workflow} workflow`);
  if (t.watch) out.push(source?.dir ? `Files change in ${source.dir}` : "Files change in the source folder");
  if (t.pull_request) out.push("A pull request opens a preview");
  if (t.image_update) out.push(t.image_update === "digest" ? "A new build of its image" : `A new ${t.image_update} version of its image`);
  if (out.length === 0) out.push("On demand");
  return out;
}

function buildStage(plan: ServicePlan, kind: ServiceView["kind"], server: string): Stage {
  const b = plan.build;
  if (b) {
    const limits = [b.memory, b.cpus ? `${b.cpus} CPU` : undefined].filter(Boolean).join(" · ");
    return stage("build", "Build", {
      where: b.on ?? server,
      before: plan.before_build,
      facts: [
        ...(b.preset ? [`Preset ${b.preset}`] : b.dockerfile ? [b.dockerfile] : []),
        ...(limits ? [limits] : []),
        ...(b.network ? [`Network ${b.network}`] : []),
        ...(b.database ? ["Reads the database"] : []),
        ...(b.timeout ? [`Time limit ${b.timeout}`] : []),
      ],
    });
  }
  if (kind === "container") return stage("build", "Pull", { where: server, before: plan.before_build, facts: plan.image ? [plan.image] : [] });
  // A static or files service is made by its steps, or is the source folder as it is.
  const steps = [...plan.before_build, ...plan.steps];
  return stage("build", "Build", { where: server, before: steps, facts: steps.length === 0 ? ["The source folder as it is"] : [] });
}

function rolloutFacts(r: RolloutPlan | undefined, plan: ServicePlan, kind: ServiceView["kind"], gate: Pick<ServiceView, "gate" | "approvals" | "no_self_approval">): string[] {
  const out: string[] = gate.gate === "manual" ? [`Waits for ${gateWords(gate)}`] : [];
  if (r) {
    const port = r.port ? ` on ${r.port}` : "";
    out.push(r.strategy === "switch" ? `Blue/green${port}` : `Replace${r.order === "stop_first" ? ", stop first" : ""}${port}`);
    out.push(r.health ? `Health ${r.health}` : "Health: the container runs");
    if (r.replicas) out.push(`${r.replicas} replicas`);
    if (r.canary.length > 0) out.push(`Canary ${r.canary.join(" → ")} %`);
    if (r.soak && r.soak !== "0s") out.push(`Watched ${r.soak}`);
    if (r.verify.length > 0) out.push(`Checks ${r.verify.join(", ")}`);
    return out;
  }
  if (kind === "container") return out;
  if (plan.publish.length === 0) return [...out, kind === "static" ? "Served by the proxy" : "Kept on this server"];
  return [...out, ...plan.publish.map((p) => (p.target === "local" ? "Kept on this server" : [p.target, p.connection, p.to && `→ ${p.to}`].filter(Boolean).join(" ")))];
}

/** The href of a job of the last pipeline. */
export const jobHref = (pipelineHref: string, key: JobKey): string => `${pipelineHref}${pipelineHref.includes("?") ? "&" : "?"}job=${key}`;

const LOOPBACK: Record<string, true> = { "127.0.0.1": true, localhost: true, "::1": true, "[::1]": true };

/**
 * Whether a route's upstream is a port the service publishes on the server (`run.publish: [127.0.0.1:3140:3140]` and
 * `upstream: http://127.0.0.1:3140`): such a route reaches the service though it does not name it. A port published on
 * every address (no address, 0.0.0.0) answers on the loopback too.
 */
export function upstreamReaches(upstream: string, published: readonly string[]): boolean {
  let url: URL;
  try {
    url = new URL(upstream);
  } catch {
    return false;
  }
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  return published.some((p) => {
    const m = /^(?:(.+):)?(\d+):\d+(?:\/(?:tcp|udp))?$/.exec(p);
    if (!m || m[2] !== port) return false;
    const address = m[1] ?? "0.0.0.0";
    return url.hostname === address || (LOOPBACK[url.hostname] === true && (address === "0.0.0.0" || LOOPBACK[address] === true));
  });
}

/** Whether a route of the service's environment sends traffic to it: by name (`to`, a path rule) or through its published port. */
export function routeReaches(r: RouteView, s: ServiceView): boolean {
  if (r.env !== s.env) return false;
  if (r.to.includes(s.service) || r.paths.some((p) => p.to.includes(s.service))) return true;
  return r.upstream !== undefined && upstreamReaches(r.upstream, s.plan?.rollout?.published ?? []);
}

/**
 * The pipeline of one service of one environment: its stages as configured, each with its last run when `last` (the
 * latest pipeline of the service, lib/pipeline-core) went through it. `undefined` for a database, and for a job that runs
 * none of the project's code; the one that does ends with its runs, instead of a roll out and routes. An agent older
 * than the plan (before 0.4) gives none: the stages are shown with what the service view says (where it builds, its
 * triggers, its hosts) and without the rest of the configuration.
 */
export function servicePipeline(s: ServiceView, ctx: { server: string; source?: SourceView; last?: Pipeline; lastHref?: string; changedAt?: string; routes?: readonly RouteView[] }): ServicePipeline | undefined {
  const job = isBuiltJob(s);
  if ((s.kind === "job" && !job) || s.kind === "database") return undefined;
  const plan: ServicePlan = s.plan ?? { line: 0, steps: [], before_build: [], before_activate: [], after_activate: [], publish: [], ...(s.build_on ? { build: { on: s.build_on, database: false } } : {}) };
  const { last, lastHref } = ctx;
  const ran = (key: JobKey): StageRun | undefined => {
    const job = last?.jobs.find((j) => j.key === key);
    if (!job || !job.reached) return undefined;
    return { view: job.view, ...(job.took ? { took: job.took } : {}), ...(lastHref ? { href: jobHref(lastHref, key) } : {}) };
  };
  const stages: Stage[] = [
    stage("trigger", "Trigger", {
      where: ctx.source?.repo ?? ctx.source?.dir,
      facts: triggerFacts(s.triggers, ctx.source),
      ...(last ? { last: { text: [last.trigger, last.actor].filter(Boolean).join(" · "), at: last.createdAt, ...(lastHref ? { href: lastHref } : {}) } } : {}),
    }),
  ];
  const build = buildStage(plan, s.kind, ctx.server);
  stages.push({ ...build, ...(ran("build") ? { last: ran("build") } : {}) });
  if (plan.build?.on) {
    stages.push(stage("transfer", "Transfer", { where: `${plan.build.on} → ${ctx.server}`, facts: ["Through the dashboard", "SHA-256 checked on arrival"], ...(ran("transfer") ? { last: ran("transfer") } : {}) }));
  }
  if (job) {
    const state = JOB_STATES[jobState(s)];
    const at = s.job?.last_run?.started_at;
    stages.push(stage("live", "Runs", { where: ctx.server, facts: [s.job?.schedule ? describeSchedule(s.job.schedule) : "When you start it", "Each run starts the latest build"], last: { view: state, ...(at ? { at } : {}) } }));
    return { service: s.service, env: s.env, kind: s.kind, state, ...(s.version ? { version: s.version } : {}), ...(plan.line ? { line: plan.line } : {}), routed: false, stages };
  }
  stages.push(
    stage("rollout", "Roll out", {
      where: ctx.server,
      before: plan.before_activate,
      after: plan.after_activate,
      facts: rolloutFacts(plan.rollout, plan, s.kind, s),
      ...(ran("rollout") ? { last: ran("rollout") } : {}),
    }),
  );
  const state = serviceStatus(s.state);
  // The agent gives the hosts of the routes that name the service; one whose upstream is its published port reaches it too.
  const hosts = [...new Set([...s.hosts, ...(ctx.routes ?? []).filter((r) => routeReaches(r, s)).flatMap((r) => r.hosts)])];
  stages.push(stage("live", "Live", { hosts, facts: hosts.length === 0 ? ["No route"] : [], last: { view: state, ...(ctx.changedAt ? { at: ctx.changedAt } : {}) } }));
  return { service: s.service, env: s.env, kind: s.kind, state, ...(s.version ? { version: s.version } : {}), ...(plan.line ? { line: plan.line } : {}), routed: s.hosts.length > 0, stages };
}
