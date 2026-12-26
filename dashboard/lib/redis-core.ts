import type { Op } from "@/contract/types";
import { serviceNames, type BackupTarget } from "@/lib/service-edit-core";
import type { ServiceDraft } from "@/lib/stack-detect-core";
import { isMap, text } from "@/lib/stage-edit-core";
import { pythonDepends } from "@/lib/stack-source-core";
import { volumeDatabase, volumeDatabaseName } from "@/lib/volume-backup-core";

// A Redis of the project: a container like the others, on the network of the project, whose address the services that use
// it receive. Nobody else can reach it, so it has no password. Pure.

export const REDIS_IMAGE = "redis:8-alpine";
export const REDIS_VARIABLE = "REDIS_URL";

/** How it runs. It writes one file: two of them on the same volume would lose what one holds. */
const redisRun = (volume: string) => ({ strategy: "replace" as const, order: "stop_first" as const, health: { exec: ["redis-cli", "ping"] }, volumes: [`${volume}:/data`] });

/** The Redis a new project gets when its code asks for one. */
export function redisDraft(name: string): ServiceDraft {
  const volume = `${name}-data`;
  return {
    name,
    kind: "container",
    stack: "redis",
    why: "The code depends on a Redis client. Only this project reaches it, and the services that use it receive its address.",
    dir: "",
    image: REDIS_IMAGE,
    run: redisRun(volume),
    volumeNames: [volume],
    needs: [],
    secrets: [],
    routed: false,
  };
}

const NODE_CLIENTS = ["redis", "ioredis", "bullmq", "bull", "bee-queue", "connect-redis", "@redis/client", "@socket.io/redis-adapter", "rate-limit-redis"];
const PYTHON_CLIENTS = ["redis", "aioredis", "rq", "django-redis", "django-rq", "flask-redis", "channels-redis", "arq"];
const GO_CLIENT = /^\s*(?:require\s+)?github\.com\/(?:redis\/go-redis|go-redis\/redis|redis\/rueidis|gomodule\/redigo|hibiken\/asynq)(?:\/v\d+)?\s(?!.*\/\/ indirect)/m;

/** Whether a directory depends on a client of Redis: the dependencies of its package.json, its Python manifests, its go.mod. */
export function wantsRedis(dependencies: ReadonlySet<string> | undefined, python: string, goMod: string | undefined): boolean {
  if (dependencies !== undefined && NODE_CLIENTS.some((d) => dependencies.has(d))) return true;
  if (python !== "" && (PYTHON_CLIENTS.some((d) => pythonDepends(python, d)) || /\b(?:celery|kombu)\[[^\]]*redis/i.test(python))) return true;
  return goMod !== undefined && GO_CLIENT.test(goMod);
}

/** What a service receives of the address of another: its URL in one variable, or one variable for each part. */
export type AddressEnv = string | Record<string, string>;

const EXAMPLE_NAMES = /^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=\s*["']?(rediss?:\/\/)?/gm;
const READ_NAMES = /(?:process\.env\.|process\.env\[["'`]|\benviron(?:\.get)?[([]\s*["']|\bgetenv\(\s*["']|\bGetenv\(\s*"|\b(?:env|config|env\.str|configService\.get(?:<\w+>)?)\(\s*["'])([A-Z][A-Z0-9_]*)/g;
const URL_NAME = /^(?:\w+_)?(?:REDIS\w*_(?:URL|URI|DSN|CONNECTION_STRING)|REDISCLOUD_URL|BROKER_URL)$|^(?:CELERY_RESULT_BACKEND|CELERY_BROKER)$/;
const HOST_NAME = /^(\w*REDIS\w*_)(HOST|HOSTNAME|IP)$/;
const ADDRESS_NAME = /^\w*REDIS\w*_ADDR(?:ESS)?$/;

/**
 * The variables in which a program looks for its Redis, as `uses` writes them: those its source reads and those of the example
 * file. Empty when neither names one.
 */
export function redisEnv(sources: readonly string[], example: string | undefined): AddressEnv[] {
  const urls = new Set<string>();
  const names = new Set<string>();
  for (const [, name, url] of (example ?? "").matchAll(EXAMPLE_NAMES)) (url === undefined ? names : urls).add(name);
  for (const source of sources) for (const [, name] of source.matchAll(READ_NAMES)) names.add(name);
  for (const name of names) if (URL_NAME.test(name)) urls.add(name);
  const out: AddressEnv[] = [...urls].sort();
  for (const name of [...names].sort()) {
    const host = HOST_NAME.exec(name);
    if (host) out.push({ host: name, ...(names.has(`${host[1]}PORT`) ? { port: `${host[1]}PORT` } : {}) });
    else if (ADDRESS_NAME.test(name)) out.push({ address: name });
  }
  return out;
}

/**
 * The services without what an older agent refuses: the address of another service. Without its address, a Redis that was only
 * proposed for the code serves nothing.
 */
export const withoutAddresses = (services: readonly ServiceDraft[]): ServiceDraft[] => services.filter((s) => s.stack !== "redis").map((s) => (s.usesServices ? { ...s, usesServices: undefined } : s));

// ---- In a project that exists -------------------------------------------------------------------------------------------

/** The services a Redis can be given to: those that run a program and do not have the variable yet. */
export function redisUsers(doc: unknown): string[] {
  if (!isMap(doc) || !isMap(doc.services)) return [];
  const services = doc.services;
  return serviceNames(doc).filter((name) => {
    const s = services[name];
    if (!isMap(s) || (s.kind !== "container" && s.kind !== "job")) return false;
    const given = (isMap(s.env) && REDIS_VARIABLE in s.env) || (Array.isArray(s.secrets) && s.secrets.includes(REDIS_VARIABLE));
    return !given && !(Array.isArray(s.uses) && s.uses.some((u) => isMap(u) && u.env === REDIS_VARIABLE));
  });
}

/** Those a new Redis is proposed for: what is built from the project's code, else the only service there is. */
export function likelyRedisUsers(doc: unknown): string[] {
  const users = redisUsers(doc);
  const services = isMap(doc) && isMap(doc.services) ? doc.services : {};
  const built = users.filter((u) => isMap(services[u]) && isMap(services[u].build));
  return built.length > 0 || users.length > 1 ? built : users;
}

/** Whether adding a Redis gives the project a network of its own, where its containers know each other by name. */
export const joinsNetwork = (doc: unknown): boolean => isMap(doc) && text(doc.network) === "";

/** The edits that add a Redis called `name`, give its address to `users`, and save it every night when there is a key. */
export function redisOps(doc: unknown, name: string, users: readonly string[], backup?: BackupTarget): Op[] {
  const root = isMap(doc) ? doc : {};
  const services = isMap(root.services) ? root.services : {};
  const taken = isMap(root.resources) && isMap(root.resources.volumes) ? root.resources.volumes : {};
  let volume = `${name}-data`;
  for (let n = 2; volume in taken; n++) volume = `${name}-data-${n}`;
  const ops: Op[] = [
    { op: "set", path: ["services", name], value: { kind: "container", image: REDIS_IMAGE, run: redisRun(volume) } },
    { op: "set", path: ["resources", "volumes", volume], value: {} },
  ];
  if (joinsNetwork(doc)) ops.push({ op: "set", path: ["network"], value: "private" });
  for (const user of users) {
    const s = services[user];
    const uses = isMap(s) && Array.isArray(s.uses) ? s.uses : [];
    ops.push({ op: "set", path: ["services", user, "uses"], value: [...uses, { service: name, env: REDIS_VARIABLE }] });
  }
  if (backup && backup.recipients.length > 0) ops.push({ op: "set", path: ["services", volumeDatabaseName(doc, volume)], value: volumeDatabase(volume, backup) });
  return ops;
}
