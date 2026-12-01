import { describe, expect, it } from "vitest";
import { projectDots } from "@/lib/project-dot-core";
import { serverDot } from "@/lib/server-dot-core";
import { HOUR, NOW, ago, deployment, environment, project, service, snapshot } from "./fixtures";

const other = { id: "s2", name: "vps-2", url: "https://vps-2", transport: "direct" as const, serves: true, canDeploy: true };

describe("a project's dot", () => {
  it("is the state of its worst enabled environment, in the one vocabulary", () => {
    const snap = snapshot({
      projects: [project({ environments: [environment(), environment({ name: "staging" })], services: [service(), service({ env: "staging", state: "degraded" })] })],
    });
    expect(projectDots([snap], NOW)).toEqual([{ name: "shop", tone: "warning", label: "Degraded" }]);
  });

  it("ignores a disabled environment, and a failed deployment that is old", () => {
    const old = deployment({ status: "failed", finished_at: ago(14 * 24 * HOUR) });
    const snap = snapshot({
      projects: [project({ environments: [environment(), environment({ name: "staging", enabled: false, state: "down" })], services: [service({ last_deployment: old }), service({ env: "staging", state: "down" })] })],
    });
    expect(projectDots([snap], NOW)).toEqual([{ name: "shop", tone: "success", label: "Live" }]);
  });

  it("keeps Live but warns for a recent failed deployment", () => {
    const failed = deployment({ status: "failed", finished_at: ago(HOUR) });
    expect(projectDots([snapshot({ projects: [project({ services: [service({ last_deployment: failed })] })] })], NOW)[0]).toEqual({ name: "shop", tone: "warning", label: "Live" });
  });

  it("is grey for a project that lives only on a server that does not answer: never a stale Live", () => {
    const down = snapshot({ reach: "down" });
    expect(projectDots([down], NOW)).toEqual([{ name: "shop", tone: "muted", label: "Status unknown" }]);
    const both = projectDots([down, snapshot({ server: other, projects: [project({ services: [service({ state: "down" })] })] })], NOW);
    expect(both).toEqual([{ name: "shop", tone: "danger", label: "Down" }]);
  });
});

describe("a server's dot", () => {
  it("is grey and says so until the first answer, then the status every place shows", () => {
    expect(serverDot(undefined)).toEqual({ tone: "muted", label: "Status unknown" });
    expect(serverDot({ id: "s1", reach: "up", machine: false, tone: "success", label: "Everything is fine", count: 0 })).toEqual({ tone: "success", label: "Online" });
    expect(serverDot({ id: "s1", reach: "up", machine: false, tone: "warning", label: "2 things need attention", count: 2 })).toEqual({ tone: "warning", label: "2 things need attention" });
    expect(serverDot({ id: "s1", reach: "down", machine: false, tone: "warning", label: "x", count: 1 })).toEqual({ tone: "danger", label: "Unreachable" });
    expect(serverDot({ id: "m", reach: "down", machine: true, tone: "muted", label: "x", count: 0 })).toEqual({ tone: "muted", label: "Offline" });
    expect(serverDot({ id: "s1", reach: "loading", machine: false, tone: "muted", label: "x", count: 0 })).toEqual({ tone: "muted", label: "Connecting" });
  });
});
