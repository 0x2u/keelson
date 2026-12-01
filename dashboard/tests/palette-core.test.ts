import { describe, expect, it } from "vitest";
import { RECENT_MAX, addRecent, buildIndex, buildRegistry, contextActions, contextOf, emptyIndex, fuzzyScore, groupRanked, initialGroups, parseRecent, rank, scoreEntry, type PaletteEntry, type PaletteIndex } from "@/lib/palette-core";
import { PALETTE_FOOTER } from "@/lib/shortcuts-core";
import { deployment, environment, project, service, snapshot } from "./fixtures";

const prod = { id: "s1", name: "prod", canDeploy: true };
const readOnly = { id: "s2", name: "mirror", canDeploy: false };

function index(): PaletteIndex {
  const pending = deployment({ id: "d9", service: "web", env: "staging", status: "pending", waiting_for: "approval", version: "v3" });
  return buildIndex([
    snapshot({
      projects: [
        project({
          environments: [environment(), environment({ name: "staging" }), environment({ name: "pr-4", kind: "instance" }), environment({ name: "pr-tpl", kind: "template" })],
          services: [
            service({ service: "web", hosts: ["shop.example.com"], previous_version: "v1" }),
            service({ service: "web", env: "staging", version: "v3" }),
            service({ service: "db", kind: "database", version: "16" }),
          ],
        }),
      ],
      deployments: [pending, deployment({ id: "d2", status: "pending", waiting_for: "slot" })],
      connections: [{ name: "ops", type: "telegram", defined: true, fields: {}, secrets_set: [], missing: [], used_by: [] }],
    }),
    snapshot({
      server: { ...readOnly, url: "https://m", transport: "direct", serves: true },
      projects: [project({ name: "blog", environments: [environment({ services: ["site"] })], services: [service({ project: "blog", service: "site" })] })],
    }),
    snapshot({ server: { id: "laptop", name: "mac", url: "", transport: "relay", serves: false, canDeploy: false }, projects: [project({ name: "ghost" })] }),
  ]);
}
const registry = () => buildRegistry(index());
const find = (id: string) => registry().find((e) => e.id === id);

describe("the index", () => {
  it("lists every server, but what runs only on the servers that run services", () => {
    const i = index();
    expect(i.servers.map((s) => s.name)).toEqual(["vps-1", "mirror", "mac"]);
    expect(i.projects).toEqual([
      { name: "blog", services: 1, environments: 1, servers: 1 },
      { name: "shop", services: 3, environments: 4, servers: 1 },
    ]);
    expect(i.services.map((s) => `${s.project}/${s.service}@${s.env}`)).toEqual(["shop/web@production", "shop/web@staging", "shop/db@production", "blog/site@production"]);
  });

  it("carries what the actions need: the previous version, hosts, previews, connections, and what waits for approval", () => {
    const i = index();
    expect(i.services[0]).toMatchObject({ canRollback: true, hosts: ["shop.example.com"], version: "v2" });
    expect(i.services[1].canRollback).toBe(false);
    expect(i.environments.map((e) => [e.name, e.preview])).toEqual([["staging", false], ["pr-4", true]]);
    expect(i.connections).toEqual([{ server: expect.objectContaining({ id: "s1" }), type: "telegram", name: "ops" }]);
    expect(i.approvals).toEqual([expect.objectContaining({ id: "d9", project: "shop", service: "web", env: "staging", version: "v3" })]);
  });

  it("is bounded, and says so", () => {
    const many = snapshot({ projects: Array.from({ length: 250 }, (_, n) => project({ name: `p${n}` })) });
    const i = buildIndex([many]);
    expect(i.projects).toHaveLength(200);
    expect(i.truncated).toBe(true);
    expect(buildIndex([snapshot()]).truncated).toBe(false);
  });
});

describe("buildRegistry", () => {
  it("lists every page to go to, with the shortcuts that go there", () => {
    expect(find("go:environments")).toMatchObject({ group: "Go to", href: "/environments", shortcut: ["g", "e"] });
    expect(find("go:connections")).toMatchObject({ href: "/settings/connections", shortcut: ["g", "c"] });
    expect(find("go:home")?.shortcut).toEqual(["g", "h"]);
    expect(find("go:security")?.shortcut).toBeUndefined();
    for (const key of ["h", "p", "e", "s", "a", "c"]) expect(PALETTE_FOOTER).toContain(key);
  });

  it("lists a project's tabs, each linking to its tab, and no Pipelines", () => {
    const tabs = registry().filter((e) => e.id.startsWith("project-tab:shop:"));
    expect(tabs.map((e) => e.href)).toEqual(["/projects/shop/environments", "/projects/shop/routes", "/projects/shop/resources", "/projects/shop/connections", "/projects/shop/config", "/projects/shop/activity"]);
    expect(registry().some((e) => /pipeline/i.test(e.label))).toBe(false);
  });

  it("lists projects, servers, services, domains, environments and connections with the pages they open", () => {
    expect(find("project:shop")).toMatchObject({ group: "Projects", href: "/projects/shop", hint: "3 services on 1 server" });
    expect(find("server:s1")).toMatchObject({ group: "Servers", href: "/servers/s1" });
    expect(find("service:s1:shop/web@staging")).toMatchObject({ group: "Services", label: "web (staging)", href: "/projects/shop/services/web?env=staging", hint: "shop · vps-1 · v3" });
    expect(find("service:s1:shop/web@production")?.label).toBe("web");
    expect(find("domain:s1:shop.example.com")).toMatchObject({ group: "Domains", href: "/projects/shop/services/web?env=production" });
    expect(find("environment:s1:shop@pr-4")).toMatchObject({ group: "Environments", href: "/environments?project=shop", hint: "preview · vps-1" });
    expect(find("connection:s1:telegram/ops")).toMatchObject({ group: "Connections", href: "/settings/connections" });
    expect(registry().some((e) => e.label.includes("ghost"))).toBe(false);
  });

  it("offers the actions that navigate to the page whose dialog asks: deploy, roll back, promote, review", () => {
    expect(find("action:deploy:s1:shop/web@production")).toMatchObject({ group: "Actions", label: "Deploy shop/web…", href: "/projects/shop/services/web?env=production&deploy=1" });
    expect(find("action:rollback:s1:shop/web@production")).toMatchObject({ label: "Roll back shop/web…", href: expect.stringContaining("&rollback=1") });
    expect(find("action:promote:s1:shop/web@staging")).toMatchObject({ label: "Promote shop/web (staging)…", href: expect.stringContaining("&promote=1") });
    expect(find("action:approve:d9")).toMatchObject({ label: "Review shop/web (staging) v3…", href: "/deployments/d9" });
    expect(find("action:new-project")).toMatchObject({ href: "/projects/new" });
  });

  it("offers no action where it could not be done: a read-only server, a database, nothing to roll back, a gate that is not approval", () => {
    expect(find("action:deploy:s2:blog/site@production")).toBeUndefined();
    expect(find("action:deploy:s1:shop/db@production")).toBeUndefined();
    expect(find("action:rollback:s1:shop/web@staging")).toBeUndefined();
    expect(registry().some((e) => e.id === "action:approve:d2")).toBe(false);
  });

  it("never builds an action that changes anything: only page links", () => {
    for (const e of registry().filter((x) => x.group === "Actions")) expect(e.href, e.id).toMatch(/^\//);
  });

  it("has the preferences as commands that stay on the page, and keeps ids unique", () => {
    expect(find("pref:theme-dark")).toMatchObject({ group: "Preferences", command: "theme-dark" });
    const ids = registry().map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(buildRegistry(emptyIndex()).every((e) => e.group === "Go to" || e.group === "Preferences" || e.id === "action:new-project")).toBe(true);
  });
});

describe("fuzzyScore and scoreEntry", () => {
  it("ranks exact over prefix over word start over inside over letters in order, and 0 for no match", () => {
    const scores = [fuzzyScore("web", "web"), fuzzyScore("web", "web-blue"), fuzzyScore("web", "my-web"), fuzzyScore("web", "cobweb"), fuzzyScore("wbl", "web-blue"), fuzzyScore("xyz", "web-blue")];
    expect(scores[0]).toBeGreaterThan(scores[1]);
    expect(scores[1]).toBeGreaterThan(scores[2]);
    expect(scores[2]).toBeGreaterThan(scores[3]);
    expect(scores[3]).toBeGreaterThan(scores[4]);
    expect(scores[4]).toBeGreaterThan(0);
    expect(scores[5]).toBe(0);
  });
  it("does not let one or two letters match anywhere in a long text: letters in order need three", () => {
    expect(fuzzyScore("wb", "web-blue")).toBe(0);
    expect(fuzzyScore("zq", "a-long-zebra-quiet-name")).toBe(0);
    expect(fuzzyScore("e", "web-blue")).toBeGreaterThan(0);
  });
  it("needs every word of the query to match something of the entry", () => {
    const e = find("action:deploy:s1:shop/web@production") as PaletteEntry;
    expect(scoreEntry(e, "deploy web")).toBeGreaterThan(0);
    expect(scoreEntry(e, "deploy vps")).toBeGreaterThan(0); // the server is in its hint
    expect(scoreEntry(e, "deploy nightly")).toBe(0);
    expect(scoreEntry(e, "   ")).toBe(0);
  });
  it("finds by the extra words an entry carries", () => {
    expect(scoreEntry(find("go:api-tokens") as PaletteEntry, "github")).toBeGreaterThan(0);
    expect(scoreEntry(find("go:environments") as PaletteEntry, "drift")).toBeGreaterThan(0);
    expect(scoreEntry(find("domain:s1:shop.example.com") as PaletteEntry, "proxy")).toBeGreaterThan(0);
  });
});

describe("rank", () => {
  it("puts the exact name first and the action for it right behind", () => {
    const out = rank(registry(), "web").map((e) => e.id);
    expect(out[0]).toBe("service:s1:shop/web@production");
    expect(out).toContain("action:deploy:s1:shop/web@production");
  });
  it("puts the action first when the query asks for one", () => {
    expect(rank(registry(), "deploy web")[0].id).toBe("action:deploy:s1:shop/web@production");
    expect(rank(registry(), "roll back web")[0].id).toBe("action:rollback:s1:shop/web@production");
  });
  it("finds a domain by its hostname, and a project's tab by the project and the tab noun", () => {
    expect(rank(registry(), "shop.example")[0]).toMatchObject({ group: "Domains", href: "/projects/shop/services/web?env=production" });
    expect(rank(registry(), "shop routes")[0].href).toBe("/projects/shop/routes");
  });
  it("puts what concerns the page you are on above the rest, for the same words", () => {
    const context = contextOf("/projects/blog");
    const out = rank(registry(), "site", { context });
    expect(out[0].id).toBe("service:s2:blog/site@production");
  });
  it("puts what was used lately first, the latest first", () => {
    const twins: PaletteEntry[] = ["x", "y", "z"].map((id) => ({ id, group: "Services", label: `alpha ${id}` }));
    expect(rank(twins, "alpha").map((e) => e.id)).toEqual(["x", "y", "z"]);
    expect(rank(twins, "alpha", { recent: ["z"] }).map((e) => e.id)).toEqual(["z", "x", "y"]);
    expect(rank(twins, "alpha", { recent: ["y", "z"] }).map((e) => e.id)).toEqual(["y", "z", "x"]);
  });
  it("returns nothing for what matches nothing, and at most `limit`", () => {
    expect(rank(registry(), "zzzzqqq")).toEqual([]);
    expect(rank(registry(), "e", { limit: 3 })).toHaveLength(3);
  });
  it("groups the ranked list in the order the groups first appear", () => {
    const grouped = groupRanked(rank(registry(), "deploy web"));
    expect(grouped[0].group).toBe("Actions");
    expect(grouped.map((g) => g.group)).toEqual([...new Set(grouped.map((g) => g.group))]);
  });
  it("copes with a large fleet: ranks thousands of entries and stays bounded", () => {
    const big = emptyIndex();
    big.servers = [{ ...prod, url: "u" }];
    for (let i = 0; i < 2000; i++) big.services.push({ server: prod, project: "p", service: `svc-${i}`, env: "production", kind: "container", state: "live", version: "v1", canRollback: false, hosts: [] });
    const all = buildRegistry(big);
    expect(all.length).toBeGreaterThan(4000);
    expect(rank(all, "svc-19").length).toBeLessThanOrEqual(50);
    expect(rank(all, "svc-1999")[0].label).toBe("svc-1999");
  });
});

describe("contextOf and contextActions", () => {
  it("reads the subject of the page from its path and, for a service, its environment", () => {
    expect(contextOf("/projects/shop")).toEqual({ project: "shop" });
    expect(contextOf("/projects/shop/routes")).toEqual({ project: "shop" });
    expect(contextOf("/projects/shop/services/web", "env=staging")).toEqual({ project: "shop", service: "web", env: "staging" });
    expect(contextOf("/projects/shop/services/web")).toEqual({ project: "shop", service: "web", env: "production" });
    expect(contextOf("/projects/my%20shop")).toEqual({ project: "my shop" });
    expect(contextOf("/servers/s1/proxy")).toEqual({ server: "s1" });
    expect(contextOf("/servers/new")).toEqual({});
    expect(contextOf("/projects/new")).toEqual({});
    expect(contextOf("/environments")).toEqual({});
    expect(contextOf("/projects/%E0%A4")).toEqual({ project: "%E0%A4" });
  });

  it("offers on a service's page the actions for that service, on a project's page the project's, on a server's the server's", () => {
    const entries = registry();
    const onService = contextActions(entries, contextOf("/projects/shop/services/web", "env=staging")).map((e) => e.id);
    expect(onService.sort()).toEqual(["action:approve:d9", "action:deploy:s1:shop/web@staging", "action:promote:s1:shop/web@staging"]);
    // blog lives only on a server that cannot deploy: nothing to offer there
    expect(contextActions(entries, contextOf("/projects/blog"))).toEqual([]);
    expect(contextActions(entries, contextOf("/servers/s1"), 3)).toHaveLength(3);
    expect(contextActions(entries, {})).toEqual([]);
  });
});

describe("initialGroups", () => {
  it("shows recent uses first, then the page's actions, the pages, the projects (not their tabs), a few servers and the preferences", () => {
    const entries = registry();
    const groups = initialGroups(entries, contextOf("/projects/shop"), ["server:s1"]);
    expect(groups.map((g) => g.group)).toEqual(["Recent", "Actions", "Go to", "Projects", "Servers", "Preferences"]);
    expect(groups[0].entries[0]).toMatchObject({ id: "server:s1", group: "Recent", origin: "Servers" });
    expect(groups.find((g) => g.group === "Projects")?.entries.map((e) => e.id)).toEqual(["project:blog", "project:shop"]);
    expect(groups.find((g) => g.group === "Servers")?.entries.map((e) => e.id)).not.toContain("server:s1");
  });

  it("is just pages and preferences for an empty fleet", () => {
    expect(initialGroups(buildRegistry(emptyIndex()), {}, []).map((g) => g.group)).toEqual(["Go to", "Preferences"]);
  });
});

describe("recent", () => {
  it("moves a used entry to the front once, and keeps a few", () => {
    let ids: string[] = [];
    for (const id of ["a", "b", "c", "d", "e", "f", "g", "b"]) ids = addRecent(ids, { id, group: "Services" });
    expect(ids).toHaveLength(RECENT_MAX);
    expect(ids[0]).toBe("b");
    expect(ids.filter((i) => i === "b")).toHaveLength(1);
  });
  it("does not remember preferences", () => {
    expect(addRecent(["a"], { id: "pref:theme-dark", group: "Preferences" })).toEqual(["a"]);
  });
  it("reads what is stored defensively", () => {
    expect(parseRecent(null)).toEqual([]);
    expect(parseRecent("not json")).toEqual([]);
    expect(parseRecent('{"a":1}')).toEqual([]);
    expect(parseRecent('["a", 3, null, "b"]')).toEqual(["a", "b"]);
    expect(parseRecent(JSON.stringify(Array.from({ length: 20 }, (_, i) => `id${i}`)))).toHaveLength(RECENT_MAX);
  });
});
