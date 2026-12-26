import type { Op } from "@/contract/types";
import { joinsNetwork, usersWithout, usesOps, variablesRead, type AddressEnv } from "@/lib/given-address-core";
import type { BackupTarget } from "@/lib/service-edit-core";
import type { ServiceDraft } from "@/lib/stack-detect-core";
import { isMap } from "@/lib/stage-edit-core";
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

const URL_NAME = /^(?:\w+_)?(?:REDIS\w*_(?:URL|URI|DSN|CONNECTION_STRING)|REDISCLOUD_URL|BROKER_URL)$|^(?:CELERY_RESULT_BACKEND|CELERY_BROKER)$/;
const HOST_NAME = /^(\w*REDIS\w*_)(HOST|HOSTNAME|IP)$/;
const ADDRESS_NAME = /^\w*REDIS\w*_ADDR(?:ESS)?$/;

/**
 * The variables in which a program looks for its Redis, as `uses` writes them: those its source reads and those of the example
 * file. Empty when neither names one.
 */
export function redisEnv(sources: readonly string[], example: string | undefined): AddressEnv[] {
  const names = variablesRead(sources, example);
  const isUrl = (name: string) => URL_NAME.test(name) || /^rediss?:\/\//.test(names.get(name)!);
  const out: AddressEnv[] = [...names.keys()].filter(isUrl).sort();
  for (const name of [...names.keys()].sort()) {
    if (isUrl(name)) continue;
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

/** The services a Redis can be given to: those that run a program and have no REDIS_URL yet. */
export const redisUsers = (doc: unknown): string[] => usersWithout(doc, REDIS_VARIABLE);

/** The edits that add a Redis called `name`, give its address to `users`, and save it every night when there is a key. */
export function redisOps(doc: unknown, name: string, users: readonly string[], backup?: BackupTarget): Op[] {
  const root = isMap(doc) ? doc : {};
  const taken = isMap(root.resources) && isMap(root.resources.volumes) ? root.resources.volumes : {};
  let volume = `${name}-data`;
  for (let n = 2; volume in taken; n++) volume = `${name}-data-${n}`;
  const ops: Op[] = [
    { op: "set", path: ["services", name], value: { kind: "container", image: REDIS_IMAGE, run: redisRun(volume) } },
    { op: "set", path: ["resources", "volumes", volume], value: {} },
  ];
  if (joinsNetwork(doc)) ops.push({ op: "set", path: ["network"], value: "private" });
  ops.push(...usesOps(doc, users, { service: name, env: REDIS_VARIABLE }));
  if (backup && backup.recipients.length > 0) ops.push({ op: "set", path: ["services", volumeDatabaseName(doc, volume)], value: volumeDatabase(volume, backup) });
  return ops;
}
