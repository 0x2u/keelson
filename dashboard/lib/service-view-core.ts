import type { Capability, Deployment, DeploymentSummary, HealthKind, ServiceKind, ServiceView, SourceView, StepName, TriggerSummary } from "@/contract/types";
import { duration } from "@/lib/format";
import { startedBy, triggerLabel } from "@/lib/labels-core";
import { deploymentHref } from "@/lib/nav-core";
import { gateWords } from "@/lib/approval-core";
import { READ_ONLY_REASON } from "@/lib/gate-core";
import { githubRepoOf } from "@/lib/source-archive-core";
import { deploymentStatus, type StatusView } from "@/lib/status-core";

// What a service's page says, decided from ServiceView, the deployments and the capabilities of the agent. Pure.

// --- The recipe ----------------------------------------------------------------------------------------------------------------

/** `active` the service has it, `inactive` it could, `planned` the platform reserves it (shown greyed, never offered as active). */
export type RecipeState = "active" | "inactive" | "planned";

export interface RecipeEntry {
  name: string;
  label: string;
  state: RecipeState;
  /** What it is set to ("main, release/*", "v*"), when the service has it. */
  detail?: string;
  /** The registry's sentence about it. */
  summary?: string;
}

/** The triggers the platform has implemented, for an agent whose registry could not be read. */
const KNOWN_TRIGGERS: Capability[] = ["push", "tag", "pull_request", "workflow"].map((name) => ({ family: "trigger", name, state: "I", summary: "" }));

const TRIGGER_LABELS: Record<string, string> = { push: "Push", tag: "Tag", pull_request: "Pull request preview", workflow: "CI workflow", watch: "Watch the source folder", image_update: "New images of the registry", schedule: "Schedule", webhook: "Webhook", poll: "Poll a repository" };

function triggerDetail(name: string, t: TriggerSummary): { on: boolean; detail?: string } {
  switch (name) {
    case "push": {
      const parts = [t.push_branches.length > 0 ? `branches ${t.push_branches.join(", ")}` : "", t.push_paths.length > 0 ? `paths ${t.push_paths.join(", ")}` : ""].filter(Boolean);
      return { on: t.push, ...(parts.length > 0 ? { detail: parts.join(" · ") } : {}) };
    }
    case "tag":
      return { on: t.tag !== undefined && t.tag !== "", detail: t.tag };
    case "pull_request":
      return { on: t.pull_request };
    case "workflow":
      return { on: t.workflow !== undefined && t.workflow !== "", detail: t.workflow };
    case "watch":
      return { on: t.watch === true };
    case "image_update":
      return { on: t.image_update !== undefined, detail: t.image_update };
    default:
      return { on: false };
  }
}

/** What starts a deployment of the service: the registry's triggers, those the service has lit, the reserved ones greyed. */
export function recipeTriggers(t: TriggerSummary, capabilities: readonly Capability[]): RecipeEntry[] {
  const known = capabilities.filter((c) => c.family === "trigger");
  return (known.length > 0 ? known : KNOWN_TRIGGERS).map((c): RecipeEntry => {
    if (c.state === "R") return { name: c.name, label: TRIGGER_LABELS[c.name] ?? c.name, state: "planned", summary: c.summary };
    const { on, detail } = triggerDetail(c.name, t);
    return { name: c.name, label: TRIGGER_LABELS[c.name] ?? c.name, state: on ? "active" : "inactive", ...(detail ? { detail } : {}), summary: c.summary };
  });
}

/** What a service of this kind is made of: it publishes (a static site, files) or it runs (anything else). */
export const publishes = (kind: ServiceKind): boolean => kind === "static" || kind === "files";

/** The places a build can publish to: implemented ones active, reserved ones planned. Only a service that publishes has them. */
export function publishTargets(kind: ServiceKind, capabilities: readonly Capability[]): RecipeEntry[] {
  if (!publishes(kind)) return [];
  return capabilities.filter((c) => c.family === "publish_target").map((c) => ({ name: c.name, label: c.name, state: c.state === "R" ? "planned" : "inactive", summary: c.summary }));
}

/** The kinds of step a pipeline can have (run, host, backup, http), from the registry, reserved ones greyed. */
export function stepTypes(capabilities: readonly Capability[]): RecipeEntry[] {
  return capabilities.filter((c) => c.family === "step").map((c) => ({ name: c.name, label: c.name, state: c.state === "R" ? "planned" : "inactive", summary: c.summary }));
}

const PHASES: Record<StepName, string> = {
  source: "Fetch the source",
  before_build: "Before the build",
  build: "Build",
  scan: "Vulnerability scan",
  before_activate: "Before activation",
  activate: "Activate",
  verify: "Verify it is healthy",
  after_activate: "After activation",
  live: "Live",
};

export const phaseLabel = (name: string): string => PHASES[name as StepName] ?? name;

/** The probe the service is judged by, with the registry's sentence for it. */
export function healthProbe(health: HealthKind | undefined, capabilities: readonly Capability[]): { name: string; summary?: string; planned: boolean } | undefined {
  if (health === undefined) return undefined;
  const c = capabilities.find((x) => x.family === "probe" && x.name === health);
  return { name: health, ...(c?.summary ? { summary: c.summary } : {}), planned: c?.state === "R" };
}

// --- The deployment rail -------------------------------------------------------------------------------------------------------

export interface RailItem {
  id: string;
  href: string;
  version: string;
  view: StatusView;
  trigger: string;
  /** Who or what started it, to follow "by". */
  by?: string;
  /** What its commit is called. */
  title?: string;
  at: string;
  took?: string;
  /** This is the version that serves now. */
  serving: boolean;
}

const stamp = (d: DeploymentSummary): string => d.finished_at ?? d.started_at ?? d.created_at;

/** The deployments of a service, newest first, the one that put the serving version in place marked. `titleOf` names the commit of one. */
export function deploymentRail(deployments: readonly DeploymentSummary[], serving: string | undefined, now: number, titleOf: (d: DeploymentSummary) => string | undefined = () => undefined): RailItem[] {
  const sorted = [...deployments].sort((a, b) => b.created_at.localeCompare(a.created_at));
  const current = serving === undefined ? undefined : sorted.find((d) => d.status === "succeeded" && d.version === serving);
  return sorted.map((d) => {
    const by = startedBy(d.trigger, d.actor);
    const title = titleOf(d);
    return {
      id: d.id,
      href: deploymentHref(d.id),
      version: d.version,
      view: deploymentStatus(d.status, { waitingFor: d.waiting_for, trigger: d.trigger, version: d.version }),
      trigger: triggerLabel(d.trigger),
      ...(by ? { by } : {}),
      ...(title ? { title } : {}),
      at: stamp(d),
      ...(d.started_at && d.finished_at ? { took: duration(d.started_at, d.finished_at, now) } : {}),
      serving: d === current,
    };
  });
}

/** Versions that ran before, newest first and without repeats, to offer in the deploy dialog. */
export function recentVersions(deployments: readonly DeploymentSummary[], limit = 6): string[] {
  const seen = new Set<string>();
  for (const d of [...deployments].sort((a, b) => b.created_at.localeCompare(a.created_at))) {
    if (d.status === "succeeded" || d.status === "rolled_back") seen.add(d.version);
    if (seen.size >= limit) break;
  }
  return [...seen];
}

// --- Actions -----------------------------------------------------------------------------------------------------------------

export type ServiceActionId = "start" | "stop" | "restart" | "deploy" | "rollback" | "promote";

export interface ServiceAction {
  id: ServiceActionId;
  label: string;
  enabled: boolean;
  /** Why it is off, or what to know before using it. */
  note?: string;
}

const STOPPED_BY_FILE = "Stopped in the project's file (enabled: false): change the file to start it.";

/** What the service's actions are and which ones can be used now, with the reason for each one that cannot. */
export function serviceActions(s: ServiceView, ctx: { canDeploy: boolean; otherEnvironments: readonly string[] }): ServiceAction[] {
  const runs = s.kind === "container";
  const stopped = s.state === "stopped";
  const off = (reason: string): { enabled: false; note: string } => ({ enabled: false, note: reason });
  const gate = (): { note?: string } => (s.gate === "manual" ? { note: `Waits for ${gateWords(s)} before it goes out.` } : {});
  const list: ServiceAction[] = [];
  if (runs) {
    list.push({ id: "start", label: "Start", ...(stopped ? (s.enabled ? { enabled: true } : off(STOPPED_BY_FILE)) : off("It is not stopped.")) });
    list.push({ id: "stop", label: "Stop", ...(!stopped && s.enabled ? { enabled: true } : off(stopped ? "It is already stopped." : STOPPED_BY_FILE)) });
    list.push({ id: "restart", label: "Restart", ...(!stopped && s.version !== undefined ? { enabled: true } : off(stopped ? "It is stopped: start it." : "Nothing is deployed yet.")) });
  }
  list.push({ id: "deploy", label: "Deploy", ...(s.enabled ? { enabled: true, ...gate() } : off(STOPPED_BY_FILE)) });
  list.push({ id: "rollback", label: "Roll back", ...(s.previous_version !== undefined ? { enabled: true } : off("There is no earlier version to go back to.")) });
  list.push({
    id: "promote",
    label: "Promote",
    ...(s.version === undefined ? off("Nothing serves here to promote.") : ctx.otherEnvironments.length === 0 ? off("This service has no other environment to promote to.") : { enabled: true }),
  });
  return ctx.canDeploy ? list : list.map((a) => ({ ...a, enabled: false, note: READ_ONLY_REASON }));
}

// --- Deploy latest -----------------------------------------------------------------------------------------------------------

/** The offer to deploy the newest commit of the project's branch: its button's label, and the branch the file names (none: the default branch). */
export interface LatestDeploy {
  label: string;
  branch?: string;
}

/**
 * Whether the service offers "Deploy latest". It is for a service built from the project's GitHub repository that no push
 * deploys: with a push trigger the push is the way, and a service that runs a registry image has no commit to build.
 */
export function latestDeploy(s: ServiceView, source: SourceView | undefined, canDeploy: boolean): LatestDeploy | null {
  if (!canDeploy || !s.enabled || githubRepoOf(source) === undefined || s.triggers.push) return null;
  const built = s.kind === "static" || s.kind === "files" || (s.kind === "container" && s.plan?.build !== undefined);
  if (!built) return null;
  const branch = source?.branch || undefined;
  return { label: branch ? `Deploy latest of ${branch}` : "Deploy latest", ...(branch ? { branch } : {}) };
}

/** The one sentence under "Deploy latest": why a push does not deploy, and what changes that. */
export function latestNote(githubConnected: boolean): string {
  return githubConnected
    ? "A push does not deploy this service: give it a push trigger in its pipeline to deploy on every push."
    : "A push does not deploy this service: connect GitHub in Settings > Integrations to make every push deploy.";
}

// --- The deploy form ---------------------------------------------------------------------------------------------------------

/** What the operator names in the deploy dialog. */
export type DeployMode = "tag" | "digest" | "version" | "sha";

/** The ways to say what to deploy that fit this kind: a container is an image (tag or digest), the others a version; any can build a commit. */
export function deployModes(kind: ServiceKind): DeployMode[] {
  return kind === "container" || kind === "database" ? ["tag", "digest", "sha"] : ["version", "sha"];
}

const PATTERNS: Record<DeployMode, { test: RegExp; message: string }> = {
  tag: { test: /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/, message: "A tag has letters, digits, dots, dashes and underscores, and no spaces." },
  digest: { test: /^sha256:[a-f0-9]{64}$/, message: "A digest looks like sha256: followed by 64 hexadecimal characters." },
  sha: { test: /^[0-9a-f]{7,64}$/, message: "A commit is 7 to 64 hexadecimal characters." },
  version: { test: /^\S{1,200}$/, message: "A version has no spaces." },
};

/** Why the typed value cannot be deployed, or undefined. The operation checks again: this only spares a round trip. */
export function deployInputError(mode: DeployMode, value: string): string | undefined {
  const v = value.trim();
  if (v === "") return "Say what to deploy.";
  return PATTERNS[mode].test.test(v) ? undefined : PATTERNS[mode].message;
}

/** The body of the deploy call for a mode and a value. */
export function deployBodyOf(mode: DeployMode, value: string): { tag: string } | { digest: string } | { sha: string } | { version: string } {
  const v = value.trim();
  return { [mode]: v } as { tag: string } | { digest: string } | { sha: string } | { version: string };
}

// --- A service's deployment steps as the recipe's shape -----------------------------------------------------------------------

/** The phases the latest deployment planned: the shape of what a deploy of this service does. */
export function plannedPhases(d: Pick<Deployment, "steps"> | undefined): { name: StepName; label: string }[] {
  return (d?.steps ?? []).map((s) => ({ name: s.name, label: phaseLabel(s.name) }));
}
