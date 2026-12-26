import { describe, expect, it } from "vitest";
import { renderProject } from "@/lib/project-file-core";
import { joinsNetwork, likelyUsers } from "@/lib/given-address-core";
import { redisOps, redisEnv, redisUsers, wantsRedis, withoutAddresses } from "@/lib/redis-core";
import { detectStack } from "@/lib/stack-detect-core";

const detect = (texts: Record<string, string>) => detectStack({ files: Object.keys(texts), texts });
const pkg = (...deps: string[]) => JSON.stringify({ scripts: { start: "node server.js" }, dependencies: Object.fromEntries(["express", ...deps].map((d) => [d, "1"])) });

describe("a Redis for a new project", () => {
  it("is known by its client, in each language", () => {
    const node = (d: string) => wantsRedis(new Set([d]), "", undefined);
    expect([node("ioredis"), node("bullmq"), node("redis-info"), node("express")]).toEqual([true, true, false, false]);
    const python = (m: string) => wantsRedis(undefined, m, undefined);
    expect([python("flask\nredis==5.0"), python("celery[redis]>=5"), python('dependencies = ["django-redis"]'), python("celery"), python("credis")]).toEqual([true, true, true, false, false]);
    const go = (m: string) => wantsRedis(undefined, "", m);
    expect([go("require github.com/redis/go-redis/v9 v9.5.1"), go("\tgithub.com/redis/go-redis/v9 v9.5.1 // indirect")]).toEqual([true, false]);
  });

  it("is added, kept in a volume, and its address given under the names the example file has", () => {
    const d = detect({ "package.json": pkg("bullmq"), "server.js": "app.listen(3000)", ".env.example": "QUEUE_URL=redis://localhost:6379\nREDIS_PASSWORD=\nAPI_KEY=\n" });
    const text = renderProject({ project: "shop", privateNetwork: true, branch: "main", trigger: { kind: "auto" }, services: d.services, hosts: {}, connections: {}, backup: { recipients: ["age1x"], destinations: [] } });
    expect(text).toContain("      - {service: redis, env: QUEUE_URL}");
    expect(text).toContain("    secrets: [API_KEY]");
    expect(text).toContain("  redis:\n    kind: container\n    image: redis:8-alpine\n");
    expect(text).toContain("      health: {exec: [redis-cli, ping]}");
    expect(text).toContain('      volumes: ["redis-data:/data"]');
    expect(text).toContain("  redis-files:\n    kind: database\n    engine: volume\n    volume: redis-data\n");
  });

  it("is the one of the compose file when there is one", () => {
    const d = detect({ "package.json": pkg("ioredis"), Dockerfile: "FROM node", "docker-compose.yml": "services:\n  app:\n    build: .\n    ports: ['3000:3000']\n  cache:\n    image: redis:7\n" });
    expect(d.services.map((s) => [s.name, s.usesServices])).toEqual([
      ["app", [{ service: "cache", env: "REDIS_URL" }]],
      ["cache", undefined],
    ]);
  });

  it("is left out for an agent that cannot give its address", () => {
    const d = detect({ "package.json": pkg("ioredis"), "server.js": "app.listen(3000)" });
    expect(d.services).toHaveLength(2);
    const old = withoutAddresses(d.services);
    expect(old).toHaveLength(1);
    expect(old[0].usesServices).toBeUndefined();
  });

  it.each<[string, string[], string | undefined, unknown[]]>([
    ["nothing", [`new Redis()`], undefined, []],
    ["its URL", [`createClient({ url: process.env.REDIS_URL })`], undefined, ["REDIS_URL"]],
    ["its host and its port", [`new Redis({ host: process.env.REDIS_HOST, port: Number(process.env.REDIS_PORT), password: process.env.REDIS_PASSWORD })`], undefined, [{ host: "REDIS_HOST", port: "REDIS_PORT" }]],
    ["two of them", [`os.getenv("REDIS_QUEUE_HOST"), os.getenv("REDIS_QUEUE_PORT"), os.environ["REDIS_CACHE_HOST"]`], undefined, [{ host: "REDIS_CACHE_HOST" }, { host: "REDIS_QUEUE_HOST", port: "REDIS_QUEUE_PORT" }]],
    ["Celery", [`Celery(broker=os.environ.get("CELERY_BROKER_URL", "redis://localhost"), backend=os.environ.get("CELERY_RESULT_BACKEND"))`], undefined, ["CELERY_BROKER_URL", "CELERY_RESULT_BACKEND"]],
    ["Go", [`redis.NewClient(&redis.Options{Addr: os.Getenv("REDIS_ADDR")})`], undefined, [{ address: "REDIS_ADDR" }]],
    ["the example file", [], `QUEUE="redis://localhost/0"\nREDIS_HOST=localhost\nDATABASE_URL=postgres://x`, ["QUEUE", { host: "REDIS_HOST" }]],
  ])("is looked for in the variables the code reads: %s", (_, sources, example, env) => {
    expect(redisEnv(sources, example)).toEqual(env);
  });

  it("says when the code names no variable", () => {
    const d = detect({ "package.json": pkg("ioredis"), "server.js": "app.listen(3000); new Redis()" });
    expect(d.services[0].usesServices).toEqual([{ service: "redis", env: "REDIS_URL" }]);
    expect(d.notes.join()).toContain("not localhost");
  });
});

describe("a Redis added to a project", () => {
  const doc = {
    project: "shop",
    services: {
      web: { kind: "container", build: { preset: "node" }, uses: [{ database: "db", env: "DATABASE_URL" }] },
      worker: { kind: "container", image: "x", env: { REDIS_URL: "redis://elsewhere" } },
      proxy: { kind: "container", image: "y" },
      report: { kind: "job", build: { preset: "python" } },
      db: { kind: "database", engine: "postgres", managed: true },
    },
  };

  it("is offered to the programs that have none, and proposed for the project's own code", () => {
    expect(redisUsers(doc)).toEqual(["web", "proxy", "report"]);
    expect(likelyUsers(doc, redisUsers(doc))).toEqual(["web", "report"]);
    expect(likelyUsers({ services: { only: { kind: "container", image: "x" } } }, ["only"])).toEqual(["only"]);
  });

  it("adds to what a service uses, and takes the project to its own network", () => {
    const ops = redisOps(doc, "redis", ["web"], { recipients: ["age1x"], destinations: [] });
    expect(ops.map((o) => o.path.join("."))).toEqual(["services.redis", "resources.volumes.redis-data", "network", "services.web.uses", "services.redis-data-files"]);
    expect(ops[3]).toMatchObject({ value: [{ database: "db", env: "DATABASE_URL" }, { service: "redis", env: "REDIS_URL" }] });
  });

  it("takes a volume that is free, keeps the network that is said, and writes no backup without a key", () => {
    const shared = { ...doc, network: "shared", resources: { volumes: { "redis-data": {} } } };
    expect(joinsNetwork(shared)).toBe(false);
    const ops = redisOps(shared, "redis", []);
    expect(ops.map((o) => o.path.join("."))).toEqual(["services.redis", "resources.volumes.redis-data-2"]);
    expect(ops[0]).toMatchObject({ value: { run: { volumes: ["redis-data-2:/data"] } } });
  });
});
