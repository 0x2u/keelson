import { describe, expect, it } from "vitest";
import type { Build } from "@/contract/types";
import { buildView, platformFacts, secondsText, storageRows } from "@/lib/server-overview-core";
import { info, system } from "./fixtures";

const build = (over: Partial<Build> = {}): Build => ({
  parallel: 2,
  queue_capacity: 4,
  running: 0,
  queued: 0,
  limits: { memory_bytes: 0, cpus: 0, timeout_seconds: 1800, max_source_bytes: 0, source_hosts: [], host_network: false, keep_images: 3 },
  ...over,
});

describe("secondsText", () => {
  it("picks one unit", () => {
    expect(secondsText(30)).toBe("30 s");
    expect(secondsText(600)).toBe("10 min");
    expect(secondsText(7200)).toBe("2 h");
    expect(secondsText(14 * 86_400)).toBe("14 days");
  });
});

describe("buildView", () => {
  it("says Idle for an empty queue", () => {
    expect(buildView(build())).toMatchObject({ text: "Idle", tone: "success" });
  });

  it("counts running and waiting builds against the capacity", () => {
    expect(buildView(build({ running: 2, queued: 1 }))).toMatchObject({ text: "2 of 2 running, 1 waiting", tone: "warning" });
  });

  it("flags a full queue, which refuses new builds", () => {
    expect(buildView(build({ running: 2, queued: 4 }))).toMatchObject({ text: "Queue full: new builds are refused", tone: "danger" });
  });

  it("lists only the ceilings that exist", () => {
    const labels = buildView(build({ limits: { ...build().limits, memory_bytes: 2 ** 30, cpus: 2 } })).limits.map((l) => l.label);
    expect(labels).toEqual(["Memory per build", "CPUs per build", "Timeout", "Images kept per service"]);
  });
});

describe("storageRows", () => {
  it("says for how long each kind is kept, and the size of what is measured", () => {
    const rows = storageRows({ retention: { deployments: 20, logs_seconds: 14 * 86_400, artifacts_seconds: 30 * 86_400, stats_seconds: 86_400 }, database_bytes: 1000, artifacts_bytes: 500 });
    expect(rows.map((r) => r.label)).toEqual(["Deployments", "Logs", "Statistics", "Artifacts", "Agent database"]);
    expect(rows[0].retention).toBe("The latest 20 of each service and environment");
    expect(rows[1].retention).toBe("14 days");
    expect(rows.find((r) => r.label === "Artifacts")?.bytes).toBe(500);
    expect(rows.find((r) => r.label === "Logs")?.bytes).toBeUndefined();
  });
});

describe("platformFacts", () => {
  it("names the host, platform, engine and agent, and the labels in order", () => {
    const facts = platformFacts(system({ hostname: "box" }, { os: "linux", arch: "arm64" }), info({ labels: { zone: "eu", arch: "arm64" } }));
    expect(facts.map((f) => f.label)).toEqual(["Host", "Platform", "Engine", "Agent", "Label arch", "Label zone"]);
    expect(facts[1].value).toBe("linux/arm64");
  });

  it("says why the engine is missing", () => {
    const facts = platformFacts(system({}, { engine: undefined, engine_error: "docker.sock: permission denied" }), info());
    expect(facts.find((f) => f.label === "Engine")?.value).toBe("docker.sock: permission denied");
  });
});
