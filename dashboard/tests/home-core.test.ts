import { describe, expect, it } from "vitest";
import { recentEvents } from "@/lib/home-core";
import { HOUR, NOW, ago, deployment, project, service, snapshot } from "./fixtures";

describe("recent events", () => {
  it("lists the last day's deployments and failed job runs, newest first, bounded", () => {
    const run = { project: "shop", service: "nightly", env: "production", id: "r1", trigger: "schedule" as const, status: "failed" as const, detail: "exit 2", started_at: ago(2 * HOUR) };
    const snap = snapshot({
      projects: [project({ services: [service({ service: "nightly", kind: "job", job: { action: "run", paused: false, last_run: run } })] })],
      deployments: [deployment({ id: "new", created_at: ago(HOUR) }), deployment({ id: "old", created_at: ago(30 * HOUR) }), deployment({ id: "bad", status: "failed", error: "boom", created_at: ago(3 * HOUR) })],
    });
    const events = recentEvents([snap], NOW);
    expect(events.map((e) => e.id)).toEqual(["s1:d:new", "s1:j:shop/nightly:r1", "s1:d:bad"]);
    expect(events[0]).toMatchObject({ kind: "deployment", href: "/deployments/new", subject: "shop/web", version: "v2" });
    expect(events[1]).toMatchObject({ kind: "job", detail: "exit 2", href: "/projects/shop/services/nightly?env=production" });
    expect(recentEvents([snap], NOW, 1)).toHaveLength(1);
  });

  it("adds nothing for a server that did not answer, and says what a pending deployment waits for", () => {
    const pending = deployment({ id: "p", status: "pending", waiting_for: "approval", created_at: ago(HOUR) });
    expect(recentEvents([snapshot({ reach: "down", deployments: [pending] })], NOW)).toEqual([]);
    expect(recentEvents([snapshot({ deployments: [pending] })], NOW)[0]).toMatchObject({ status: "pending", waitingFor: "approval" });
  });
});
