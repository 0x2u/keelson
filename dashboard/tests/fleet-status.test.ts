import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { deployment, NOW, project, service, snapshot } from "./fixtures";

const dir = mkdtempSync(path.join(tmpdir(), "keelson-fleet-status-"));
process.env.KEELSON_DASHBOARD_DATA_DIR = dir;
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let snapshots: ServerSnapshot[] = [];
vi.mock("@/lib/fleet-cache", () => ({ fleetSnapshots: async () => snapshots, fleetSnapshot: async () => undefined, announceChange: () => {} }));
vi.mock("@/lib/session", () => ({ currentAccount: async () => (await import("./fake-account")).account() }));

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
      alarms: { critical: 1, warning: 0 },
      operations: [],
    });
  });

  it("does not count what was put aside", async () => {
    const { putAside } = await import("@/lib/attention");
    snapshots = [snapshot({ projects: [project({ services: [service({ state: "degraded" })] })] })];
    expect((await fleetStatus(NOW)).servers[0].count).toBe(1);
    putAside("s1:service:shop/web", "change", snapshots, NOW);
    expect((await fleetStatus(NOW)).servers[0]).toMatchObject({ tone: "success", label: "Online", count: 0 });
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

  it("says what is under way, in a line that opens it", async () => {
    snapshots = [snapshot({ deployments: [deployment({ id: "d7", status: "running", finished_at: undefined }), deployment({ id: "d6" })] })];
    expect((await fleetStatus(NOW)).operations).toMatchObject([{ text: "Deploying shop/web", server: "vps-1", href: expect.stringContaining("/deployments/d7") }]);
  });

  it("is empty for a fleet without servers", async () => {
    snapshots = [];
    expect(await fleetStatus(NOW)).toEqual({ servers: [], projects: [], alarms: { critical: 0, warning: 0 }, operations: [] });
  });
});
