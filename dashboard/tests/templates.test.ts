import { parse } from "yaml";
import { describe, expect, it } from "vitest";
import { renderTemplate, templateBlockers, templateHref, templateNeeds, templateOf, templateWarnings, viewOf } from "@/lib/templates-core";
import { TEMPLATES } from "@/lib/templates-data";

/** The parts of a parsed project file the tests read. */
type Parsed = { schema: number; project: string; services: Record<string, { kind: string; image: string; env?: Record<string, string>; run: { port: number; health: { path: string }; order?: string; volumes?: string[] } }>; routes?: unknown; resources?: { volumes: Record<string, unknown> } };

const FLOATING = /:(latest|stable|main|master|edge|nightly)$|^[^:]+$/;

describe("the templates", () => {
  it("are pinned to an exact version, never a moving tag, and have unique ids", () => {
    expect(TEMPLATES.length).toBeGreaterThanOrEqual(6);
    for (const t of TEMPLATES) expect(t.image, t.id).not.toMatch(FLOATING);
    expect(new Set(TEMPLATES.map((t) => t.id)).size).toBe(TEMPLATES.length);
  });

  it("write a file the agent's model reads: one container service named as the template, its health path and port", () => {
    for (const t of TEMPLATES) {
      for (const host of ["", "app.shop.example"]) {
        const file = parse(renderTemplate(t, { name: "demo", host })) as Parsed;
        expect(file.schema, t.id).toBe(2);
        expect(file.project).toBe("demo");
        const s = file.services[t.id];
        expect(s.kind).toBe("container");
        expect(s.image).toBe(t.image);
        expect(s.run.port).toBe(t.port);
        expect(s.run.health.path).toBe(t.health);
        expect(t.health.startsWith("/")).toBe(true);
        expect(file.routes).toEqual(host === "" ? undefined : [{ host, to: t.id }]);
      }
    }
  });

  it("keep the data in one named volume, and run one instance at a time (a SQLite file must never be open twice)", () => {
    for (const t of TEMPLATES.filter((t) => t.data !== undefined)) {
      const file = parse(renderTemplate(t, { name: "demo", host: "" })) as Parsed;
      expect(file.services[t.id].run.volumes).toEqual([`data:${t.data}`]);
      expect(file.services[t.id].run.order).toBe("stop_first");
      expect(file.resources?.volumes).toHaveProperty("data");
    }
    for (const t of TEMPLATES.filter((t) => t.data === undefined)) {
      const file = parse(renderTemplate(t, { name: "demo", host: "" })) as Parsed;
      expect(file.resources).toBeUndefined();
    }
  });

  it("give the project its own network, on an agent that knows the key", () => {
    for (const t of TEMPLATES) {
      expect(parse(renderTemplate(t, { name: "demo", host: "", privateNetwork: true })).network, t.id).toBe("private");
      expect(parse(renderTemplate(t, { name: "demo", host: "" })), t.id).not.toHaveProperty("network");
    }
  });

  it("write the domain into the variables that carry it only when there is one, and never a secret", () => {
    const vw = templateOf("vaultwarden")!;
    expect(parse(renderTemplate(vw, { name: "v", host: "" })).services.vaultwarden.env).toBeUndefined();
    expect(parse(renderTemplate(vw, { name: "v", host: "Vault.Shop.Example " })).services.vaultwarden.env).toEqual({ DOMAIN: "https://vault.shop.example" });
    for (const t of TEMPLATES) for (const k of Object.keys({ ...t.env, ...t.hostEnv })) expect(k, t.id).not.toMatch(/SECRET|PASSWORD|TOKEN|KEY/i);
    // The agent refuses a variable that is not upper case (a lower-case one, as some apps read, is not a name it accepts).
    for (const t of TEMPLATES) for (const k of Object.keys({ ...t.env, ...t.hostEnv })) expect(k, t.id).toMatch(/^[A-Z][A-Z0-9_]*$/);
  });

  it("save the volume every night with the key and destinations given, and declare no database without them", () => {
    const memos = templateOf("memos")!;
    const recipient = `age1${"q".repeat(58)}`;
    const file = parse(renderTemplate(memos, { name: "demo", host: "", backup: { recipients: [recipient], destinations: [{ connection: "s3/offsite" }] } })) as { services: Record<string, unknown> };
    expect(file.services["data-files"]).toEqual({ kind: "database", engine: "volume", volume: "data", backups: { schedule: "0 3 * * *", recipients: [recipient], destinations: [{ connection: "s3/offsite" }] } });
    const bare = parse(renderTemplate(memos, { name: "demo", host: "" })) as Parsed;
    expect(Object.keys(bare.services)).toEqual(["memos"]);
  });

  it("name the project after the template when no name is given", () => {
    expect(parse(renderTemplate(TEMPLATES[0]!, { name: "", host: "" })).project).toBe(TEMPLATES[0]!.id);
  });
});

describe("what a template needs and what stops it", () => {
  it("says its port, its volume and whether a domain is needed", () => {
    expect(templateNeeds(templateOf("memos")!)).toEqual(["Port 5230", "A volume for its data", "A domain, optional"]);
    expect(templateNeeds(templateOf("whoami")!)).toEqual(["Port 80", "No data to keep", "A domain, optional"]);
    expect(templateNeeds(templateOf("vaultwarden")!)).toContain("A domain");
  });
  it("blocks an app that is unusable without a domain until it has one, and warns about one that is only unreachable", () => {
    const v = templateOf("vaultwarden")!;
    const server = { id: "s1", name: "server-a" } as never;
    const none = templateBlockers({ template: v, name: "vault", server, host: "", content: renderTemplate(v, { name: "vault", host: "" }) });
    expect(none.map((b) => b.field)).toContain("host");
    const withHost = templateBlockers({ template: v, name: "vault", server, host: "vault.shop.example", content: renderTemplate(v, { name: "vault", host: "vault.shop.example" }) });
    expect(withHost.map((b) => b.field)).not.toContain("host");
    expect(templateWarnings(v, "")).toEqual([]);
    expect(templateWarnings(templateOf("memos")!, "")).toEqual(["memos"]);
    expect(templateWarnings(templateOf("memos")!, "notes.shop.example")).toEqual([]);
  });
});

describe("the address of the template door", () => {
  it("shows the grid, one template's review step, or the plain doors, and keeps the server asked for", () => {
    expect(viewOf({ door: "template" })).toEqual({ kind: "templates" });
    expect(viewOf({ door: "template", template: "nope" })).toEqual({ kind: "templates" });
    expect(viewOf({ door: "template", template: "memos" })).toMatchObject({ kind: "template", template: { id: "memos" } });
    expect(viewOf({})).toEqual({ kind: "doors" });
    expect(viewOf({ door: "image" })).toEqual({ kind: "door", door: "image" });
    expect(templateHref({ template: "memos", server: "s1" })).toBe("/projects/new?door=template&template=memos&server=s1");
  });
});
