import type { Op } from "@/contract/types";
import { scheduleError } from "@/lib/cron-describe";
import { durationError } from "@/lib/duration-core";
import { isMap, joinWords, keyOps, list, newStep, same, splitWords, stepDraft, stepErrors, stepValue, text, type Path, type Raw, type StepDraft, type StepKind } from "@/lib/stage-edit-core";

// The forms of a project's page that edit a job, the backups of a database, or add a service, instead of the YAML. Like the
// forms of a pipeline's stages, a form starts from the service as the file writes it, and saving sends only the keys the
// operator changed, applied by path: what the form does not show stays as written, with its comments. Pure.

const ACTIONS: readonly StepKind[] = ["run", "host", "http", "backup"];
const MAX_RETRIES = 10;

/** How long a run of a script may take: the minute a job gets by default suits a request, not a script. */
export const SCRIPT_TIMEOUT = "15m";

const orUndefined = (v: string): string | undefined => (v.trim() === "" ? undefined : v.trim());
const intOrUndefined = (v: string): number | undefined => (v.trim() === "" ? undefined : Number(v.trim()));

/** Why a typed whole number is not one within bounds; undefined when it is, or when nothing is typed. */
function intError(v: string, min: number, max: number, what: string): string | undefined {
  if (v.trim() === "") return undefined;
  const n = Number(v.trim());
  return Number.isInteger(n) && n >= min && n <= max ? undefined : `${what} is a whole number from ${min}${max === Number.MAX_SAFE_INTEGER ? "" : ` to ${max}`}.`;
}

/** A mapping without its unset keys: what the file writes. */
const defined = (r: Record<string, unknown>): Raw => Object.fromEntries(Object.entries(r).filter(([, v]) => v !== undefined));

/** The keys of `next` whose value differs from `prev`'s: what a form changed, so that untouched keys write nothing. */
function changed(prev: Record<string, unknown>, next: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of new Set([...Object.keys(prev), ...Object.keys(next)])) if (!same(prev[key], next[key])) out[key] = next[key];
  return out;
}

/** The names of the project's services, by kind when one is given. */
export function serviceNames(doc: unknown, kind?: string): string[] {
  if (!isMap(doc) || !isMap(doc.services)) return [];
  return Object.entries(doc.services)
    .filter(([, s]) => kind === undefined || (isMap(s) && s.kind === kind))
    .map(([name]) => name);
}

/** The secrets the project declares, for a bearer. */
export const declaredSecrets = (doc: unknown): string[] => (isMap(doc) ? list(doc.secrets) : []);

/** The variables a service of the project names (its `env` and its secrets), offered for a bearer taken from it. */
export function serviceVariables(doc: unknown, service: string): string[] {
  const s = isMap(doc) && isMap(doc.services) ? doc.services[service] : undefined;
  if (!isMap(s)) return [];
  return [...new Set([...(isMap(s.env) ? Object.keys(s.env) : []), ...list(s.secrets)])].sort();
}

// --- Jobs ------------------------------------------------------------------------------------------------------------------

export type BearerSource = "" | "secret" | "service";

/** What makes the image of a job that runs the project's own code: a Dockerfile of the repository, or a preset that writes one. */
export type CodeBuilder = "python" | "node" | "go" | "php" | "dockerfile";

export interface CodeDraft {
  builder: CodeBuilder;
  dockerfile: string;
  /** Empty: the image's own command. */
  command: string;
}

export interface JobDraft {
  /** The job runs the project's code, built by its deployments, instead of `action`; null for one that does not. */
  code: CodeDraft | null;
  /** Empty: on demand only. */
  schedule: string;
  timezone: string;
  timeout: string;
  alertAfter: string;
  realertAfter: string;
  catchUp: boolean;
  paused: boolean;
  /** What the job does, read like a step: what the form does not show of it (a run's dir and env, an http body) is kept. */
  action: StepDraft;
  /** http: where its Authorization token comes from. */
  bearer: BearerSource;
  bearerSecret: string;
  bearerService: string;
  bearerEnv: string;
  attempts: string;
  backoff: string;
}

export const newCode = (): CodeDraft => ({ builder: "python", dockerfile: "Dockerfile", command: "python main.py" });

const PRESET_BUILDERS: readonly string[] = ["python", "node", "go", "php"];
/** The builders whose command is part of the Dockerfile they write; another image is given its command when it runs. */
const writesCommand = (builder: CodeBuilder): boolean => builder === "python" || builder === "node" || builder === "php";

function codeDraft(raw: Raw): CodeDraft | null {
  if (!isMap(raw.build)) return null;
  const preset = text(raw.build.preset);
  const builder = PRESET_BUILDERS.includes(preset) ? (preset as CodeBuilder) : "dockerfile";
  const run = isMap(raw.run) ? list(raw.run.command) : [];
  return { builder, dockerfile: text(raw.build.dockerfile), command: run.length > 0 ? joinWords(run) : text(raw.build.start) };
}

/** The keys of `build` and of `run` the form writes. A command the file gives when the image runs stays there. */
function codeKeys(c: CodeDraft, inRun: boolean): { build: Raw; run: Raw } {
  const command = c.command.trim();
  const written = writesCommand(c.builder) && !inRun;
  return {
    build: defined({ preset: c.builder === "dockerfile" ? undefined : c.builder, dockerfile: c.builder === "dockerfile" ? orUndefined(c.dockerfile) : undefined, start: written ? orUndefined(command) : undefined }),
    run: !written && command !== "" ? { command: splitWords(command) } : {},
  };
}

export function jobDraft(raw: Raw): JobDraft {
  const action = ACTIONS.some((k) => raw[k] !== undefined) ? stepDraft(raw, "job") : newStep("job", "http");
  const http = isMap(raw.http) ? raw.http : {};
  const bearer = isMap(http.bearer) ? http.bearer : {};
  const retry = isMap(raw.retry) ? raw.retry : {};
  return {
    code: codeDraft(raw),
    schedule: text(raw.schedule),
    timezone: text(raw.timezone),
    timeout: text(raw.timeout),
    alertAfter: text(raw.alert_after),
    realertAfter: text(raw.realert_after),
    catchUp: raw.catch_up === true,
    paused: raw.paused === true,
    // A job has no name of its own to write: its key is its name.
    action: { ...action, name: "" },
    bearer: text(bearer.secret) ? "secret" : text(bearer.from) || text(bearer.env) ? "service" : "",
    bearerSecret: text(bearer.secret),
    bearerService: text(bearer.from),
    bearerEnv: text(bearer.env),
    attempts: text(retry.attempts),
    backoff: text(retry.backoff),
  };
}

export type JobErrors = Partial<Record<"schedule" | "timeout" | "alertAfter" | "realertAfter" | "attempts" | "backoff" | "bearer" | "image" | "command" | "url" | "database" | "dockerfile", string>>;

export function jobErrors(d: JobDraft): JobErrors {
  const out: JobErrors = d.code ? {} : { ...stepErrors(d.action) };
  if (d.code?.builder === "dockerfile" && !d.code.dockerfile.trim()) out.dockerfile = "The Dockerfile's path in the repository.";
  const s = d.schedule.trim() ? scheduleError(d.schedule) : null;
  if (s) out.schedule = s;
  for (const key of ["timeout", "realertAfter", "backoff"] as const) {
    const e = durationError(d[key]);
    if (e) out[key] = e;
  }
  const alert = intError(d.alertAfter, 1, Number.MAX_SAFE_INTEGER, "The number of failures");
  if (alert) out.alertAfter = alert;
  const attempts = intError(d.attempts, 1, MAX_RETRIES, "Attempts");
  if (attempts) out.attempts = attempts;
  else if (!d.attempts.trim() && d.backoff.trim()) out.attempts = "Say how many attempts the backoff is for.";
  if (!d.code && d.action.kind === "http") {
    if (d.bearer === "secret" && !d.bearerSecret) out.bearer = "Choose the secret.";
    if (d.bearer === "service" && (!d.bearerService || !d.bearerEnv.trim())) out.bearer = "Choose the service and name its variable.";
  }
  return out;
}

/** The keys of a job other than its action and retry, as the file writes them. */
function jobKeys(d: JobDraft): Record<string, unknown> {
  return {
    schedule: orUndefined(d.schedule),
    timezone: orUndefined(d.timezone),
    timeout: orUndefined(d.timeout),
    alert_after: intOrUndefined(d.alertAfter),
    realert_after: orUndefined(d.realertAfter),
    catch_up: d.catchUp || undefined,
    paused: d.paused || undefined,
  };
}

/** The job's action key and its value: the step's, with the bearer of an http call. */
function actionOf(d: JobDraft): { key: StepKind; value: unknown } {
  const value = stepValue(d.action)[d.action.kind];
  if (d.action.kind !== "http" || !isMap(value)) return { key: d.action.kind, value };
  const http: Raw = { ...value };
  delete http.bearer;
  if (d.bearer === "secret") http.bearer = { secret: d.bearerSecret };
  if (d.bearer === "service") http.bearer = { from: d.bearerService, env: d.bearerEnv.trim() };
  return { key: "http", value: http };
}

function retryOf(d: JobDraft): Raw | undefined {
  return d.attempts.trim() ? defined({ attempts: Number(d.attempts.trim()), backoff: orUndefined(d.backoff) }) : undefined;
}

/** What the job does, by key: its action, or the build of its code with the command it is given. */
function doesOf(d: JobDraft, inRun = false): Raw {
  if (d.code) {
    const { build, run } = codeKeys(d.code, inRun);
    return { build, ...(Object.keys(run).length > 0 ? { run } : {}) };
  }
  const { key, value } = actionOf(d);
  return { [key]: value };
}

/** A job as a new service writes it. */
export function jobValue(d: JobDraft): Raw {
  const retry = retryOf(d);
  return { kind: "job", ...defined(jobKeys(d)), ...doesOf(d), ...(retry ? { retry } : {}) };
}

/** The edits of a job (`path`: `services.<job>`; `raw`: what the file writes there). */
export function jobOps(path: Path, raw: Raw, before: JobDraft, after: JobDraft): Op[] {
  const ops = keyOps(path, raw, changed(jobKeys(before), jobKeys(after)));
  const inRun = before.code !== null && isMap(raw.run) && list(raw.run.command).length > 0;
  const a = doesOf(before, inRun);
  const b = doesOf(after, inRun);
  for (const key of ["build", ...ACTIONS]) {
    if (same(a[key], b[key])) continue;
    const [was, from, to] = [raw[key], a[key], b[key]];
    // The command of a job that runs the project's code is one key of its run: the others stay.
    const command = key === "run" && before.code !== null && after.code !== null && Object.keys(isMap(was) ? was : {}).some((k) => k !== "command");
    // What it did and still does is edited key by key; the rest is replaced.
    if (isMap(was) && ((isMap(from) && isMap(to)) || command)) ops.push(...keyOps([...path, key], was, changed(isMap(from) ? from : {}, isMap(to) ? to : {})));
    else ops.push(...keyOps(path, raw, { [key]: to }));
  }
  const ra = retryOf(before);
  const rb = retryOf(after);
  if (!same(ra, rb)) {
    if (rb === undefined || !isMap(raw.retry)) ops.push(...keyOps(path, raw, { retry: rb }));
    else ops.push(...keyOps([...path, "retry"], raw.retry, changed(ra ?? {}, rb)));
  }
  return ops;
}

// --- Backups of a database -------------------------------------------------------------------------------------------------

export interface DestinationDraft {
  /** Stable across edits, for the list's keys. */
  id: string;
  kind: "local" | "connection";
  local: string;
  connection: string;
}

export interface BackupsDraft {
  /** The database has a `backups` block. */
  enabled: boolean;
  schedule: string;
  timezone: string;
  keep: string;
  keepDays: string;
  paused: boolean;
  recipients: string[];
  destinations: DestinationDraft[];
}

/** An age public key; a post-quantum one, which age-keygen makes since age 1.4, is much longer. */
export const AGE_RECIPIENT = /^age1(?:pq1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{1952}|[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{58})$/;

export const DEFAULT_BACKUP_SCHEDULE = "0 3 * * *";

export function backupsDraft(raw: Raw): BackupsDraft {
  const b = isMap(raw.backups) ? raw.backups : undefined;
  const dests = Array.isArray(b?.destinations) ? b.destinations.filter(isMap) : [];
  return {
    enabled: b !== undefined,
    schedule: text(b?.schedule) || (b ? "" : DEFAULT_BACKUP_SCHEDULE),
    timezone: text(b?.timezone),
    keep: text(b?.keep),
    keepDays: text(b?.keep_days),
    paused: b?.paused === true,
    recipients: list(b?.recipients),
    destinations: dests.map((d, i) => ({ id: `dest-${i}`, kind: text(d.connection) ? "connection" : "local", local: text(d.local), connection: text(d.connection) })),
  };
}

export type BackupsErrors = Partial<Record<"schedule" | "keep" | "keepDays" | "recipients", string>> & { destinations?: Record<string, string> };

export function backupsErrors(d: BackupsDraft): BackupsErrors {
  if (!d.enabled) return {};
  const out: BackupsErrors = {};
  const s = scheduleError(d.schedule);
  if (s) out.schedule = s;
  const keep = intError(d.keep, 1, Number.MAX_SAFE_INTEGER, "Keep");
  if (keep) out.keep = keep;
  const days = intError(d.keepDays, 0, Number.MAX_SAFE_INTEGER, "Days");
  if (days) out.keepDays = days;
  const bad = d.recipients.map((r) => r.trim()).filter((r) => r !== "" && !AGE_RECIPIENT.test(r));
  if (bad.length > 0) out.recipients = `Not an age public key (age1…): ${bad.join(", ")}`;
  const dests: Record<string, string> = {};
  for (const dest of d.destinations) {
    if (dest.kind === "local" && !dest.local.trim().startsWith("/")) dests[dest.id] = "An absolute path on the server, such as /var/backups/keelson.";
    if (dest.kind === "connection" && !dest.connection) dests[dest.id] = "Choose the connection.";
  }
  if (Object.keys(dests).length > 0) out.destinations = dests;
  return out;
}

function backupKeys(d: BackupsDraft): Record<string, unknown> {
  const recipients = d.recipients.map((r) => r.trim()).filter(Boolean);
  return {
    schedule: orUndefined(d.schedule),
    timezone: orUndefined(d.timezone),
    keep: intOrUndefined(d.keep),
    keep_days: intOrUndefined(d.keepDays) || undefined,
    paused: d.paused || undefined,
    recipients: recipients.length > 0 ? recipients : undefined,
    destinations: d.destinations.length > 0 ? d.destinations.map((x) => (x.kind === "local" ? { local: x.local.trim() } : { connection: x.connection })) : undefined,
  };
}

/** The edits of a database's backups (`path`: `services.<db>`): key by key in the block, the block made or removed whole. */
export function backupsOps(path: Path, raw: Raw, before: BackupsDraft, after: BackupsDraft): Op[] {
  const b = isMap(raw.backups) ? raw.backups : undefined;
  if (!after.enabled) return b ? [{ op: "delete", path: [...path, "backups"] }] : [];
  if (!b) return [{ op: "set", path: [...path, "backups"], value: defined(backupKeys(after)) }];
  return keyOps([...path, "backups"], b, changed(backupKeys(before), backupKeys(after)));
}

// --- A new service ---------------------------------------------------------------------------------------------------------

export type NewKind = "image" | "build" | "static" | "job" | "database";
export type DatabaseEngine = "postgres-managed" | "mysql-managed" | "postgres-external" | "sqlite";

export interface NewServiceDraft {
  kind: NewKind;
  /** image: the repository it runs. */
  image: string;
  /** image and build: the port it listens on, for a route. */
  port: string;
  /** build: a Dockerfile of the repository, or a preset that writes one. */
  builder: "dockerfile" | "preset";
  dockerfile: string;
  preset: string;
  /** static: the globs of the files it serves. */
  from: string[];
  job: JobDraft;
  engine: DatabaseEngine;
  host: string;
  dbPort: string;
  database: string;
  user: string;
  path: string;
  /** database: back it up every night. */
  nightly: boolean;
}

/** `hasSource`: the project has code, so a new job is proposed as a script of it. */
export const newServiceDraft = (hasSource = false): NewServiceDraft => ({
  kind: "image",
  image: "",
  port: "",
  builder: "dockerfile",
  dockerfile: "Dockerfile",
  preset: "nextjs",
  from: ["dist/**"],
  job: hasSource ? { ...jobDraft({}), code: newCode(), timeout: SCRIPT_TIMEOUT } : jobDraft({}),
  engine: "postgres-managed",
  host: "",
  dbPort: "",
  database: "",
  user: "",
  path: "",
  nightly: true,
});

/** A repository with an optional tag, as the agent reads `image`. */
const IMAGE = /^[a-z0-9]+([._-][a-z0-9]+)*(:[0-9]+)?(\/[a-z0-9]+([._-][a-z0-9]+)*)*(:[A-Za-z0-9_][A-Za-z0-9_.-]{0,127})?$/;

export type NewServiceErrors = Partial<Record<"image" | "port" | "dockerfile" | "from" | "host" | "dbPort" | "database" | "user" | "path", string>> & { job?: JobErrors };

export function newServiceErrors(d: NewServiceDraft): NewServiceErrors {
  const out: NewServiceErrors = {};
  switch (d.kind) {
    case "image":
      if (!IMAGE.test(d.image.trim())) out.image = d.image.trim() ? "A repository with an optional tag, such as ghcr.io/acme/web or nginx:1.27." : "Name the image.";
      break;
    case "build":
      if (d.builder === "dockerfile" && !d.dockerfile.trim()) out.dockerfile = "The Dockerfile's path in the repository.";
      break;
    case "static":
      if (d.from.every((g) => !g.trim())) out.from = "At least one glob of the files to serve.";
      break;
    case "job": {
      const job = jobErrors(d.job);
      if (Object.keys(job).length > 0) out.job = job;
      break;
    }
    case "database":
      if (d.engine === "postgres-external") {
        for (const key of ["host", "database", "user"] as const) if (!d[key].trim()) out[key] = "Required for a database on another server.";
        const p = intError(d.dbPort, 1, 65535, "The port");
        if (p) out.dbPort = p;
      }
      if (d.engine === "sqlite" && !(d.path.trim().startsWith("/") && !d.path.trim().endsWith("/"))) out.path = "The absolute path of the database file on the server, such as /srv/app/data/app.db.";
      break;
  }
  if (d.kind === "image" || d.kind === "build") {
    const p = intError(d.port, 1, 65535, "The port");
    if (p) out.port = p;
  }
  return out;
}

/** Who can read a backup and where it goes. No key: the server's own (`platform.backups`). No destination: the server's, or the agent's default directory. */
export interface BackupTarget {
  recipients: string[];
  destinations: Raw[];
}

/** What a target adds to a `backups` section: nothing for what the server gives by itself. */
export const targetKeys = (target: BackupTarget | undefined) => ({
  ...(target && target.recipients.length > 0 ? { recipients: target.recipients } : {}),
  ...(target && target.destinations.length > 0 ? { destinations: target.destinations as Record<string, string>[] } : {}),
});

/** The service as the file will write it under `services.<name>`. */
export function newServiceValue(d: NewServiceDraft, target?: BackupTarget): Raw {
  const run = intOrUndefined(d.port) ? { run: { port: Number(d.port.trim()) } } : {};
  switch (d.kind) {
    case "image":
      return { kind: "container", image: d.image.trim(), ...run };
    case "build":
      return { kind: "container", build: d.builder === "dockerfile" ? { dockerfile: d.dockerfile.trim() } : { preset: d.preset }, ...run };
    case "static":
      return { kind: "static", from: d.from.map((g) => g.trim()).filter(Boolean) };
    case "job":
      return jobValue(d.job);
    case "database": {
      const backups = d.nightly ? { backups: { schedule: DEFAULT_BACKUP_SCHEDULE, ...targetKeys(target) } } : {};
      if (d.engine === "sqlite") return { kind: "database", engine: "sqlite", path: d.path.trim(), ...backups };
      if (d.engine === "postgres-managed" || d.engine === "mysql-managed") return { kind: "database", engine: d.engine === "mysql-managed" ? "mysql" : "postgres", managed: true, ...backups };
      return { kind: "database", engine: "postgres", host: d.host.trim(), ...(intOrUndefined(d.dbPort) ? { port: Number(d.dbPort.trim()) } : {}), database: d.database.trim(), user: d.user.trim(), ...backups };
    }
  }
}
