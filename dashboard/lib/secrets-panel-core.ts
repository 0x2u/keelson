import type { Environment, Ref, SecretInfo, StaleReason } from "@/contract/types";

// The secrets panel of a service: which names the project declares, where each has a value, which one wins for this service,
// and which services need a redeploy to see a change. Values never appear here: the agent lists names, scopes and dates, and
// a value is only ever written (spec: secrets are write-only).

/** A scope as the agent writes it: "server", "project:shop", "env:shop/@staging", "service:shop/web@staging", "preview:shop/@previews", "build:shop/web@production". */
export type SecretScope = string;

export const serverScope = (): SecretScope => "server";
export const projectScope = (project: string): SecretScope => `project:${project}`;
export const envScope = (project: string, env: string): SecretScope => `env:${project}/@${env}`;
export const serviceScope = (r: Ref): SecretScope => `service:${r.project}/${r.service}@${r.env}`;
export const previewScope = (project: string, template: string): SecretScope => `preview:${project}/@${template}`;
export const buildScope = (r: Ref): SecretScope => `build:${r.project}/${r.service}@${r.env}`;

export type ScopeKind = "server" | "project" | "env" | "service" | "preview" | "build";

export const scopeKind = (scope: SecretScope): ScopeKind | undefined => {
  const kind = scope.split(":", 1)[0] as ScopeKind;
  return ["server", "project", "env", "service", "preview", "build"].includes(kind) ? kind : undefined;
};

/** The project a scope belongs to; null for the server's scope and for what is not a scope. */
export function scopeProject(scope: SecretScope): string | null {
  const m = /^(?:project:([^/@]+)|(?:env|preview):([^/@]+)\/@[^/@]+|(?:service|build):([^/@]+)\/[^/@]+@[^/@]+)$/.exec(scope);
  return m ? (m[1] ?? m[2] ?? m[3]) : null;
}

export interface ScopeChoice {
  scope: SecretScope;
  kind: ScopeKind;
  /** The name a person gives it. */
  label: string;
  /** What setting a value here means. */
  hint: string;
}

/**
 * Where a service's secret can live, the most precise first. The order of precedence at run time is the opposite
 * (server, project, environment, service: the most precise wins; a generated environment's preview scope has the last word).
 */
export function scopeChoices(ref: Ref, env: Pick<Environment, "kind" | "template"> | undefined): ScopeChoice[] {
  const choices: ScopeChoice[] = [
    { scope: serviceScope(ref), kind: "service", label: `This service in ${ref.env}`, hint: `Only ${ref.service} in ${ref.env}.` },
    { scope: envScope(ref.project, ref.env), kind: "env", label: `Every service in ${ref.env}`, hint: `Every service of ${ref.project} in ${ref.env}.` },
    { scope: projectScope(ref.project), kind: "project", label: "The whole project", hint: `Every service of ${ref.project} in every environment.` },
    { scope: serverScope(), kind: "server", label: "The whole server", hint: "Every project on this server." },
  ];
  if (env?.kind === "instance" && env.template) {
    choices.unshift({ scope: previewScope(ref.project, env.template), kind: "preview", label: `Every preview of ${env.template}`, hint: `Every environment generated from ${env.template}. It has the last word for them.` });
  }
  return choices;
}

/** The scopes whose values a service sees, from the weakest to the strongest: the order in which one overrides the next. */
export function visibleScopes(ref: Ref, env: Pick<Environment, "kind" | "template"> | undefined): SecretScope[] {
  const scopes = [serverScope(), projectScope(ref.project), envScope(ref.project, ref.env), serviceScope(ref)];
  if (env?.kind === "instance" && env.template) scopes.push(previewScope(ref.project, env.template));
  return scopes;
}

const BUILD_LABEL = "Builds of this service";

const labelOf = (scope: SecretScope, choices: readonly ScopeChoice[]): string => choices.find((c) => c.scope === scope)?.label ?? scope;

export interface SecretHolder {
  scope: SecretScope;
  label: string;
  updatedAt: string;
}

export interface SecretRow {
  name: string;
  /** Where it has a value and this service sees it, weakest first. */
  holders: SecretHolder[];
  /** The one that wins for this service. */
  effective?: SecretHolder;
  /** A value changed after the service's last deployment: it must be deployed again to see it. */
  redeploy?: StaleReason;
}

export interface SecretsPanel {
  /** The names the project declares, each with where it has a value. */
  rows: SecretRow[];
  /** Variables of this service's builds (not secrets: a build argument ends up in the image's history). */
  build: (SecretHolder & { name: string })[];
  /** The one scope a build variable is written to. */
  buildScopes: ScopeChoice[];
  /** Values stored for this service's scopes under a name the project no longer declares: they do nothing and can be removed. */
  orphans: (SecretHolder & { name: string })[];
  scopes: ScopeChoice[];
  /** Whether the panel has anything to redeploy. */
  redeploy: number;
}

/**
 * The panel of one service. `infos` is what the agent lists (every scope of the project is enough: the ones this service does
 * not see are left out), `declared` the project's `secrets:`, `stale` the service's `stale` (from ServiceView).
 */
export function secretsPanel(input: { ref: Ref; env: Pick<Environment, "kind" | "template"> | undefined; declared: readonly string[]; infos: readonly SecretInfo[]; stale: readonly StaleReason[] }): SecretsPanel {
  const { ref, env, declared, infos, stale } = input;
  const scopes = scopeChoices(ref, env);
  const order = visibleScopes(ref, env);
  const mine = infos.filter((i) => order.includes(i.scope));
  const holder = (i: SecretInfo): SecretHolder => ({ scope: i.scope, label: labelOf(i.scope, scopes), updatedAt: i.updated_at });
  const byRank = (a: SecretInfo, b: SecretInfo): number => order.indexOf(a.scope) - order.indexOf(b.scope);
  const rows = [...declared].sort().map((name): SecretRow => {
    const holders = mine.filter((i) => i.name === name).sort(byRank).map(holder);
    const redeploy = stale.find((s) => s.kind === "secret" && s.name === name);
    return { name, holders, ...(holders.length > 0 ? { effective: holders[holders.length - 1] } : {}), ...(redeploy ? { redeploy } : {}) };
  });
  const names = new Set(declared);
  return {
    rows,
    build: infos.filter((i) => i.scope === buildScope(ref)).map((i) => ({ name: i.name, scope: i.scope, label: BUILD_LABEL, updatedAt: i.updated_at })),
    buildScopes: [{ scope: buildScope(ref), kind: "build", label: BUILD_LABEL, hint: `Arguments of the builds of ${ref.service} in ${ref.env}.` }],
    orphans: mine.filter((i) => !names.has(i.name)).sort(byRank).map((i) => ({ name: i.name, ...holder(i) })),
    scopes,
    redeploy: rows.filter((r) => r.redeploy).length,
  };
}

/** Where each of a project's declared secrets has a value, over every scope: the Resources tab. */
export function declaredStatus(declared: readonly string[], infos: readonly SecretInfo[], project: string): { name: string; scopes: SecretScope[] }[] {
  const mine = infos.filter((i) => scopeKind(i.scope) !== "build" && (i.scope === "server" || i.scope.includes(`:${project}/`) || i.scope === projectScope(project)));
  return [...declared].sort().map((name) => ({ name, scopes: mine.filter((i) => i.name === name).map((i) => i.scope).sort() }));
}

// --- What may be written -------------------------------------------------------------------------------------------------------

/** A name of a variable the way a process reads it. */
export const SECRET_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
/** A value is at most this long: a key, a token, a certificate. */
export const SECRET_VALUE_MAX = 64 * 1024;

export interface SecretWrite {
  scope: SecretScope;
  name: string;
  value: string;
}

/**
 * Checks a value about to be written: a well-formed name, one the project declares (a build scope takes any), a scope the
 * service has, and a value that is not empty and fits. Returns the field and the sentence of the first problem.
 */
export function checkSecretWrite(w: SecretWrite, declared: readonly string[], allowed: readonly SecretScope[]): { field: "scope" | "name" | "value"; message: string } | undefined {
  if (!allowed.includes(w.scope)) return { field: "scope", message: "That scope does not apply to this service." };
  if (!SECRET_NAME.test(w.name)) return { field: "name", message: "A name has letters, digits and underscores, and does not start with a digit." };
  if (scopeKind(w.scope) !== "build" && !declared.includes(w.name)) return { field: "name", message: `${w.name} is not declared: add it to secrets: in the project's file first.` };
  if (w.value === "") return { field: "value", message: "Enter a value." };
  if (new TextEncoder().encode(w.value).length > SECRET_VALUE_MAX) return { field: "value", message: "A value is at most 64 KiB." };
  return undefined;
}
