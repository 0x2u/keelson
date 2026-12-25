import type { Op, ServiceKind } from "@/contract/types";
import { durationError } from "@/lib/duration-core";

// The forms that edit a stage of a service's pipeline (what starts it, how it builds, how it rolls out, the steps around
// them) instead of its YAML. A form starts from what the project's file says (the service as written, not the defaults:
// an empty field is the default), and saving sends the edits the agent applies to the file by path, keeping the comments
// and the layout of everything the form did not change. Only what the operator changed is written. Pure.

export type Raw = Record<string, unknown>;
export type Path = (string | number)[];

export const isMap = (v: unknown): v is Raw => typeof v === "object" && v !== null && !Array.isArray(v);
export const text = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
export const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(text) : []);

/** Data in a stable text: maps with their keys sorted, so that equal data compares equal. */
function canon(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  if (isMap(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(",")}}`;
  return JSON.stringify(v ?? null);
}
export const same = (a: unknown, b: unknown): boolean => canon(a) === canon(b);

/** A service as its project's file writes it, with what its environment changes over it. */
export interface ServiceSource {
  service: string;
  env: string;
  kind: ServiceKind;
  /** `services.<name>` of the file. */
  raw: Raw;
  /** `environments.<env>` of the file, when it has one. */
  envRaw?: Raw;
  /** The project's database services, for a backup step. */
  databases: string[];
  /** A route serves the service: its roll out is blue/green unless the file says otherwise. */
  routed: boolean;
}

/**
 * One service of one environment as the project's file writes it (`doc`: the project's document as plain data); `undefined`
 * when the file has no such service. `routed` is the instance's: whether a route serves it.
 */
export function serviceSource(doc: unknown, service: string, env: string, kind: ServiceKind, routed: boolean): ServiceSource | undefined {
  if (!isMap(doc) || !isMap(doc.services)) return undefined;
  const raw = doc.services[service];
  if (!isMap(raw)) return undefined;
  const envs = isMap(doc.environments) ? doc.environments : {};
  const envRaw = envs[env];
  const databases = Object.entries(doc.services)
    .filter(([, s]) => isMap(s) && s.kind === "database")
    .map(([name]) => name);
  return { service, env, kind, raw, ...(isMap(envRaw) ? { envRaw } : {}), databases, routed };
}

const servicePath = (s: ServiceSource): Path => ["services", s.service];

/** The keys of the service that its environment patches (`environments.<env>.services.<name>`): a value set on the service may not be the one that applies. */
export function patchedKeys(s: ServiceSource): string[] {
  const patches = s.envRaw?.services;
  const mine = isMap(patches) ? patches[s.service] : undefined;
  return isMap(mine) ? Object.keys(mine) : [];
}

/**
 * Edits of a mapping, key by key: a key whose value changed is set (the mappings on the way are made), a key emptied is
 * removed when the file has it. `next` names only the keys the form owns; `undefined` is "not written".
 */
export function keyOps(base: Path, raw: Raw | undefined, next: Record<string, unknown>): Op[] {
  const ops: Op[] = [];
  for (const [key, value] of Object.entries(next)) {
    const old = raw?.[key];
    if (value === undefined) {
      if (old !== undefined) ops.push({ op: "delete", path: [...base, key] });
    } else if (!same(old, value)) {
      ops.push({ op: "set", path: [...base, key], value });
    }
  }
  return ops;
}

const orUndefined = (v: string): string | undefined => (v.trim() === "" ? undefined : v.trim());
const listOrUndefined = (v: readonly string[]): string[] | undefined => {
  const kept = v.map((x) => x.trim()).filter(Boolean);
  return kept.length > 0 ? kept : undefined;
};

// --- Words of a command ----------------------------------------------------------------------------------------------------

/** A command line as its words: spaces separate them, quotes keep spaces inside one ("echo 'a b'" is two words). */
export function splitWords(line: string): string[] {
  const out: string[] = [];
  let word = "";
  let quote: string | null = null;
  let started = false;
  for (const c of line) {
    if (quote) {
      if (c === quote) quote = null;
      else word += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      started = true;
    } else if (/\s/.test(c)) {
      if (started) out.push(word);
      word = "";
      started = false;
    } else {
      word += c;
      started = true;
    }
  }
  if (started) out.push(word);
  return out;
}

/** Words as a command line that splitWords reads back the same. */
export const joinWords = (words: readonly string[]): string => words.map((w) => (w === "" || /[\s'"]/.test(w) ? (w.includes("'") ? `"${w}"` : `'${w}'`) : w)).join(" ");

// --- Triggers --------------------------------------------------------------------------------------------------------------

export interface TriggerDraft {
  push: boolean;
  branches: string[];
  paths: string[];
  watch: boolean;
  gate: boolean;
}

export interface TriggerForm {
  draft: TriggerDraft;
  /** Where the triggers that apply are written: the environment's `on` overrides the service's for every service of it. */
  scope: "service" | "environment";
  /** The environment waits for an approval for every service: the service cannot opt out. */
  envGate: boolean;
  /** Only a static or a files service is published again when its folder changes. */
  canWatch: boolean;
  /** The triggers the form does not edit, kept as written. */
  others: string[];
}

function triggerBase(s: ServiceSource): { path: Path; on: Raw | undefined; scope: TriggerForm["scope"] } {
  if (isMap(s.envRaw?.on)) return { path: ["environments", s.env, "on"], on: s.envRaw.on, scope: "environment" };
  const on = s.raw.on;
  return { path: [...servicePath(s), "on"], on: isMap(on) ? on : undefined, scope: "service" };
}

export function triggerForm(s: ServiceSource): TriggerForm {
  const { on, scope } = triggerBase(s);
  const push = on?.push;
  return {
    draft: { push: push !== undefined, branches: isMap(push) ? list(push.branches) : [], paths: isMap(push) ? list(push.paths) : [], watch: on?.watch === true, gate: s.raw.gate === "manual" },
    scope,
    envGate: s.envRaw?.gate === "manual",
    canWatch: s.kind === "static" || s.kind === "files",
    others: [on?.tag && `Tag ${text(on.tag)}`, on?.workflow && `After the ${text(on.workflow)} workflow`, on?.pull_request === true && "Pull request previews"].filter((x): x is string => typeof x === "string"),
  };
}

export function triggerOps(s: ServiceSource, before: TriggerDraft, after: TriggerDraft): Op[] {
  const { path, on } = triggerBase(s);
  const ops: Op[] = [];
  const pushChanged = before.push !== after.push || !same(before.branches, after.branches) || !same(before.paths, after.paths);
  if (pushChanged || before.watch !== after.watch) {
    const branches = listOrUndefined(after.branches);
    const paths = listOrUndefined(after.paths);
    const next: Raw = { ...on };
    delete next.push;
    delete next.watch;
    if (after.push) next.push = pushChanged ? { ...(branches ? { branches } : {}), ...(paths ? { paths } : {}) } : on?.push;
    if (after.watch) next.watch = true;
    if (Object.keys(next).length === 0) {
      // Nothing left starts a deployment: the `on` goes, and the service is deployed on demand.
      if (on) ops.push({ op: "delete", path });
    } else if (!on) {
      ops.push({ op: "set", path, value: next });
    } else {
      ops.push(...keyOps(path, on, { push: next.push, watch: next.watch }));
    }
  }
  if (before.gate !== after.gate) ops.push(...keyOps(servicePath(s), s.raw, { gate: after.gate ? "manual" : undefined }));
  return ops;
}

// --- Steps -----------------------------------------------------------------------------------------------------------------

export type StepKind = "run" | "http" | "backup" | "host";
export const STEP_KINDS: { value: StepKind; label: string }[] = [
  { value: "run", label: "Command in a container" },
  { value: "http", label: "HTTP request" },
  { value: "backup", label: "Back up a database" },
  { value: "host", label: "Command on the server" },
];
const ACTIONS: readonly StepKind[] = ["run", "http", "backup", "host"];

/** The step lists of a service: around the build, the files service's own, around the activation. */
export type StepList = "before_build" | "steps" | "before_activate" | "after_activate";

export interface StepDraft {
  /** Stable across edits, for the list's keys. */
  id: string;
  /** The step as the file writes it: what the form does not show (a time limit, secrets, retries) is kept. */
  raw?: Raw;
  name: string;
  kind: StepKind;
  /** run: an image, or the image another step built (`use`). */
  image: string;
  use: string;
  /** run and host. */
  command: string;
  /** http. */
  method: string;
  url: string;
  /** backup. */
  database: string;
}

export function stepDraft(raw: Raw, id: string): StepDraft {
  const kind = ACTIONS.find((k) => raw[k] !== undefined) ?? "run";
  const run = isMap(raw.run) ? raw.run : {};
  const http = isMap(raw.http) ? raw.http : {};
  return {
    id,
    raw,
    name: text(raw.name),
    kind,
    image: text(run.image),
    use: text(run.use),
    command: joinWords(kind === "host" ? list(raw.host) : list(run.command)),
    method: text(http.method).toUpperCase(),
    url: text(http.url),
    database: text(raw.backup),
  };
}

export const newStep = (id: string, kind: StepKind = "run"): StepDraft => ({ id, name: "", kind, image: "", use: "", command: "", method: "", url: "", database: "" });

/** A step as the file will write it. */
export function stepValue(d: StepDraft): Raw {
  const rest: Raw = { ...d.raw };
  for (const k of [...ACTIONS, "name"]) delete rest[k];
  const was = d.raw?.[d.kind];
  const action: Record<StepKind, () => unknown> = {
    run: () => {
      const run: Raw = isMap(was) ? { ...was } : {};
      delete run.image;
      delete run.use;
      // An image built from a Dockerfile ({build: ...}) has no text: it stays as written unless replaced.
      if (d.use.trim()) run.use = d.use.trim();
      else if (d.image.trim()) run.image = d.image.trim();
      else if (isMap(was) && was.image !== undefined && typeof was.image !== "string") run.image = was.image;
      const command = splitWords(d.command);
      if (command.length > 0) run.command = command;
      else delete run.command;
      return run;
    },
    http: () => {
      const http: Raw = isMap(was) ? { ...was } : {};
      http.url = d.url.trim();
      if (d.method && d.method !== "GET") http.method = d.method;
      else delete http.method;
      return http;
    },
    backup: () => d.database.trim(),
    host: () => splitWords(d.command),
  };
  return { ...(d.name.trim() ? { name: d.name.trim() } : {}), [d.kind]: action[d.kind](), ...rest };
}

/** What is wrong with a step, by field; empty when it can be saved (the agent checks the rest). */
export function stepErrors(d: StepDraft): Partial<Record<"image" | "command" | "url" | "database", string>> {
  switch (d.kind) {
    case "run":
      if (!d.image.trim() && !d.use.trim() && !(isMap(d.raw?.run) && d.raw.run.image !== undefined)) return { image: "Name an image, or the step whose image it uses." };
      return {};
    case "host":
      return d.command.trim() ? {} : { command: "Say what to run." };
    case "http":
      return /^https?:\/\/\S+$/.test(d.url.trim()) ? {} : { url: "An http:// or https:// address." };
    case "backup":
      return d.database.trim() ? {} : { database: "Choose the database." };
  }
}

export function stepDrafts(s: ServiceSource, key: StepList): StepDraft[] {
  const steps = s.raw[key];
  return Array.isArray(steps) ? steps.filter(isMap).map((st, i) => stepDraft(st, `${key}-${i}`)) : [];
}

function stepListOps(s: ServiceSource, key: StepList, before: readonly StepDraft[], after: readonly StepDraft[]): Op[] {
  const next = after.map(stepValue);
  if (same(before.map(stepValue), next)) return [];
  return keyOps(servicePath(s), s.raw, { [key]: next.length > 0 ? next : undefined });
}

// --- Build -----------------------------------------------------------------------------------------------------------------

export interface BuildDraft {
  /** A container without a build block runs this image (a registry's). */
  image: string;
  dockerfile: string;
  preset: string;
  memory: string;
  cpus: string;
  network: string;
  timeout: string;
  steps: Partial<Record<StepList, StepDraft[]>>;
}

export interface BuildForm {
  draft: BuildDraft;
  /** The container is built by the agent (it has a `build` block), rather than pulled. */
  builds: boolean;
  /** The server that builds it, when it is not this one: set in the file of both servers, not here. */
  on?: string;
  lists: StepList[];
}

export const PRESETS = ["", "nextjs", "node", "vite", "static"] as const;

export function buildForm(s: ServiceSource): BuildForm {
  const b = isMap(s.raw.build) ? s.raw.build : undefined;
  const lists: StepList[] = s.kind === "files" ? ["before_build", "steps"] : ["before_build"];
  return {
    draft: {
      image: text(s.raw.image),
      dockerfile: text(b?.dockerfile),
      preset: text(b?.preset),
      memory: text(b?.memory),
      cpus: text(b?.cpus),
      network: text(b?.network),
      timeout: text(b?.timeout),
      steps: Object.fromEntries(lists.map((l) => [l, stepDrafts(s, l)])),
    },
    builds: b !== undefined,
    ...(b && text(b.on) ? { on: text(b.on) } : {}),
    lists,
  };
}

export type BuildErrors = Partial<Record<"image" | "cpus" | "timeout", string>>;

export function buildErrors(form: BuildForm, d: BuildDraft): BuildErrors {
  const out: BuildErrors = {};
  if (!form.builds && d.image.trim() === "" && form.draft.image !== "") out.image = "A container runs an image: name its repository.";
  if (d.cpus.trim() && !(Number(d.cpus) > 0)) out.cpus = "A number of CPUs, such as 1 or 0.5.";
  const t = durationError(d.timeout);
  if (t) out.timeout = t;
  return out;
}

export function buildOps(s: ServiceSource, form: BuildForm, before: BuildDraft, after: BuildDraft): Op[] {
  const ops: Op[] = [];
  if (s.kind === "container" && before.image !== after.image) ops.push(...keyOps(servicePath(s), s.raw, { image: orUndefined(after.image) }));
  if (form.builds) {
    const b = isMap(s.raw.build) ? s.raw.build : undefined;
    const next: Record<string, unknown> = {};
    for (const key of ["dockerfile", "preset", "memory", "network", "timeout"] as const) if (before[key] !== after[key]) next[key] = orUndefined(after[key]);
    if (before.cpus !== after.cpus) next.cpus = after.cpus.trim() ? Number(after.cpus) : undefined;
    ops.push(...keyOps([...servicePath(s), "build"], b, next));
  }
  for (const l of form.lists) ops.push(...stepListOps(s, l, before.steps[l] ?? [], after.steps[l] ?? []));
  return ops;
}

// --- Roll out --------------------------------------------------------------------------------------------------------------

export interface RolloutDraft {
  strategy: "" | "switch" | "replace";
  order: "" | "start_first" | "stop_first";
  health: string;
  soak: string;
  drain: string;
  /** `run.vulnerabilities.block`: the severity from which an image is refused. */
  block: "" | "critical" | "high";
  steps: Partial<Record<StepList, StepDraft[]>>;
}

export interface RolloutForm {
  draft: RolloutDraft;
  /** A container: it has a strategy, a health check, a soak. */
  container: boolean;
  /** The health check is a path (`health: {path: ...}`) or none is set: anything else (TCP, a command) is edited in the file. */
  healthEditable: boolean;
  lists: StepList[];
}

const HEALTH_PROBES = ["http", "tcp", "exec", "docker", "none"];

export function rolloutForm(s: ServiceSource): RolloutForm {
  const run = isMap(s.raw.run) ? s.raw.run : {};
  const health = isMap(run.health) ? run.health : undefined;
  const block = isMap(run.vulnerabilities) ? run.vulnerabilities.block : undefined;
  const lists: StepList[] = ["before_activate", "after_activate"];
  return {
    draft: {
      strategy: run.strategy === "switch" || run.strategy === "replace" ? run.strategy : "",
      order: run.order === "start_first" || run.order === "stop_first" ? run.order : "",
      health: text(health?.path),
      soak: text(run.soak),
      drain: text(run.drain),
      block: block === "critical" || block === "high" ? block : "",
      steps: Object.fromEntries(lists.map((l) => [l, stepDrafts(s, l)])),
    },
    container: s.kind === "container",
    healthEditable: !health || !HEALTH_PROBES.some((p) => health[p] !== undefined),
    lists,
  };
}

export type RolloutErrors = Partial<Record<"health" | "soak" | "drain", string>>;

export function rolloutErrors(d: RolloutDraft): RolloutErrors {
  const out: RolloutErrors = {};
  if (d.health.trim() && !d.health.trim().startsWith("/")) out.health = "A path on the container, starting with /.";
  for (const key of ["soak", "drain"] as const) {
    const e = durationError(d[key]);
    if (e) out[key] = e;
  }
  return out;
}

export function rolloutOps(s: ServiceSource, form: RolloutForm, before: RolloutDraft, after: RolloutDraft): Op[] {
  const ops: Op[] = [];
  if (form.container) {
    const run = isMap(s.raw.run) ? s.raw.run : undefined;
    const next: Record<string, unknown> = {};
    for (const key of ["strategy", "order", "soak", "drain"] as const) if (before[key] !== after[key]) next[key] = orUndefined(after[key]);
    ops.push(...keyOps([...servicePath(s), "run"], run, next));
    if (form.healthEditable && before.health !== after.health) {
      const health = isMap(run?.health) ? run.health : undefined;
      const path = orUndefined(after.health);
      // A health block that only held the path goes with it; its timings stay when it has some.
      if (!path && health && Object.keys(health).every((k) => k === "path")) ops.push({ op: "delete", path: [...servicePath(s), "run", "health"] });
      else ops.push(...keyOps([...servicePath(s), "run", "health"], health, { path }));
    }
    if (before.block !== after.block) {
      const gate = isMap(run?.vulnerabilities) ? run.vulnerabilities : undefined;
      // Without `block`, `on_error` says nothing: they go together. The accepted vulnerabilities stay.
      if (!after.block && gate && Object.keys(gate).every((k) => k === "block" || k === "on_error")) ops.push({ op: "delete", path: [...servicePath(s), "run", "vulnerabilities"] });
      else ops.push(...keyOps([...servicePath(s), "run", "vulnerabilities"], gate, { block: orUndefined(after.block) }));
    }
  }
  for (const l of form.lists) ops.push(...stepListOps(s, l, before.steps[l] ?? [], after.steps[l] ?? []));
  return ops;
}

// --- What a save changes ---------------------------------------------------------------------------------------------------

/** The edits in words, relative to the service (or to its environment): "Set run.soak to 2m", "Remove gate". */
export function describeOps(s: ServiceSource, ops: readonly Op[]): string[] {
  return ops.map((o) => {
    const rel = o.path[0] === "services" && o.path[1] === s.service ? o.path.slice(2) : o.path;
    const where = rel.join(".");
    if (o.op === "delete") return `Remove ${where}`;
    const v = o.value;
    const shown = Array.isArray(v) ? (v.every((x) => typeof x !== "object") ? v.join(", ") : `${v.length} step${v.length === 1 ? "" : "s"}`) : isMap(v) ? "{…}" : String(v);
    return `Set ${where} to ${shown}`;
  });
}
