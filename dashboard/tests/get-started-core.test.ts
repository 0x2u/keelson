import { describe, expect, it } from "vitest";
import { getStarted, isTold, nextSteps, type StartedInput } from "@/lib/get-started-core";

const fresh: StartedInput = { servers: 0, projects: 0, told: false, secured: false, github: false, backedUp: false };

describe("the get-started list", () => {
  it("starts with the server, and holds the project back until there is one", () => {
    const steps = getStarted(fresh)!;
    expect(steps.map((s) => s.id)).toEqual(["server", "project", "alerts", "github", "secure", "backup"]);
    expect(steps.find((s) => s.current)?.id).toBe("server");
    expect(steps.find((s) => s.id === "project")?.waiting).toBe("Add a server first");
  });

  it("says to use this machine, in one click, only when the host can do it", () => {
    const detail = (input: StartedInput) => getStarted(input)!.find((s) => s.id === "server")!.detail;
    expect(detail({ ...fresh, thisMachine: true })).toContain("Use this machine (one click) or connect another one");
    expect(detail(fresh)).not.toContain("Use this machine");
    expect(detail({ ...fresh, thisMachine: false })).not.toContain("Use this machine");
  });

  it("moves to the project once a server exists, and marks the optional steps by what is set up", () => {
    const steps = getStarted({ ...fresh, servers: 1, secured: true })!;
    expect(steps.find((s) => s.id === "server")?.done).toBe(true);
    const project = steps.find((s) => s.id === "project")!;
    expect(project.current).toBe(true);
    expect(project.waiting).toBeUndefined();
    expect(steps.filter((s) => s.optional).map((s) => [s.id, s.done])).toEqual([
      ["alerts", false],
      ["github", false],
      ["secure", true],
      ["backup", false],
    ]);
    expect(steps.filter((s) => s.optional).some((s) => s.current)).toBe(false);
  });

  it("goes away once a project exists, whatever else is missing", () => {
    expect(getStarted({ ...fresh, servers: 1, projects: 1 })).toBeNull();
  });

  it("leaves over the console what is not set up yet, and nothing before there is a project", () => {
    expect(nextSteps({ ...fresh, servers: 1 })).toEqual([]);
    expect(nextSteps({ ...fresh, servers: 1, projects: 1, github: true }).map((s) => s.id)).toEqual(["alerts", "secure", "backup"]);
    expect(nextSteps({ servers: 1, projects: 1, told: true, secured: true, github: true, backedUp: true })).toEqual([]);
  });

  it("counts as told a server or a project whose channel reaches somebody, not a bot a service uses nor a registry", () => {
    const connection = (type: string, project: string, service: string) => [{ connections: [{ type, used_by: [{ project, service, env: "" }] }] }];
    expect(isTold(connection("telegram", "", ""))).toBe(true);
    expect(isTold(connection("slack", "shop", ""))).toBe(true);
    expect(isTold(connection("telegram", "shop", "bot"))).toBe(false);
    expect(isTold(connection("registry", "", ""))).toBe(false);
    expect(isTold([{ connections: [{ type: "telegram", used_by: [] }] }])).toBe(false);
  });
});
