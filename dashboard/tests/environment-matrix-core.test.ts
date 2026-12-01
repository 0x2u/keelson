import { describe, expect, it } from "vitest";
import { environmentMatrix, expiryOf, narrowTo, previewRows } from "@/lib/environment-matrix-core";
import { groupProjects } from "@/lib/projects-core";
import { HOUR, NOW, iso, environment, project, service, snapshot } from "./fixtures";

const fleet = (stagingVersion: string, extra: Parameters<typeof environment>[0][] = []) =>
  groupProjects([
    snapshot({
      projects: [
        project({
          environments: [environment(), environment({ name: "staging" }), ...extra.map((e) => environment(e))],
          services: [service({ version: "v2" }), service({ env: "staging", version: stagingVersion })],
        }),
      ],
    }),
  ]);

describe("the matrix", () => {
  it("marks production as the reference and an environment on another version as differing", () => {
    const m = environmentMatrix(fleet("v3"));
    expect(m.envs).toEqual(["production", "staging"]);
    expect(m.rows[0].cells.map((c) => c.drift)).toEqual(["reference", "differs"]);
    expect(m.drifted).toBe(1);
    expect(m.rows[0].href).toBe("/projects/shop/services/web?env=production");
  });
  it("sees no drift when the versions are the same", () => {
    const m = environmentMatrix(fleet("v2"));
    expect(m.rows[0].cells.map((c) => c.drift)).toEqual(["reference", "same"]);
    expect(m.drifted).toBe(0);
    expect(m.rows[0].promotions).toEqual([]);
  });
  it("marks an environment where the service does not exist as missing", () => {
    const p = groupProjects([snapshot({ projects: [project({ environments: [environment(), environment({ name: "staging", services: ["worker"] })], services: [service(), service({ service: "worker", env: "staging" })] })] })]);
    const web = environmentMatrix(p).rows.find((r) => r.service === "web");
    expect(web?.cells.map((c) => c.drift)).toEqual(["reference", "missing"]);
  });
  it("offers promotions between environments of one server, staging into production first", () => {
    const [row] = environmentMatrix(fleet("v3")).rows;
    expect(row.promotions.map((p) => [p.from, p.to, p.fromVersion])).toEqual([["staging", "production", "v3"], ["production", "staging", "v2"]]);
  });
});

describe("previews", () => {
  const expiring = (name: string, at?: string) => ({ name, kind: "instance" as const, template: "previews", key: name, ...(at ? { expires_at: at } : {}) });
  it("says expired, soon, ok or none from the expiry", () => {
    expect(expiryOf(undefined, NOW)).toEqual({ tone: "none" });
    expect(expiryOf(iso(NOW - 1), NOW).tone).toBe("expired");
    expect(expiryOf(iso(NOW + HOUR), NOW).tone).toBe("soon");
    expect(expiryOf(iso(NOW + 24 * HOUR), NOW).tone).toBe("ok");
  });
  it("lists previews, the soonest to expire first", () => {
    const rows = previewRows(fleet("v2", [expiring("pr-2", iso(NOW + 24 * HOUR)), expiring("pr-1", iso(NOW + HOUR))]), NOW);
    expect(rows.map((r) => [r.env.env.name, r.expiry.tone])).toEqual([["pr-1", "soon"], ["pr-2", "ok"]]);
  });
});

describe("narrowing", () => {
  it("keeps the project asked for, or all", () => {
    const all = fleet("v2");
    expect(narrowTo(all, "shop")).toHaveLength(1);
    expect(narrowTo(all, "other")).toEqual([]);
    expect(narrowTo(all, undefined)).toHaveLength(1);
  });
});
