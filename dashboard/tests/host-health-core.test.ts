import { describe, expect, it } from "vitest";
import type { HostCheck, HostHealth } from "@/contract/types";
import { checkView, groupedChecks, healthSummary, securityLines, sortedChecks } from "@/lib/host-health-core";

const check = (id: string, status: HostCheck["status"], category: HostCheck["category"] = "system"): HostCheck => ({ id, category, title: `Title ${id}`, status, detail: "" });
const health = (...checks: HostCheck[]): HostHealth => ({ checked_at: "2026-01-01T00:00:00Z", checks });

describe("host health", () => {
  it("shows a check that cannot be made as such, never as fine, and a note as a note", () => {
    expect(checkView("unknown")).toEqual({ tone: "muted", label: "Cannot tell" });
    expect(checkView("info")).toEqual({ tone: "info", label: "Note" });
    expect(checkView("critical").tone).toBe("danger");
  });

  it("puts the worst first, notes after what cannot be told, and keeps the agent's order inside a level", () => {
    const got = sortedChecks([check("a", "ok"), check("b", "warn"), check("c", "info"), check("d", "critical"), check("e", "unknown"), check("f", "warn")]);
    expect(got.map((c) => c.id)).toEqual(["d", "b", "f", "e", "c", "a"]);
  });

  it("groups by what the checks protect, exposure first, and leaves out an empty group", () => {
    const got = groupedChecks(health(check("disk", "ok", "resources"), check("docker-ports", "critical", "exposure"), check("ssh", "info")));
    expect(got.map((g) => [g.id, g.checks.map((c) => c.id)])).toEqual([["exposure", ["docker-ports"]], ["system", ["ssh"]], ["resources", ["disk"]]]);
  });

  it("counts what is not fine in one line, notes not included", () => {
    expect(healthSummary(health(check("a", "ok"), check("b", "info")))).toBe("Everything the agent can see is fine.");
    expect(healthSummary(health(check("a", "critical"), check("b", "warn"), check("c", "warn"), check("d", "unknown")))).toBe("1 to do now, 2 to do soon, 1 the agent cannot check.");
  });

  it("says the machine's security in two lines: the worst exposure, the worst of the system", () => {
    const lines = securityLines(
      health(check("open-services", "warn", "exposure"), check("container-escape", "critical", "containers"), check("amplification", "info", "exposure"), check("ssh", "info"), check("firewall", "ok")),
    );
    expect(lines).toEqual([
      { key: "exposure", label: "Exposure", tone: "danger", text: "Title container-escape", count: 2 },
      { key: "system", label: "System", tone: "success", text: "Up to date", count: 0 },
    ]);
    expect(securityLines(health(check("docker-ports", "unknown", "exposure")))[0]).toMatchObject({ tone: "muted", text: "Cannot tell" });
  });

  it("says up to date only when the packages were looked at and nothing waits", () => {
    const system = (status: HostCheck["status"]) => securityLines(health(check("updates", status), check("firewall", "ok")))[1];
    expect(system("ok")).toMatchObject({ tone: "success", text: "Up to date" });
    expect(system("info")).toMatchObject({ tone: "info", text: "Updates waiting" });
    expect(system("unknown")).toMatchObject({ tone: "muted", text: "Updates unknown" });
    expect(system("warn")).toMatchObject({ tone: "warning", text: "Title updates", count: 1 });
  });
});
