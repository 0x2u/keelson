import type { Op } from "@/contract/types";
import { serviceNames } from "@/lib/service-edit-core";
import { isMap, text } from "@/lib/stage-edit-core";

// The address of a service of the project, given to the others: in which variables their code looks for it, and which of them
// can receive it. Pure.

/** What a service receives of the address of another: its URL in one variable, or one variable for each part. */
export type AddressEnv = string | Record<string, string>;

const EXAMPLE_LINES = /^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=\s*["']?([^\s"'#]*)/gm;
const READ_NAMES = /(?:process\.env\.|process\.env\[["'`]|\benviron(?:\.get)?[([]\s*["']|\$_ENV\[\s*["']|\bgetenv\(\s*["']|\bGetenv\(\s*"|\b(?:env|config|env\.str|configService\.get(?:<\w+>)?)\(\s*["'])([A-Z][A-Z0-9_]*)/g;
const DESTRUCTURED = /\{([^{}]*)\}\s*=\s*process\.env\b/g;

/** The variables a program reads, by its source and its example file, with the value the example gives each. */
export function variablesRead(sources: readonly string[], example: string | undefined): Map<string, string> {
  const out = new Map<string, string>();
  for (const [, name, value] of (example ?? "").matchAll(EXAMPLE_LINES)) out.set(name, value);
  const read = (name: string) => {
    if (!out.has(name)) out.set(name, "");
  };
  for (const source of sources) {
    for (const [, name] of source.matchAll(READ_NAMES)) read(name);
    for (const [, names] of source.matchAll(DESTRUCTURED)) for (const [, name] of names.matchAll(/(?:^|,)\s*([A-Z][A-Z0-9_]*)/g)) read(name);
  }
  return out;
}

/** The programs of a project that do not have the variable yet. */
export function usersWithout(doc: unknown, variable: string): string[] {
  if (!isMap(doc) || !isMap(doc.services)) return [];
  const services = doc.services;
  const receives = (env: unknown) => env === variable || (isMap(env) && Object.values(env).includes(variable));
  return serviceNames(doc).filter((name) => {
    const s = services[name];
    if (!isMap(s) || (s.kind !== "container" && s.kind !== "job")) return false;
    const given = (isMap(s.env) && variable in s.env) || (Array.isArray(s.secrets) && s.secrets.includes(variable));
    return !given && !(Array.isArray(s.uses) && s.uses.some((u) => isMap(u) && receives(u.env)));
  });
}

/** Those of `users` a new address is proposed for: what is built from the project's code, else the only service there is. */
export function likelyUsers(doc: unknown, users: readonly string[]): string[] {
  const services = isMap(doc) && isMap(doc.services) ? doc.services : {};
  const built = users.filter((u) => isMap(services[u]) && isMap(services[u].build));
  return built.length > 0 || users.length > 1 ? built : [...users];
}

/** Whether giving the address of a container gives the project a network of its own, where its containers know each other by name. */
export const joinsNetwork = (doc: unknown): boolean => isMap(doc) && text(doc.network) === "";

/** The edits that add a use to each of `users`. */
export function usesOps(doc: unknown, users: readonly string[], use: Record<string, string>): Op[] {
  const services = isMap(doc) && isMap(doc.services) ? doc.services : {};
  return users.map((user) => {
    const s = services[user];
    return { op: "set", path: ["services", user, "uses"], value: [...(isMap(s) && Array.isArray(s.uses) ? s.uses : []), use] };
  });
}
