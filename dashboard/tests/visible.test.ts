import { describe, expect, it, vi } from "vitest";
import { reachable } from "@/lib/access-core";
import type { AgentClient } from "@/lib/agent";
import { limitedAgent } from "@/lib/ops/limited-agent";
import { visibleFleet, visibleTo } from "@/lib/visible-core";
import { deployment, project, ref, service, snapshot } from "./fixtures";

const both = snapshot({
  projects: [project(), project({ name: "blog", services: [service({ project: "blog" })] })],
  deployments: [deployment(), deployment({ id: "d2", project: "blog" })],
  connections: [
    { name: "telegram/ops", type: "telegram", defined: true, fields: { chat_id: "42" }, secrets_set: [], missing: [], used_by: [ref("shop"), ref("blog")] },
    { name: "s3/backups", type: "s3", defined: true, fields: { bucket: "b" }, secrets_set: [], missing: [], used_by: [ref("blog")] },
  ],
});

describe("a server as an account sees it", () => {
  it("is whole for an admin, and takes no change from a viewer", () => {
    expect(visibleTo({ role: "admin", projects: null }, both)).toBe(both);
    expect(visibleTo({ role: "deploy", projects: null }, both)).toBe(both);
    expect(visibleTo({ role: "read", projects: null }, both).server.canDeploy).toBe(false);
  });

  it("holds only the projects of an account held to some, and nothing of the machine", () => {
    const seen = visibleTo({ role: "deploy", projects: ["shop"] }, both);
    expect(seen.projects.map((p) => p.name)).toEqual(["shop"]);
    expect(seen.deployments.map((d) => d.project)).toEqual(["shop"]);
    expect(seen.connections).toEqual([{ name: "telegram/ops", type: "telegram", defined: true, fields: {}, secrets_set: [], missing: [], used_by: [ref("shop")] }]);
    expect(JSON.stringify(seen)).not.toContain("blog");
    for (const key of ["info", "system", "health", "proxy"] as const) expect(seen[key], key).toBeUndefined();
  });

  it("is not in the fleet of an account it holds nothing for", () => {
    const other = snapshot({ server: { ...both.server, id: "s2" } });
    expect(visibleFleet({ role: "read", projects: ["blog"] }, [both, other]).map((s) => s.server.id)).toEqual([both.server.id]);
    expect(visibleFleet({ role: "read", projects: [] }, [both, other])).toEqual([]);
  });
});

describe("the agent client of an account held to some projects", () => {
  const sent = vi.fn(async (...args: unknown[]) => args);
  const agent = { get: async () => ({ project: "blog" }), send: sent } as unknown as AgentClient;
  const send = limitedAgent(agent, ["shop"]).send as unknown as (key: string, opts: { params?: Record<string, string> }) => Promise<unknown>;

  it("writes about its projects and nothing else", async () => {
    await send("POST /v2/services/{ref}/deployments", { params: { ref: "shop/web@production" } });
    await send("PUT /v2/projects/{project}/environments/{name}", { params: { project: "shop", name: "pr-1" } });
    expect(sent).toHaveBeenCalledTimes(2);
    for (const [key, params] of [
      ["POST /v2/services/{ref}/deployments", { ref: "blog/web@production" }],
      ["POST /v2/services/{ref}/deployments", { ref: "shop" }],
      ["POST /v2/deployments/{id}/cancel", { id: "d2" }],
      ["PUT /v2/config", {}],
      ["POST /v2/images/{id}/remove", { id: "shop" }],
    ] as const) {
      await expect(send(key, { params }), key).rejects.toMatchObject({ status: 403 });
    }
    expect(sent).toHaveBeenCalledTimes(2);
  });
});

describe("the links the navigation offers", () => {
  it("leave out what would answer that it is not available", () => {
    const viewer = { role: "read", limited: false } as const;
    const held = { role: "deploy", limited: true } as const;
    for (const href of ["/", "/projects", "/servers/s1", "/servers/s1/jobs", "/settings/security?x=1"]) expect(reachable(viewer, href), href).toBe(true);
    for (const href of ["/settings", "/settings/connections", "/servers/new", "/projects/new?server=s1", "/servers/s1/config", "/servers/s1/update"]) expect(reachable(viewer, href), href).toBe(false);
    for (const href of ["/projects/shop", "/monitoring", "/activity", "/servers/s1/jobs/clean?x"]) expect(reachable(held, href), href).toBe(true);
    for (const href of ["/", "/servers", "/servers/s1", "/servers/s1/jobs", "/delivery", "/settings"]) expect(reachable(held, href), href).toBe(false);
    expect(reachable({ role: "admin", limited: false }, "/settings/backup")).toBe(true);
  });
});
