import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import type { RouteView } from "@/contract/types";
import { describeRouteOps, listOfEnv, nameSecrets, newRouteDraft, passwordScopes, passwordWrites, routeDraft, routeErrors, routeLists, routeOps, routeRows, type RouteDraft } from "@/lib/routes-edit-core";
import type { Raw } from "@/lib/stage-edit-core";

const DOC = parse(`
schema: 2
project: shop
routes:
  - host: shop.example
    to: releases
    headers: {X-Frame-Options: DENY, Cache-Control: no-store}
  - host: api.shop.example
    upstream: http://127.0.0.1:3140
    tls: {certificate: origin}
    access: {allow: [10.0.0.0/8], basic_auth: {users: {alice: PASSWORD_ALICE}, except: [/healthz]}}
environments:
  production: {server: builder}
  staging:
    server: builder
    routes:
      - hosts: [staging.shop.example, s.shop.example]
        to: [releases, fallback]
        paths: [{path: /api, to: api}]
  qa: {from: staging}
  pr:
    per: pull_request
    from: production
services:
  releases: {kind: files}
  fallback: {kind: static}
  api: {kind: container, image: shop-api}
`) as Raw;

const view = (over: Partial<RouteView>): RouteView => ({ env: "production", hosts: [], to: [], paths: [], headers: {}, allow: [], ...over });
const raw = (i: number): Raw => (DOC.routes as Raw[])[i];
const edit = (i: number, change: (d: RouteDraft) => Partial<RouteDraft>) => {
  const d = routeDraft(raw(i));
  return routeOps({ list: ["routes"], index: i }, raw(i), { ...d, ...change(d) });
};

describe("where the routes of an environment are written", () => {
  it("lists the project's routes, then each environment's own", () => {
    expect(routeLists(DOC).map((l) => [l.path.join("."), l.routes.length])).toEqual([
      ["routes", 2],
      ["environments.staging.routes", 1],
    ]);
    expect(routeLists({ project: "empty" }).map((l) => l.path)).toEqual([["routes"]]);
  });

  it("follows `from` to the environment that has its own, and gives none for a template or one the file does not declare", () => {
    expect(listOfEnv(DOC, "production")).toEqual(["routes"]);
    expect(listOfEnv(DOC, "staging")).toEqual(["environments", "staging", "routes"]);
    expect(listOfEnv(DOC, "qa")).toEqual(["environments", "staging", "routes"]);
    expect(listOfEnv(DOC, "pr")).toBeUndefined();
    expect(listOfEnv(DOC, "pr-12")).toBeUndefined();
    expect(listOfEnv({ project: "solo" }, "production")).toEqual(["routes"]);
  });
});

describe("the rows of the Routes tab", () => {
  it("shows each route of the file once, with the environments that serve it here, then a preview's routes apart", () => {
    const views = [
      view({ hosts: ["shop.example"], to: ["releases"] }),
      view({ env: "staging", hosts: ["s.shop.example", "staging.shop.example"], to: ["releases", "fallback"] }),
      view({ env: "qa", hosts: ["staging.shop.example", "s.shop.example"], to: ["releases", "fallback"] }),
      view({ env: "pr-7", hosts: ["pr-7.shop.example"], to: ["releases"] }),
    ];
    const rows = routeRows(DOC, views);
    expect(rows.map((r) => [r.at ? [...r.at.list, r.at.index].join(".") : "-", r.envs])).toEqual([
      ["routes.0", ["production"]],
      ["routes.1", []],
      ["environments.staging.routes.0", ["staging", "qa"]],
      ["-", ["pr-7"]],
    ]);
    // A route no environment serves here is shown from the file.
    expect(rows[1].view).toMatchObject({ hosts: ["api.shop.example"], upstream: "http://127.0.0.1:3140", certificate: "origin", allow: ["10.0.0.0/8"] });
  });

  it("shows the agent's routes alone, none editable, without the file", () => {
    expect(routeRows(undefined, [view({ hosts: ["a.example"] })])).toEqual([{ view: view({ hosts: ["a.example"] }), envs: ["production"] }]);
  });
});

describe("the edits of a route", () => {
  it("writes nothing when nothing changed", () => {
    expect(edit(0, () => ({}))).toEqual([]);
    expect(edit(1, () => ({}))).toEqual([]);
  });

  it("keeps `host` for one host, and lists more in `hosts`", () => {
    expect(edit(0, () => ({ hosts: ["shop.example", "www.shop.example"] }))).toEqual([{ op: "set", path: ["routes", 0, "hosts"], value: ["www.shop.example"] }]);
    expect(edit(0, () => ({ hosts: ["new.shop.example"] }))).toEqual([{ op: "set", path: ["routes", 0, "host"], value: "new.shop.example" }]);
  });

  it("writes one target and removes the others", () => {
    expect(edit(0, () => ({ target: "upstream", upstream: "http://127.0.0.1:8080" }))).toEqual([
      { op: "delete", path: ["routes", 0, "to"] },
      { op: "set", path: ["routes", 0, "upstream"], value: "http://127.0.0.1:8080" },
    ]);
    expect(edit(1, () => ({ target: "redirect", redirectTo: "https://shop.example", redirectCode: "301" }))).toEqual([
      { op: "set", path: ["routes", 1, "redirect"], value: { to: "https://shop.example", code: 301 } },
      { op: "delete", path: ["routes", 1, "upstream"] },
    ]);
  });

  it("edits the headers one by one, and removes the block when none is left", () => {
    expect(edit(0, (d) => ({ headers: [...d.headers.filter((h) => h.key !== "Cache-Control"), { key: "Referrer-Policy", value: "no-referrer" }] }))).toEqual([
      { op: "delete", path: ["routes", 0, "headers", "Cache-Control"] },
      { op: "set", path: ["routes", 0, "headers", "Referrer-Policy"], value: "no-referrer" },
    ]);
    expect(edit(0, () => ({ headers: [] }))).toEqual([{ op: "delete", path: ["routes", 0, "headers"] }]);
  });

  it("keeps what the form does not show in tls and access", () => {
    expect(edit(1, () => ({ certificate: "", allow: [] }))).toEqual([
      { op: "delete", path: ["routes", 1, "tls"] },
      // access.basic_auth stays: its users were not touched.
      { op: "delete", path: ["routes", 1, "access", "allow"] },
    ]);
  });

  it("keeps a list of targets as written, and edits path rules", () => {
    const r = (DOC.environments as Raw).staging as Raw;
    const route = (r.routes as Raw[])[0];
    const at = { list: ["environments", "staging", "routes"], index: 0 };
    const d = routeDraft(route);
    expect(d).toMatchObject({ hosts: ["staging.shop.example", "s.shop.example"], to: ["releases", "fallback"], paths: [{ path: "/api", to: "api" }] });
    expect(routeOps(at, route, { ...d, paths: [...d.paths, { path: "/docs", to: "fallback, releases" }] })).toEqual([
      {
        op: "set",
        path: ["environments", "staging", "routes", 0, "paths"],
        value: [
          { path: "/api", to: "api" },
          { path: "/docs", to: ["fallback", "releases"] },
        ],
      },
    ]);
  });

  it("adds a new route at the end of its list, written as the file would", () => {
    const d: RouteDraft = { ...newRouteDraft("api"), hosts: ["api.example"], headers: [{ key: "X-Robots-Tag", value: "noindex" }], certificate: "origin" };
    const ops = routeOps({ list: ["routes"] }, undefined, d);
    expect(ops).toEqual([{ op: "insert", path: ["routes"], index: -1, value: { host: "api.example", to: "api", headers: { "X-Robots-Tag": "noindex" }, tls: { certificate: "origin" } } }]);
    expect(describeRouteOps(ops, ["routes"])).toEqual(["Add a route for api.example"]);
    expect(describeRouteOps([{ op: "delete", path: ["routes", 2] }, { op: "set", path: ["routes", 0, "upstream"], value: "http://x" }], ["routes"])).toEqual(["Remove the route", "Set upstream to http://x"]);
  });
});

describe("what is wrong with a route", () => {
  it("asks for a host, a target and well-formed rules", () => {
    expect(routeErrors(newRouteDraft())).toEqual({ hosts: "Give the route at least one host.", to: "Choose the service that answers." });
    expect(routeErrors({ ...newRouteDraft("web"), hosts: ["https://shop.example/"] }).hosts).toMatch(/no https/);
    expect(routeErrors({ ...newRouteDraft("web"), hosts: ["a.example"], paths: [{ path: "api", to: "api" }] }).paths).toBe("A path rule starts with /.");
    expect(routeErrors({ ...newRouteDraft(), hosts: ["a.example"], target: "upstream", upstream: "127.0.0.1:3140" }).upstream).toMatch(/http/);
    expect(routeErrors({ ...newRouteDraft(), hosts: ["a.example"], target: "redirect", redirectTo: "https://b.example", headers: [{ key: "X Bad", value: "1" }] })).toEqual({ headers: "A header name has no space and no colon." });
  });
});

describe("password protection", () => {
  const withBob = (d: RouteDraft): RouteDraft => ({ ...d, users: [...d.users, { name: "bob", secret: "", password: "hunter2-hunter2" }] });

  it("writes the name of a secret in the file and keeps the password out of the edits", () => {
    const d = nameSecrets(withBob({ ...newRouteDraft("web"), hosts: ["staging.shop.example"] }), []);
    const ops = routeOps({ list: ["routes"] }, undefined, d);
    expect(ops).toEqual([{ op: "insert", path: ["routes"], index: -1, value: { host: "staging.shop.example", to: "web", access: { basic_auth: { users: { bob: "PASSWORD_STAGING_SHOP_EXAMPLE_BOB" } } } } }]);
    expect(JSON.stringify(ops)).not.toContain("hunter2");
    expect(passwordWrites(d)).toEqual([{ secret: "PASSWORD_STAGING_SHOP_EXAMPLE_BOB", value: "hunter2-hunter2" }]);
  });

  it("never names a new secret like a declared one, whose value it would overwrite", () => {
    const d = nameSecrets(withBob({ ...newRouteDraft("web"), hosts: ["a.example"] }), ["PASSWORD_A_EXAMPLE_BOB", "PASSWORD_A_EXAMPLE_BOB_2"]);
    expect(d.users[0].secret).toBe("PASSWORD_A_EXAMPLE_BOB_3");
    const two = nameSecrets({ ...newRouteDraft(), hosts: ["*.a.example"], users: ["a.b", "a-b"].map((name) => ({ name, secret: "", password: "x" })) }, []);
    expect(two.users.map((u) => u.secret)).toEqual(["PASSWORD_A_EXAMPLE_A_B", "PASSWORD_A_EXAMPLE_A_B_2"]);
  });

  it("adds, changes and removes users one by one, keeping the open paths", () => {
    expect(edit(1, withBob).length).toBe(1);
    expect(routeOps({ list: ["routes"], index: 1 }, raw(1), nameSecrets(withBob(routeDraft(raw(1))), []))).toEqual([
      { op: "set", path: ["routes", 1, "access", "basic_auth", "users", "bob"], value: "PASSWORD_API_SHOP_EXAMPLE_BOB" },
    ]);
    // A new password alone changes no line of the file.
    const changed = { ...routeDraft(raw(1)), users: [{ name: "alice", secret: "PASSWORD_ALICE", password: "new" }] };
    expect(routeOps({ list: ["routes"], index: 1 }, raw(1), changed)).toEqual([]);
    expect(passwordWrites(changed)).toEqual([{ secret: "PASSWORD_ALICE", value: "new" }]);
    // The last user takes the whole protection with it; the IP rule stays.
    expect(edit(1, () => ({ users: [] }))).toEqual([{ op: "delete", path: ["routes", 1, "access", "basic_auth"] }]);
    expect(edit(1, () => ({ users: [], allow: [] }))).toEqual([{ op: "delete", path: ["routes", 1, "access"] }]);
  });

  it("protects a route that had no access rule, and ignores a row left empty", () => {
    expect(edit(0, () => ({ users: [{ name: "", secret: "", password: "" }] }))).toEqual([]);
    const ops = routeOps({ list: ["routes"], index: 0 }, raw(0), nameSecrets(withBob(routeDraft(raw(0))), []));
    expect(ops).toEqual([{ op: "set", path: ["routes", 0, "access"], value: { basic_auth: { users: { bob: "PASSWORD_SHOP_EXAMPLE_BOB" } } } }]);
    expect(describeRouteOps(ops, ["routes"])).toEqual(["Set access to basic_auth: bob"]);
  });

  it("refuses what the agent or bcrypt would", () => {
    const errors = (name: string, password: string) => routeErrors({ ...newRouteDraft("web"), hosts: ["a.example"], users: [{ name, secret: "", password }] }).users;
    expect(errors("alice", "correct horse")).toBeUndefined();
    expect(errors("a:b", "x")).toMatch(/user name/);
    expect(errors("", "x")).toMatch(/user name/);
    expect(errors("alice", "")).toMatch(/password/);
    expect(errors("alice", "é".repeat(37))).toMatch(/72 bytes/);
    expect(errors("alice", "a\nb")).toMatch(/line break/);
  });

  it("writes a new password wherever it would otherwise be shadowed", () => {
    const held = [
      { name: "PW", scope: "server" },
      { name: "PW", scope: "env:shop/@staging" },
      { name: "PW", scope: "env:other/@staging" },
      { name: "PW", scope: "service:shop/web@staging" },
      { name: "PW", scope: "preview:shop/@previews" },
      { name: "OTHER", scope: "env:shop/@production" },
    ];
    expect(passwordScopes("shop", "PW", held)).toEqual(["project:shop", "env:shop/@staging", "preview:shop/@previews"]);
    expect(passwordScopes("shop", "NEW", [])).toEqual(["project:shop"]);
  });
});
