import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { databaseHref } from "@/lib/database-view-core";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { jobHref } from "@/lib/job-view-core";
import { thingOf } from "@/lib/menu-core";
import { menuData } from "@/lib/menu-data-core";
import { deployment, meta, project, service, snapshot } from "./fixtures";

let signedIn = true;
let seen: ServerSnapshot[] = [];
vi.mock("@/lib/session", () => ({ signedIn: async () => signedIn }));
vi.mock("@/lib/visible", () => ({ visibleSnapshots: async () => seen }));
vi.mock("@/lib/attention", () => ({ attention: () => ({ items: [] }) }));
vi.mock("@/lib/integrations", () => ({ githubAppSummary: () => null, githubConnection: () => null }));
vi.mock("@/lib/agent-binaries", () => ({ bundledAgentVersion: () => null }));

const { GET } = await import("@/app/api/fleet/menu/route");

describe("what an address is about", () => {
  it("is the service of a service page, whichever its tab, in the environment and on the server it names", () => {
    expect(thingOf("/projects/shop/services/web/logs?env=staging&server=s1#top")).toEqual({ kind: "service", ref: { project: "shop", service: "web", env: "staging" }, server: "s1" });
    expect(thingOf("/projects/shop/services/web")).toEqual({ kind: "service", ref: { project: "shop", service: "web" } });
  });

  it("is the job or the database of its page on a server", () => {
    const ref = { project: "shop", service: "nightly", env: "production" };
    expect(thingOf(jobHref("s1", ref, "r1"))).toEqual({ kind: "service", ref, server: "s1" });
    expect(thingOf(databaseHref("s1", ref))).toEqual({ kind: "service", ref, server: "s1" });
  });

  it("is the project, the server or the deployment of any other page of theirs", () => {
    expect(thingOf("/projects/shop/routes?server=s1")).toEqual({ kind: "project", project: "shop" });
    expect(thingOf("/servers/s1/containers/redis")).toEqual({ kind: "server", server: "s1" });
    expect(thingOf("/servers/s1/jobs/not-a-ref")).toEqual({ kind: "server", server: "s1" });
    expect(thingOf("/deployments/d%2D1?server=s1")).toEqual({ kind: "deployment", id: "d-1" });
  });

  it("is nothing for a list, a form, the settings, and an address that cannot be read", () => {
    for (const href of ["/", "/projects", "/projects/new?server=s1", "/servers", "/servers/new", "/deployments", "/settings/users", "/activity?project=shop", "/deployments/%E0%A4%A", ""]) expect(thingOf(href), href).toBeNull();
    expect(thingOf("/servers/s1/jobs/%E0%A4%A")).toEqual({ kind: "server", server: "s1" });
  });
});

const alpha = snapshot({
  server: meta({ id: "s1", name: "alpha" }),
  projects: [project({ services: [service({ env: "staging" }), service({ env: "production" })] })],
  deployments: [deployment({ id: "d1", project: "shop", service: "web", env: "staging" }), deployment({ id: "d2", project: "shop", service: "removed", env: "production" })],
});
const beta = snapshot({ server: meta({ id: "s2", name: "beta" }), projects: [project({ services: [service({ env: "production" })] })], deployments: [] });
const about = (href: string) => {
  const data = menuData(thingOf(href)!, [alpha, beta], [], true, null);
  return data?.kind === "unit" ? `${data.unit.serverId} ${data.unit.ref.service}@${data.unit.ref.env}` : data?.kind === "server" ? data.row.name : data && data.project;
};

describe("what the menu knows of a thing", () => {
  it("is the service in the environment and on the server of the address, production first when it names none", () => {
    expect(about("/projects/shop/services/web?env=staging")).toBe("s1 web@staging");
    expect(about("/projects/shop/services/web?server=s2")).toBe("s2 web@production");
    expect(about("/projects/shop/services/web")).toBe("s1 web@production");
  });

  it("is the service a deployment is of, and its project when the service is gone", () => {
    expect(about("/deployments/d1")).toBe("s1 web@staging");
    expect(about("/deployments/d2")).toBe("shop");
    expect(about("/deployments/unknown")).toBeNull();
  });

  it("is nothing of what the account does not see", () => {
    expect(about("/servers/s1")).toBe("alpha");
    expect(about("/servers/s9")).toBeNull();
    expect(about("/projects/other/services/web")).toBeNull();
  });
});

describe("the route of the menu", () => {
  const ask = (on: string) => GET(new NextRequest(`http://dashboard/api/fleet/menu?on=${encodeURIComponent(on)}`));
  beforeEach(() => {
    signedIn = true;
    seen = [alpha];
  });

  it("answers a signed-in browser only", async () => {
    signedIn = false;
    expect((await ask("/servers/s1")).status).toBe(401);
  });

  it("answers with the thing among what the account sees, else with null", async () => {
    expect(await (await ask("/projects/shop/services/web?env=staging&server=s1")).json()).toMatchObject({ kind: "unit", unit: { ref: { service: "web", env: "staging" } } });
    seen = [];
    const res = await ask("/projects/shop/services/web?env=staging&server=s1");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toBeNull();
    expect(await (await ask("/settings")).json()).toBeNull();
  });
});
