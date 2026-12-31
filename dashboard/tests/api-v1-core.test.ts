import { describe, expect, it } from "vitest";
import { endpoints } from "@/contract/endpoints";
import {
  Reader,
  SERVER_ROUTES,
  errorBody,
  findRoute,
  intParam,
  matchPattern,
  mergeDeployments,
  queryOf,
  splitPath,
  statusOf,
  type RouteBase,
} from "@/lib/api-v1-core";
import { parseRef } from "@/lib/agent-core";
import { STREAM_ROUTES } from "@/lib/api-v1-streams";
import { failure } from "@/lib/ops/result";
import { deployment, ref } from "./fixtures";

const ALL = [...SERVER_ROUTES, ...STREAM_ROUTES];
/** The streams that never end: the browser's, not the API's. */
const ENDLESS = ["GET /v2/events", "GET /v2/services/{ref}/stats/stream"];
const patternOf = (path: string): string => `servers/{server}${path.slice("/v2".length)}`;

describe("the table", () => {
  it("has one route for a method and a path", () => {
    const keys = ALL.map((r) => `${r.method} ${r.pattern}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("reflects every read of the agent that answers JSON, under its own path, and needs only the read scope for it", () => {
    for (const [key, spec] of Object.entries(endpoints)) {
      if (spec.method !== "GET" || spec.auth !== "read" || "rawResponse" in spec || ENDLESS.includes(key)) continue;
      const route = ALL.find((r) => r.method === "GET" && r.pattern === patternOf(spec.path));
      expect(route, key).toBeDefined();
      expect(route?.scope, key).toBe("read");
    }
  });

  it("leaves out, by name, what is not an API of the dashboard: endless streams, the metrics text, archives and the agent's own binary, the library of connections, and the rows of a database, the start of the proxy, the clean-up of a disk, the backup and the restart of a server and the rotation of credentials (the session's only)", () => {
    const left = Object.entries(endpoints)
      .filter(([, spec]) => !ALL.some((r) => r.method === spec.method && r.pattern === patternOf(spec.path)))
      .map(([key]) => key)
      .sort();
    expect(left).toEqual(
      [
        "DELETE /v2/connections/{type}/{name}",
        "DELETE /v2/server/credentials/rotation/{id}",
        "DELETE /v2/server/postgres/previous",
        "DELETE /v2/server/restart",
        "GET /v2/events",
        "GET /v2/health",
        "GET /v2/metrics",
        "GET /v2/services/{ref}/stats/stream",
        "POST /v2/artifacts/export",
        "POST /v2/connections/{type}/{name}/test",
        "POST /v2/enroll",
        "POST /v2/notifications/server",
        "POST /v2/notifications/site",
        "POST /v2/sites/visit",
        "POST /v2/server/backups",
        "POST /v2/server/backups/restore",
        "POST /v2/server/recovery-drill",
        "POST /v2/server/credentials/rotation",
        "POST /v2/server/credentials/rotation/{id}/confirm",
        "POST /v2/server/mysql/update",
        "POST /v2/server/postgres/revert",
        "POST /v2/server/postgres/update",
        "POST /v2/server/postgres/upgrade",
        "POST /v2/server/proxy/enable",
        "POST /v2/services/{ref}/explore/rows",
        "POST /v2/system/cleanup",
        "PUT /v2/artifacts/import",
        "PUT /v2/connections/{type}/{name}",
        "PUT /v2/server/dashboard-backup",
        "PUT /v2/server/restart",
        "PUT /v2/server/update",
      ].sort(),
    );
  });

  it("asks for a scope above read for every write, and for read only for a read", () => {
    for (const r of ALL) expect(r.scope === "read", `${r.method} ${r.pattern}`).toBe(r.method === "GET");
  });

  it("asks for the config scope for what edits files, secrets and projects, and the deploy scope for what only moves versions", () => {
    const scopeOf = (method: string, key: string) => ALL.find((r) => r.method === method && r.pattern === patternOf(endpoints[key as keyof typeof endpoints].path))?.scope;
    expect(scopeOf("PUT", "PUT /v2/projects/{project}/config")).toBe("config");
    expect(scopeOf("PATCH", "PATCH /v2/server/config")).toBe("config");
    expect(scopeOf("DELETE", "DELETE /v2/projects/{project}")).toBe("config");
    expect(scopeOf("PUT", "PUT /v2/secrets")).toBe("config");
    expect(scopeOf("DELETE", "DELETE /v2/secrets")).toBe("config");
    expect(scopeOf("POST", "POST /v2/server/observed/{container}/adopt")).toBe("config");
    expect(scopeOf("POST", "POST /v2/services/{ref}/rotate-password")).toBe("config");
    expect(scopeOf("POST", "POST /v2/services/{ref}/deployments")).toBe("deploy");
    expect(scopeOf("POST", "POST /v2/services/{ref}/rollback")).toBe("deploy");
    expect(scopeOf("POST", "POST /v2/deployments/{id}/approve")).toBe("deploy");
    expect(scopeOf("POST", "POST /v2/services/{ref}/runs")).toBe("deploy");
  });

  it("has no route that manages API tokens: they are made and revoked in the dashboard only", () => {
    for (const r of ALL) expect(r.pattern).not.toMatch(/token/i);
  });

  it("names the server in the path of every route of a server", () => {
    for (const r of ALL) expect(r.pattern.startsWith("servers/{server}/"), r.pattern).toBe(true);
  });
});

describe("splitPath", () => {
  it("gives the decoded segments after /api/v1, a service's reference being one", () => {
    expect(splitPath("/api/v1/servers")).toEqual(["servers"]);
    expect(splitPath("/api/v1/servers/s1/services/shop%2Fweb%40production/logs")).toEqual(["servers", "s1", "services", "shop/web@production", "logs"]);
    expect(splitPath("/api/v1/projects/")).toEqual(["projects"]);
    expect(splitPath("/api/v1")).toEqual([]);
  });

  it("refuses what is not under the API and what could climb out of it", () => {
    for (const path of ["/api/v2/servers", "/api/v1x/servers", "/servers", "/api/v1/a//b", "/api/v1/../x", "/api/v1/%2e%2e/x", "/api/v1/a/./b", "/api/v1/a%5Cb", "/api/v1/a%00b", "/api/v1/%zz"]) {
      expect(splitPath(path), path).toBeNull();
    }
  });
});

describe("matching", () => {
  it("takes the parameters of a pattern from the segments", () => {
    expect(matchPattern("servers/{server}/services/{ref}", ["servers", "s1", "services", "shop/web@production"])).toEqual({ server: "s1", ref: "shop/web@production" });
    expect(matchPattern("servers/{server}", ["servers", "s1", "x"])).toBeUndefined();
    expect(matchPattern("servers/{server}/info", ["servers", "s1", "system"])).toBeUndefined();
  });

  it("finds the route of a method, and says which methods answer a path when its own does not", () => {
    const routes: RouteBase[] = [
      { method: "GET", pattern: "a/{x}", scope: "read" },
      { method: "PUT", pattern: "a/{x}", scope: "config" },
    ];
    expect(findRoute(routes, "PUT", ["a", "1"])).toMatchObject({ found: "route", params: { x: "1" } });
    expect(findRoute(routes, "POST", ["a", "1"])).toEqual({ found: "method", allow: ["GET", "PUT"] });
    expect(findRoute(routes, "GET", ["b"])).toEqual({ found: "none" });
  });
});

describe("answers", () => {
  it("keeps what the caller did wrong and an agent that is not available, and tells any other failure as a bad gateway", () => {
    for (const status of [400, 403, 404, 409, 503]) expect(statusOf({ status })).toBe(status);
    for (const status of [401, 402, 500, 502, 0]) expect(statusOf({ status })).toBe(502);
  });

  it("tells the code, the lines of a document that is wrong and the hash a changed file now has, and never leaks the agent's refusal of the dashboard's credentials as the caller's", () => {
    const changed = failure("changed", "the file changed", 409, { hash: "h2", issues: [{ severity: "error", path: "services.web", message: "wrong" }] });
    expect(changed.ok ? null : errorBody(changed.error)).toEqual({ error: "the file changed", code: "changed", issues: [{ severity: "error", path: "services.web", message: "wrong" }], hash: "h2" });
    const plain = failure("not_found", "no such project", 404);
    expect(plain.ok ? null : errorBody(plain.error)).toEqual({ error: "no such project", code: "not_found" });
    const refused = failure("unauthorized", "the signature does not match", 401);
    expect(refused.ok ? null : errorBody(refused.error).error).toBe("the agent refused the dashboard's credentials");
  });
});

describe("Reader", () => {
  it("reads typed fields and finds nothing wrong in a body that has only them", () => {
    const r = new Reader({ a: "x", b: true, c: 3, d: ["p"], e: { k: "v" }, f: { any: 1 }, g: [1] });
    expect([r.str("a"), r.bool("b"), r.int("c"), r.strings("d"), r.stringMap("e"), r.object("f"), r.list("g")]).toEqual(["x", true, 3, ["p"], { k: "v" }, { any: 1 }, [1]]);
    expect(r.error()).toBeUndefined();
  });

  it("takes no body, or null, as an empty one, and refuses one that is not an object", () => {
    expect(new Reader(undefined).error()).toBeUndefined();
    expect(new Reader(null).error()).toBeUndefined();
    for (const body of ["x", 3, [1]]) expect(new Reader(body).error()).toMatchObject({ ok: false, error: { code: "invalid", status: 400 } });
  });

  it("names the field that has the wrong type, the first one", () => {
    const r = new Reader({ tag: 3, force: "yes" });
    expect(r.str("tag")).toBeUndefined();
    expect(r.bool("force")).toBeUndefined();
    expect(r.error()).toMatchObject({ ok: false, error: { code: "invalid", issues: [{ path: "tag" }] } });
  });

  it("refuses a field nobody asked for: a typo must not make a deploy go out without its tag", () => {
    const r = new Reader({ tag: "v1", tga: "v2" });
    r.str("tag");
    expect(r.error()).toMatchObject({ ok: false, error: { issues: [{ path: "tga", message: "tga is not a field of this request." }] } });
  });
});

describe("helpers", () => {
  it("splits a service's reference, and nothing that is not one", () => {
    expect(parseRef("shop/web@production")).toEqual(ref());
    for (const bad of ["shop", "shop/web", "shop/web@", "a/b/c@d", "shop/web@a@b", "", "/web@production"]) expect(parseRef(bad), bad).toBeUndefined();
  });

  it("reads a whole number from a query, the default when it is absent, null when it is wrong or out of range", () => {
    expect(intParam(null, 50, 1, 200)).toBe(50);
    expect(intParam("", 50, 1, 200)).toBe(50);
    expect(intParam("7", 50, 1, 200)).toBe(7);
    for (const bad of ["0", "201", "-1", "1.5", "abc", "1e3", "0000000000007"]) expect(intParam(bad, 50, 1, 200), bad).toBeNull();
  });

  it("gives the query as the agent takes it, a name given twice being a list", () => {
    expect(queryOf(new URLSearchParams("limit=5&status=a&status=b"))).toEqual({ limit: "5", status: ["a", "b"] });
  });
});

describe("mergeDeployments", () => {
  const web = { id: "s1", name: "web-1" };
  const db = { id: "s2", name: "db-1" };
  const snapshots = [
    { server: web, deployments: [deployment({ id: "d1", created_at: "2026-01-02T00:00:00Z" }), deployment({ id: "d2", service: "worker", status: "failed", created_at: "2026-01-04T00:00:00Z" })] },
    { server: db, deployments: [deployment({ id: "d3", project: "blog", env: "staging", created_at: "2026-01-03T00:00:00Z" })] },
  ];

  it("lists the deployments of every server newest first, each with its server", () => {
    expect(mergeDeployments(snapshots, { limit: 10 }).map((d) => [d.id, d.server.name])).toEqual([["d2", "web-1"], ["d3", "db-1"], ["d1", "web-1"]]);
  });

  it("narrows by project, service, environment and status, and cuts at the limit", () => {
    expect(mergeDeployments(snapshots, { limit: 10, project: "blog" }).map((d) => d.id)).toEqual(["d3"]);
    expect(mergeDeployments(snapshots, { limit: 10, service: "worker" }).map((d) => d.id)).toEqual(["d2"]);
    expect(mergeDeployments(snapshots, { limit: 10, env: "staging" }).map((d) => d.id)).toEqual(["d3"]);
    expect(mergeDeployments(snapshots, { limit: 10, status: "failed" }).map((d) => d.id)).toEqual(["d2"]);
    expect(mergeDeployments(snapshots, { limit: 2 }).map((d) => d.id)).toEqual(["d2", "d3"]);
  });
});
