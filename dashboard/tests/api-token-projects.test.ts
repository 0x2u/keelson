import { describe, expect, it } from "vitest";
import { projectVerdict, reachOf, type Reach } from "@/lib/api-token-projects";
import { SERVER_ROUTES, type Call } from "@/lib/api-v1-core";

const short = (pattern: string) => pattern.replace("servers/{server}/", "");
const call = (params: Record<string, string>, query = ""): Call => ({ params, query: new URLSearchParams(query), body: undefined });
const nothing = { deployment: async () => undefined, handoff: () => undefined };

describe("what a token limited to projects may call", () => {
  it("is closed for everything about the server, and a clone", () => {
    const closed = [...new Set(SERVER_ROUTES.filter((r) => reachOf(r) === "closed").map((r) => short(r.pattern)))];
    expect(closed.filter((p) => p.includes("{ref}") || p.includes("{project}"))).toEqual(["services/{ref}/clone"]);
    // The first word of each closed route: a family that is new is seen here, and its reach decided.
    expect([...new Set(closed.map((p) => p.split("/")[0]))].sort()).toEqual(["audit", "capabilities", "connections", "delivery", "info", "notifications", "projects", "proofs", "secrets", "server", "services", "system", "traffic"]);
    expect(reachOf({ on: "server", pattern: "servers/{server}/something/new" })).toBe("closed");
    expect(reachOf({ on: "fleet", pattern: "something/new" })).toBe("closed");
  });

  it("finds the project of the rest", () => {
    const reaches: Record<string, Reach> = {
      "projects/{project}": "project",
      "projects/{project}/environments/{pr}": "project",
      "services/{ref}": "ref",
      "services/{ref}/logs/past/{id}": "ref",
      deployments: "deployments",
      "deployments/{id}": "deployment",
      "deployments/{id}/approve": "deployment",
      "handoffs/{id}/cancel": "handoff",
    };
    for (const [pattern, reach] of Object.entries(reaches)) expect(reachOf({ on: "server", pattern: `servers/{server}/${pattern}` }), pattern).toBe(reach);
  });

  it("refuses a reference it cannot read, two projects at once, and a list with no project when it has several", async () => {
    const at = (pattern: string) => ({ on: "server" as const, pattern: `servers/{server}/${pattern}` });
    expect(await projectVerdict(["shop"], at("services/{ref}"), call({ ref: "shop" }), nothing)).toMatchObject({ ok: false, status: 403 });
    expect(await projectVerdict(["shop"], at("services/{ref}"), call({ ref: "shop/web@x/../../other/web@y" }), nothing)).toMatchObject({ ok: false, status: 403 });
    expect(await projectVerdict(["shop"], at("deployments"), call({}, "project=shop&project=other"), nothing)).toMatchObject({ ok: false, status: 403 });
    expect(await projectVerdict(["shop", "blog"], at("deployments"), call({}), nothing)).toMatchObject({ ok: false, status: 403 });
    expect(await projectVerdict(["shop"], at("deployments/{id}"), call({ id: "x" }), nothing)).toMatchObject({ ok: false, status: 404 });
  });
});
