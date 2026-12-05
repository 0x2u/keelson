import type { Op, RouteView } from "@/contract/types";
import { isMap, keyOps, list, same, text, type Path, type Raw } from "@/lib/stage-edit-core";

// The form of a route of a project instead of its YAML: its hosts, where it sends the traffic (a service, an ordered list
// of files services, a redirect, an address that is not a service), its headers, its certificate and who may reach it. A
// route is edited where the file writes it (`routes.<i>`, or `environments.<env>.routes.<i>` for an environment that has
// its own routes, which replace the project's there), key by key: what the form does not show is kept as written, and
// only what the operator changed is sent. Pure.

/** A list of routes of the file: the project's, or the one an environment writes to replace it. */
export interface RouteList {
  /** Undefined for the project's own `routes`. */
  env?: string;
  path: Path;
  routes: unknown[];
}

/** The lists of routes the file writes: the project's first (even when it has none yet), then each environment's own. */
export function routeLists(doc: unknown): RouteList[] {
  const top: RouteList = { path: ["routes"], routes: isMap(doc) && Array.isArray(doc.routes) ? doc.routes : [] };
  const envs = isMap(doc) && isMap(doc.environments) ? doc.environments : {};
  const own = Object.entries(envs).flatMap(([env, e]): RouteList[] => (isMap(e) && Array.isArray(e.routes) ? [{ env, path: ["environments", env, "routes"], routes: e.routes }] : []));
  return [top, ...own];
}

/**
 * The list an environment's routes come from: its own, else the one of the environment it starts `from`, else the
 * project's. Undefined for an environment the file does not declare while it declares some (a preview made from a
 * template: its hosts are generated) and for a template, whose instances start without the project's routes.
 */
export function listOfEnv(doc: unknown, env: string, seen: ReadonlySet<string> = new Set()): Path | undefined {
  const envs = isMap(doc) && isMap(doc.environments) ? doc.environments : {};
  const e = envs[env];
  if (Array.isArray(isMap(e) ? e.routes : undefined)) return ["environments", env, "routes"];
  if (!isMap(e)) return Object.keys(envs).length === 0 || env === "production" ? ["routes"] : undefined;
  if (typeof e.per === "string" && e.per !== "") return undefined;
  if (typeof e.from === "string" && e.from !== "" && !seen.has(env)) return listOfEnv(doc, e.from, new Set([...seen, env]));
  return ["routes"];
}

const hostsOf = (raw: Raw): string[] => [...(text(raw.host) ? [text(raw.host)] : []), ...list(raw.hosts)];
const toList = (v: unknown): string[] => (Array.isArray(v) ? list(v) : text(v) ? [text(v)] : []);

/** A route of the file as the agent shows one: for a route no environment of this server serves. */
export function viewOfRaw(raw: Raw, env: string): RouteView {
  const redirect = isMap(raw.redirect) ? raw.redirect : undefined;
  const headers = isMap(raw.headers) ? Object.fromEntries(Object.entries(raw.headers).map(([k, v]) => [k, text(v)])) : {};
  const certificate = isMap(raw.tls) ? text(raw.tls.certificate) : "";
  return {
    env,
    hosts: hostsOf(raw),
    to: toList(raw.to),
    paths: Array.isArray(raw.paths) ? raw.paths.filter(isMap).map((p) => ({ path: text(p.path), to: toList(p.to) })) : [],
    ...(text(raw.upstream) ? { upstream: text(raw.upstream) } : {}),
    ...(redirect ? { redirect: { to: text(redirect.to), code: Number(redirect.code) || 308 } } : {}),
    headers,
    ...(certificate ? { certificate } : {}),
    allow: isMap(raw.access) ? list(raw.access.allow) : [],
  };
}

/** One route on the Routes tab: what it does, the environments it serves here, and where the file writes it. */
export interface RouteRow {
  view: RouteView;
  envs: string[];
  /** Where the file writes it; absent for a route that cannot be edited here (a preview's). */
  at?: { list: Path; index: number; env?: string };
  raw?: Raw;
}

/**
 * The routes of the project, each once: the ones of the file in its order (with the environments of this server that
 * serve each, which the agent tells), then the ones the agent serves that the file does not write as such (a preview's).
 * Without the file, the agent's routes alone, none editable.
 */
export function routeRows(doc: unknown, views: readonly RouteView[]): RouteRow[] {
  if (doc === undefined) return views.map((view) => ({ view, envs: [view.env] }));
  const rows: RouteRow[] = routeLists(doc).flatMap((l) =>
    l.routes.flatMap((raw, index): RouteRow[] => (isMap(raw) ? [{ view: viewOfRaw(raw, l.env ?? ""), envs: [], at: { list: l.path, index, ...(l.env ? { env: l.env } : {}) }, raw }] : [])),
  );
  const loose: RouteRow[] = [];
  for (const view of views) {
    const path = listOfEnv(doc, view.env);
    const row = path && rows.find((r) => r.at && same(r.at.list, path) && same([...r.view.hosts].sort(), [...view.hosts].sort()));
    if (!row) {
      loose.push({ view, envs: [view.env] });
      continue;
    }
    // The agent's view is what serves (the certificate, the defaults); the first environment's stands for the others.
    if (row.envs.length === 0) row.view = view;
    row.envs.push(view.env);
  }
  return [...rows, ...loose];
}

// --- The form --------------------------------------------------------------------------------------------------------------

export type TargetKind = "to" | "redirect" | "upstream";

export const TARGET_KINDS: { value: TargetKind; label: string }[] = [
  { value: "to", label: "A service of the project" },
  { value: "redirect", label: "A redirect" },
  { value: "upstream", label: "An address that is not a service" },
];

export const REDIRECT_CODES = ["301", "302", "303", "307", "308"] as const;

export interface PathDraft {
  path: string;
  /** The services, separated by commas: one, or static and files services in order. */
  to: string;
}

export interface RouteDraft {
  hosts: string[];
  target: TargetKind;
  /** The services that answer, in order: one, or static and files services where the first that has the file answers. */
  to: string[];
  paths: PathDraft[];
  redirectTo: string;
  /** Empty: the default (308). */
  redirectCode: string;
  upstream: string;
  headers: { key: string; value: string }[];
  /** A certificate of the server's proxy; empty: the proxy gets one by itself. */
  certificate: string;
  /** IP addresses or ranges; empty: anyone. */
  allow: string[];
}

export function routeDraft(raw: Raw): RouteDraft {
  const v = viewOfRaw(raw, "");
  const redirect = isMap(raw.redirect) ? raw.redirect : undefined;
  return {
    hosts: v.hosts,
    target: redirect ? "redirect" : v.upstream ? "upstream" : "to",
    to: v.to,
    paths: v.paths.map((p) => ({ path: p.path, to: p.to.join(", ") })),
    redirectTo: v.redirect?.to ?? "",
    redirectCode: redirect && redirect.code !== undefined ? text(redirect.code) : "",
    upstream: v.upstream ?? "",
    headers: Object.entries(v.headers).map(([key, value]) => ({ key, value })),
    certificate: v.certificate ?? "",
    allow: v.allow,
  };
}

/** A new route: to `service` when given (the Live stage of its pipeline opens the form for it). */
export const newRouteDraft = (service?: string): RouteDraft => ({ hosts: [""], target: "to", to: service ? [service] : [], paths: [], redirectTo: "", redirectCode: "", upstream: "", headers: [], certificate: "", allow: [] });

export type RouteErrors = Partial<Record<"hosts" | "to" | "paths" | "redirect" | "upstream" | "headers", string>>;

const splitNames = (v: string): string[] =>
  v
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

/** What is wrong with a route, by field; empty when it can be saved (the agent checks the rest: host names, the kinds of the services). */
export function routeErrors(d: RouteDraft): RouteErrors {
  const e: RouteErrors = {};
  const hosts = d.hosts.map((h) => h.trim()).filter(Boolean);
  if (hosts.length === 0) e.hosts = "Give the route at least one host.";
  else if (hosts.some((h) => /[\s/:]/.test(h))) e.hosts = "Write a host name alone, such as shop.example.com: no https:// and no path.";
  else if (new Set(hosts).size < hosts.length) e.hosts = "A host is listed twice.";
  if (d.target === "to") {
    if (d.to.filter(Boolean).length === 0) e.to = "Choose the service that answers.";
    const bad = d.paths.find((p) => !p.path.trim().startsWith("/") || splitNames(p.to).length === 0);
    if (bad) e.paths = !bad.path.trim().startsWith("/") ? "A path rule starts with /." : `Name the service that answers ${bad.path.trim()}.`;
  }
  if (d.target === "redirect" && !d.redirectTo.trim()) e.redirect = "Give the address to redirect to.";
  if (d.target === "upstream" && !/^https?:\/\/[^\s/]+/.test(d.upstream.trim())) e.upstream = "An http(s) address, such as http://127.0.0.1:3140.";
  const names = d.headers.map((h) => h.key.trim()).filter(Boolean);
  if (d.headers.some((h) => !h.key.trim() && h.value !== "")) e.headers = "Give each header a name.";
  else if (names.some((n) => /[\s:]/.test(n))) e.headers = "A header name has no space and no colon.";
  else if (new Set(names).size < names.length) e.headers = "A header is listed twice.";
  return e;
}

/** A list as the file writes a `to`: a string for one name, a list for more; what the file has when it says the same. */
function toValue(old: unknown, names: string[]): unknown {
  if (names.length === 0) return undefined;
  if (same(toList(old), names)) return old;
  return names.length === 1 ? names[0] : names;
}

function pathsValue(old: unknown, paths: readonly PathDraft[]): unknown {
  const rules = paths.filter((p) => p.path.trim() !== "" || p.to.trim() !== "").map((p) => ({ path: p.path.trim(), to: splitNames(p.to) }));
  if (rules.length === 0) return undefined;
  const before = Array.isArray(old) ? old.filter(isMap).map((p) => ({ path: text(p.path), to: toList(p.to) })) : [];
  if (same(before, rules)) return old;
  return rules.map((r) => ({ path: r.path, to: r.to.length === 1 ? r.to[0] : r.to }));
}

/** `host` when the file names one that way, `hosts` for several (or when the file already lists them). */
function hostKeys(raw: Raw, hosts: string[]): { host?: string; hosts?: string[] } {
  if (text(raw.host) && hosts[0] === text(raw.host)) return { host: hosts[0], hosts: hosts.length > 1 ? hosts.slice(1) : undefined };
  if (hosts.length === 1 && raw.hosts === undefined) return { host: hosts[0], hosts: undefined };
  return { host: undefined, hosts };
}

/** A whole route as the file will write it, for a new one. */
export function routeValue(d: RouteDraft): Raw {
  const out: Raw = { ...hostKeys({}, d.hosts.map((h) => h.trim()).filter(Boolean)) };
  Object.assign(out, targetKeys({}, d));
  for (const [k, v] of Object.entries(out)) if (v === undefined) delete out[k];
  const headers = Object.fromEntries(d.headers.filter((h) => h.key.trim()).map((h) => [h.key.trim(), h.value]));
  if (Object.keys(headers).length > 0) out.headers = headers;
  if (d.certificate.trim()) out.tls = { certificate: d.certificate.trim() };
  const allow = d.allow.map((a) => a.trim()).filter(Boolean);
  if (allow.length > 0) out.access = { allow };
  return out;
}

/** The keys of the target: one form is written, the others removed. */
function targetKeys(raw: Raw, d: RouteDraft): Record<string, unknown> {
  const none = { to: undefined, paths: undefined, redirect: undefined, upstream: undefined };
  switch (d.target) {
    case "redirect": {
      const code = d.redirectCode ? Number(d.redirectCode) : undefined;
      return { ...none, redirect: { to: d.redirectTo.trim(), ...(code ? { code } : {}) } };
    }
    case "upstream":
      return { ...none, upstream: d.upstream.trim() };
    case "to":
      return { ...none, to: toValue(raw.to, d.to.filter(Boolean)), paths: pathsValue(raw.paths, d.paths) };
  }
}

/** Edits of a mapping of the route whose one key the form owns (`tls.certificate`, `access.allow`): its other keys stay. */
function blockOps(base: Path, raw: Raw, key: string, field: string, next: unknown): Op[] {
  const old = raw[key];
  if (next === undefined) {
    if (old === undefined) return [];
    if (isMap(old) && Object.keys(old).some((k) => k !== field)) return keyOps([...base, key], old, { [field]: undefined });
    return [{ op: "delete", path: [...base, key] }];
  }
  return isMap(old) ? keyOps([...base, key], old, { [field]: next }) : [{ op: "set", path: [...base, key], value: { [field]: next } }];
}

/**
 * The edits that make the route at `at` (an index of the list `list`) what the draft says: key by key, so that what the
 * form does not show (comments, keys it has no field for) stays as written. A route not in the file yet (`index`
 * undefined) is added at the end of the list.
 */
export function routeOps(at: { list: Path; index?: number }, raw: Raw | undefined, d: RouteDraft): Op[] {
  if (at.index === undefined || !raw) return [{ op: "insert", path: at.list, index: -1, value: routeValue(d) }];
  if (same(routeDraft(raw), d)) return [];
  const base: Path = [...at.list, at.index];
  const ops: Op[] = keyOps(base, raw, hostKeys(raw, d.hosts.map((h) => h.trim()).filter(Boolean)));
  const target = targetKeys(raw, d);
  if (d.target === "redirect" && isMap(raw.redirect)) {
    const next = target.redirect as Raw;
    ops.push(...keyOps([...base, "redirect"], raw.redirect, { to: next.to, code: next.code }));
    delete target.redirect;
  }
  ops.push(...keyOps(base, raw, target));
  const headers = Object.fromEntries(d.headers.filter((h) => h.key.trim()).map((h) => [h.key.trim(), h.value]));
  const oldHeaders = isMap(raw.headers) ? raw.headers : undefined;
  if (Object.keys(headers).length === 0) {
    if (raw.headers !== undefined) ops.push({ op: "delete", path: [...base, "headers"] });
  } else if (oldHeaders) {
    const next: Record<string, unknown> = Object.fromEntries(Object.keys(oldHeaders).map((k) => [k, undefined]));
    for (const [k, v] of Object.entries(headers)) next[k] = text(oldHeaders[k]) === v ? oldHeaders[k] : v;
    ops.push(...keyOps([...base, "headers"], oldHeaders, next));
  } else {
    ops.push({ op: "set", path: [...base, "headers"], value: headers });
  }
  const certificate = d.certificate.trim();
  ops.push(...blockOps(base, raw, "tls", "certificate", certificate || undefined));
  const allow = d.allow.map((a) => a.trim()).filter(Boolean);
  ops.push(...blockOps(base, raw, "access", "allow", allow.length > 0 ? allow : undefined));
  return ops;
}

/** The edits in words, relative to the route: "Set upstream to http://127.0.0.1:3140", "Remove headers.X-Frame-Options". */
export function describeRouteOps(ops: readonly Op[], list: Path): string[] {
  return ops.map((o) => {
    if (o.op === "insert") {
      const hosts = isMap(o.value) ? hostsOf(o.value) : [];
      return `Add a route for ${hosts.join(", ") || "no host yet"}`;
    }
    const rel = o.path.slice(list.length + 1);
    if (rel.length === 0) return "Remove the route";
    const where = rel.join(".");
    if (o.op === "delete") return `Remove ${where}`;
    const v = o.value;
    const shown = Array.isArray(v) ? (v.every((x) => typeof x !== "object") ? v.join(", ") : `${v.length} rule${v.length === 1 ? "" : "s"}`) : isMap(v) ? Object.entries(v).map(([k, x]) => `${k}: ${Array.isArray(x) ? x.join(", ") : String(x)}`).join(", ") : String(v);
    return `Set ${where} to ${shown}`;
  });
}
