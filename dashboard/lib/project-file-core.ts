import { keptBackups } from "@/lib/kept-files-core";
import { DEFAULT_BACKUP_SCHEDULE, targetKeys, type BackupTarget } from "@/lib/service-edit-core";
import type { ServiceDraft, Probe, Step } from "@/lib/stack-detect-core";

// The text of a project file (schema 2) written from the services the wizard proposes. The key order and the flow style are
// those of docs/examples/projects/*.yaml, so a proposal reads like the files people already know. Nothing here validates: the
// agent does that, live, on the text (POST /projects/{p}/config/validate), and the operator edits the text, not this model.

/** Where the code comes from: a repository of the source provider, or a checkout kept on the server. */
export type SourceSpec = { repo: string; branch?: string } | { dir: string };

/**
 * What starts a deployment of a service that is built from source. `auto` keeps each service's own: a push, or a tag for a release.
 * `manual` writes no `on:` at all: the service is deployed on demand only, which is what a repository read with no GitHub
 * connection can honestly say (nothing tells the dashboard of a push).
 */
export type TriggerChoice = { kind: "auto" } | { kind: "push" } | { kind: "tag"; glob: string } | { kind: "manual" };

export interface ProjectSpec {
  project: string;
  /** Absent for a project that only runs images. */
  source?: SourceSpec;
  /** The branch a push deploys. */
  branch: string;
  trigger: TriggerChoice;
  services: readonly ServiceDraft[];
  /** The host typed for each routed service, by service name; empty or missing means no route. */
  hosts: Readonly<Record<string, string>>;
  /** The connection chosen for each type a service needs ("discord" → "discord/helper"); null or missing means none yet. */
  connections: Readonly<Record<string, string | null | undefined>>;
  /** The key and destinations of the databases' backups; absent, they are the server's own. */
  backup?: BackupTarget;
  /** Gives the project a network of its own: every new project, on an agent that knows the key. */
  privateNetwork?: boolean;
  /** Tries the migrations on a copy of the database first, on an agent that can. */
  rehearsal?: boolean;
  /** A first line saying where the proposal comes from. */
  origin?: string;
}

const PLAIN = /^(?:[A-Za-z0-9_./@]|-[A-Za-z])[A-Za-z0-9_./@:+-]*$/;
const RESERVED = /^(?:true|false|null|yes|no|on|off|~|[-+]?\d[\d_.eE+-]*)$/i;

/** A scalar as YAML text: bare when it reads back as the same string, double-quoted otherwise. In flow style a colon is always quoted. */
export function scalar(v: string | number | boolean, inFlow = false): string {
  if (typeof v !== "string") return String(v);
  return PLAIN.test(v) && !RESERVED.test(v) && !v.endsWith(":") && !(inFlow && v.includes(":")) ? v : JSON.stringify(v);
}

type Flow = string | number | boolean | readonly Flow[] | { readonly [key: string]: Flow | undefined };

/** A value in flow style: `{a: 1, b: [x, y]}`. A key with no value is left out. */
export function flow(v: Flow): string {
  if (Array.isArray(v)) return `[${v.map(flow).join(", ")}]`;
  if (typeof v === "object") {
    const entries = Object.entries(v as Record<string, Flow | undefined>).filter(([, x]) => x !== undefined);
    return `{${entries.map(([k, x]) => `${k}: ${flow(x as Flow)}`).join(", ")}}`;
  }
  return scalar(v, true);
}

/** What gives a project a network of its own. */
export const PRIVATE_NETWORK = "network: private";

const probe = (p: Probe): Flow => p;

function stepLines(steps: readonly Step[], indent: string): string[] {
  const lines: string[] = [];
  for (const s of steps) {
    lines.push(`${indent}- name: ${scalar(s.name)}`);
    lines.push(`${indent}  run: ${flow({ image: s.image, command: s.command })}`);
    if (s.secrets !== undefined && s.secrets.length > 0) lines.push(`${indent}  secrets: ${flow(s.secrets)}`);
    if (s.retry !== undefined) lines.push(`${indent}  retry: ${flow(s.retry)}`);
  }
  return lines;
}

/** `run:` in flow style when it is short, one key per line when it says more. */
function runLines(run: NonNullable<ServiceDraft["run"]>): string[] {
  const entries = Object.entries({ strategy: run.strategy, order: run.order, port: run.port, health: run.health === undefined ? undefined : probe(run.health), restart: run.restart, volumes: run.volumes }).filter(([, v]) => v !== undefined) as [string, Flow][];
  if (entries.length === 0) return [];
  if (entries.length <= 2 && run.strategy === undefined) return [`    run: ${flow(Object.fromEntries(entries))}`];
  return ["    run:", ...entries.map(([k, v]) => `      ${k}: ${flow(v)}`)];
}

const builtFromSource = (s: ServiceDraft): boolean => s.kind === "static" || s.kind === "files" || s.build !== undefined;

function onOf(s: ServiceDraft, spec: ProjectSpec): string | null {
  if (!builtFromSource(s) || spec.trigger.kind === "manual") return null;
  const tag = spec.trigger.kind === "tag" ? spec.trigger.glob : spec.trigger.kind === "auto" ? s.onTag : undefined;
  return tag !== undefined ? flow({ tag }) : flow({ push: { branches: [spec.branch] } });
}

function serviceLines(s: ServiceDraft, spec: ProjectSpec): string[] {
  const out = [`  ${scalar(s.name)}:`, `    kind: ${s.kind}`];
  if (s.kind === "database") {
    out.push(`    engine: ${s.engine ?? "postgres"}`);
    if (s.managed === true) out.push("    managed: true");
    if (s.backups !== undefined) out.push(`    backups: ${flow({ ...s.backups, ...targetKeys(spec.backup) } as Flow)}`);
    return out;
  }
  if (s.schedule !== undefined) out.push(`    schedule: ${scalar(s.schedule)}`);
  if (s.timezone !== undefined) out.push(`    timezone: ${scalar(s.timezone)}`);
  if (s.timeout !== undefined) out.push(`    timeout: ${scalar(s.timeout)}`);
  if (s.image !== undefined) out.push(`    image: ${scalar(s.image)}`);
  if (s.build !== undefined) {
    const b = s.build;
    out.push(`    build: ${flow({ preset: b.preset, node: b.node, python: b.python, php: b.php, dockerfile: b.dockerfile, context: b.context, install: b.install, build_command: b.build_command, start: b.start, keep: b.keep })}`);
  }
  if (s.env !== undefined) out.push(`    env: ${flow(s.env)}`);
  if (s.run !== undefined) out.push(...runLines(s.run));
  if (s.from !== undefined) out.push(`    from: ${flow(s.from)}`);
  if (s.serve !== undefined) out.push(`    serve: ${flow({ try_files: s.serve.tryFiles })}`);
  if (s.beforeBuild !== undefined && s.beforeBuild.length > 0) out.push("    before_build:", ...stepLines(s.beforeBuild, "      "));
  if (s.steps !== undefined && s.steps.length > 0) out.push("    steps:", ...stepLines(s.steps, "      "));
  if (s.publish !== undefined) out.push("    publish:", ...s.publish.map((p) => `      - ${flow({ target: p.target, from: p.from })}`));
  if (s.keep !== undefined) out.push(`    keep: ${s.keep}`);
  const on = onOf(s, spec);
  if (on !== null) out.push(`    on: ${on}`);
  const uses: Flow[] = [];
  for (const type of s.needs) {
    const ref = spec.connections[type];
    if (ref) uses.push({ connection: ref });
  }
  for (const db of s.usesDatabase ?? []) for (const env of s.databaseEnv ?? ["DATABASE_URL"]) uses.push({ database: db, env, ...(s.databaseScheme ? { scheme: s.databaseScheme } : {}) });
  for (const { service, env } of s.usesServices ?? []) uses.push({ service, env });
  if (uses.length > 0) out.push("    uses:", ...uses.map((u) => `      - ${flow(u)}`));
  if (s.secrets.length > 0) out.push(`    secrets: ${flow(s.secrets)}`);
  if (s.beforeActivate !== undefined && s.beforeActivate.length > 0) {
    // Only the platform's own database can be copied.
    const rehearsed = spec.rehearsal === true && (s.usesDatabase ?? []).length > 0;
    out.push("    before_activate:", ...s.beforeActivate.map((a) => `      - ${flow({ name: a.name, ...(rehearsed ? { rehearse: true } : {}), run: { command: a.command } })}`));
  }
  return out;
}

/** The routes: a host typed for services that answer HTTP, services with the same host sharing one route. */
export function routesOf(services: readonly ServiceDraft[], hosts: Readonly<Record<string, string>>): { host: string; to: string[] }[] {
  const byHost = new Map<string, string[]>();
  for (const s of services) {
    const host = (hosts[s.name] ?? "").trim().toLowerCase();
    if (!s.routed || host === "") continue;
    byHost.set(host, [...(byHost.get(host) ?? []), s.name]);
  }
  return [...byHost].map(([host, to]) => ({ host, to }));
}

/** The text of the proposed project file. */
export function renderProject(spec: ProjectSpec): string {
  const lines: string[] = [];
  if (spec.origin !== undefined) lines.push(`# ${spec.origin}`);
  lines.push("schema: 2", `project: ${scalar(spec.project)}`);
  if (spec.privateNetwork) lines.push(PRIVATE_NETWORK);
  if (spec.source !== undefined) lines.push(`source: ${flow("repo" in spec.source ? { repo: spec.source.repo, branch: spec.source.branch } : { dir: spec.source.dir })}`);
  lines.push("services:");
  for (const s of spec.services) lines.push(...serviceLines(s, spec));
  // A backup without a key fails: one is written only when there is a key.
  if (spec.backup !== undefined && spec.backup.recipients.length > 0) {
    for (const { name, ...db } of keptBackups(spec.services)) {
      lines.push(`  ${scalar(name)}:`, "    kind: database", ...Object.entries(db).map(([k, v]) => `    ${k}: ${scalar(v)}`), `    backups: ${flow({ schedule: DEFAULT_BACKUP_SCHEDULE, ...targetKeys(spec.backup) } as Flow)}`);
    }
  }
  const secrets = [...new Set(spec.services.flatMap((s) => s.secrets))].sort();
  if (secrets.length > 0) lines.push(`secrets: ${flow(secrets)}`);
  const volumes = [...new Set(spec.services.flatMap((s) => s.volumeNames ?? []))].sort();
  if (volumes.length > 0) lines.push(`resources: ${flow({ volumes: Object.fromEntries(volumes.map((v) => [v, {}])) })}`);
  const routes = routesOf(spec.services, spec.hosts);
  if (routes.length > 0) {
    lines.push("routes:");
    for (const r of routes) lines.push(`  - ${flow({ host: r.host, to: r.to.length === 1 ? r.to[0] : r.to })}`);
  }
  return `${lines.join("\n")}\n`;
}

/** The project's name as the file says it (`project:` at the top level), or null when there is none. For a file that is imported. */
export function projectNameOf(text: string): string | null {
  const m = /^project:[ \t]*["']?([A-Za-z0-9][A-Za-z0-9_-]*)["']?[ \t]*(?:#.*)?$/m.exec(text);
  return m ? m[1] : null;
}
