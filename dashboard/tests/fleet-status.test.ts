import { describe, expect, it, vi } from "vitest";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { NOW, project, service, snapshot } from "./fixtures";

let snapshots: ServerSnapshot[] = [];
vi.mock("@/lib/fleet-cache", () => ({ fleetSnapshots: async () => snapshots }));

const { fleetStatus } = await import("@/lib/fleet");

const laptop = { id: "m1", name: "mac", url: "", transport: "relay" as const, serves: false, canDeploy: false };

describe("what the sidebar's dots show", () => {
  it("gives each server the attention model's verdict and each project its worst environment", async () => {
    snapshots = [
      snapshot(),
      snapshot({ server: { id: "s2", name: "vps-2", url: "https://vps-2", transport: "direct", serves: true, canDeploy: true }, projects: [project({ name: "blog", services: [service({ project: "blog", state: "down" })] })] }),
    ];
    expect(await fleetStatus(NOW)).toEqual({
      servers: [
        { id: "s1", reach: "up", machine: false, tone: "success", label: "Online", count: 0 },
        { id: "s2", reach: "up", machine: false, tone: "danger", label: "1 thing needs attention", count: 1 },
      ],
      projects: [
        { name: "blog", tone: "danger", label: "Down" },
        { name: "shop", tone: "success", label: "Live" },
      ],
    });
  });

  it("says a server that does not answer is unreachable, and a build machine that is away is only offline, out of the projects", async () => {
    snapshots = [snapshot({ reach: "down", error: "timed out", lastSeen: null }), snapshot({ server: laptop, reach: "down", projects: [project({ name: "ghost" })] })];
    const status = await fleetStatus(NOW);
    expect(status.servers.map((s) => [s.id, s.tone, s.label])).toEqual([
      ["s1", "danger", "Unreachable"],
      ["m1", "muted", "Offline"],
    ]);
    expect(status.projects.map((p) => p.name)).toEqual(["shop"]);
    expect(status.projects[0]).toEqual({ name: "shop", tone: "muted", label: "Status unknown" });
  });

  it("is empty for a fleet without servers", async () => {
    snapshots = [];
    expect(await fleetStatus(NOW)).toEqual({ servers: [], projects: [] });
  });
});
