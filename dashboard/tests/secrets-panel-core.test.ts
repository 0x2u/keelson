import { describe, expect, it } from "vitest";
import { buildScope, checkSecretWrite, declaredStatus, envScope, previewScope, projectScope, scopeChoices, scopeProject, secretsPanel, serviceScope, visibleScopes } from "@/lib/secrets-panel-core";
import { HOUR, ago, ref } from "./fixtures";

const r = ref("shop", "web", "staging");
const info = (name: string, scope: string, at = ago(HOUR)) => ({ name, scope, updated_at: at });

describe("scopes", () => {
  it("names scopes the way the agent does, and reads the project back", () => {
    expect(serviceScope(r)).toBe("service:shop/web@staging");
    expect(envScope("shop", "staging")).toBe("env:shop/@staging");
    expect(scopeProject(serviceScope(r))).toBe("shop");
    expect(scopeProject(envScope("shop", "staging"))).toBe("shop");
    expect(scopeProject(projectScope("shop"))).toBe("shop");
    expect(scopeProject("server")).toBeNull();
  });
  it("offers the most precise scope first and adds the preview scope for an instance", () => {
    expect(scopeChoices(r, { kind: "declared" }).map((c) => c.kind)).toEqual(["service", "env", "project", "server"]);
    expect(scopeChoices(r, { kind: "instance", template: "previews" })[0].scope).toBe(previewScope("shop", "previews"));
  });
  it("orders what a service sees from the weakest to the strongest", () => {
    expect(visibleScopes(r, undefined)).toEqual(["server", "project:shop", "env:shop/@staging", "service:shop/web@staging"]);
  });
});

describe("the panel", () => {
  const input = { ref: r, env: { kind: "declared" as const }, declared: ["TOKEN", "DB"], stale: [] };
  it("lists declared names, where each has a value and which one wins", () => {
    const panel = secretsPanel({ ...input, infos: [info("DB", "project:shop"), info("DB", serviceScope(r)), info("DB", envScope("shop", "production"))] });
    const db = panel.rows.find((x) => x.name === "DB");
    expect(db?.holders.map((h) => h.scope)).toEqual(["project:shop", serviceScope(r)]);
    expect(db?.effective?.scope).toBe(serviceScope(r));
    expect(panel.rows.find((x) => x.name === "TOKEN")?.effective).toBeUndefined();
  });
  it("flags a secret changed after the last deployment", () => {
    const panel = secretsPanel({ ...input, infos: [info("DB", "project:shop")], stale: [{ kind: "secret", name: "DB", changed_at: ago(HOUR) }] });
    expect(panel.redeploy).toBe(1);
    expect(panel.rows.find((x) => x.name === "DB")?.redeploy).toBeDefined();
  });
  it("separates build variables and orphans", () => {
    const panel = secretsPanel({ ...input, infos: [info("ARG", buildScope(r)), info("OLD", "project:shop")] });
    expect(panel.build.map((b) => b.name)).toEqual(["ARG"]);
    expect(panel.orphans.map((o) => o.name)).toEqual(["OLD"]);
  });
  it("lists where declared secrets have a value over the whole project, builds apart", () => {
    const rows = declaredStatus(["A"], [info("A", "project:shop"), info("A", "env:shop/@staging"), info("A", "project:other"), info("A", "build:shop/web@staging")], "shop");
    expect(rows).toEqual([{ name: "A", scopes: ["env:shop/@staging", "project:shop"] }]);
  });
});

describe("checking a write", () => {
  const allowed = scopeChoices(r, undefined).map((c) => c.scope);
  const ok = { scope: serviceScope(r), name: "TOKEN", value: "x" };
  it("accepts a declared name in a scope of the service", () => {
    expect(checkSecretWrite(ok, ["TOKEN"], allowed)).toBeUndefined();
  });
  it("names the field of the first problem", () => {
    expect(checkSecretWrite({ ...ok, scope: "project:other" }, ["TOKEN"], allowed)?.field).toBe("scope");
    expect(checkSecretWrite({ ...ok, name: "1X" }, ["1X"], allowed)?.field).toBe("name");
    expect(checkSecretWrite(ok, [], allowed)).toMatchObject({ field: "name", message: expect.stringContaining("not declared") });
    expect(checkSecretWrite({ ...ok, value: "" }, ["TOKEN"], allowed)?.field).toBe("value");
    expect(checkSecretWrite({ ...ok, value: "x".repeat(64 * 1024 + 1) }, ["TOKEN"], allowed)?.field).toBe("value");
  });
  it("takes any well-formed name in a build scope", () => {
    expect(checkSecretWrite({ scope: buildScope(r), name: "ARG", value: "1" }, [], [buildScope(r)])).toBeUndefined();
  });
});
