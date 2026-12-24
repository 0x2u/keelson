import { describe, expect, it } from "vitest";
import { homeMatrix, mainCell, recentEvents } from "@/lib/home-core";
import { HOUR, NOW, ago, deployment, environment, project, service, snapshot } from "./fixtures";

describe("home matrix", () => {
  const env = (name: string, kind: "declared" | "instance" = "declared") => environment({ name, kind });
  const shop = project({
    environments: [env("production"), env("staging"), env("pr-1", "instance"), env("pr-2", "instance")],
    services: [service({ version: "v2", updated_at: ago(HOUR) }), service({ env: "staging", state: "down", state_reason: "connection refused", version: "v3" })],
  });

  it("has a column per declared environment, collapses the previews and says the cause in the cell that has it", () => {
    const m = homeMatrix([snapshot({ projects: [shop, project({ name: "blog", environments: [env("production")], services: [service({ project: "blog" })] })] })], NOW);
    expect(m.columns).toEqual(["production", "staging"]);
    expect(m.rows.map((r) => r.name)).toEqual(["shop", "blog"]);
    expect(m.rows[0]).toMatchObject({ previews: 2, problem: true });
    expect(m.rows[0].cells.production).toMatchObject({ kind: "answered", version: "v2", cause: null });
    expect(m.rows[0].cells.staging).toMatchObject({ kind: "answered", cause: "Down: connection refused" });
    expect(m.rows[1].cells.staging).toBeUndefined();
    expect(m.rows[1].problem).toBe(false);
  });

  it("shows a server that does not answer in the cells of its projects, with the last answer", () => {
    const m = homeMatrix([snapshot({ reach: "down", lastSeen: NOW - HOUR, projects: [shop] })], NOW);
    expect(m.rows[0].cells.production).toEqual({ kind: "silent", server: expect.any(String), lastSeen: NOW - HOUR });
    expect(m.rows[0].problem).toBe(true);
  });

  it("is empty without projects", () => {
    expect(homeMatrix([snapshot({ projects: [] })], NOW)).toEqual({ columns: [], rows: [] });
  });
});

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

describe("an environment of many services on the overview", () => {
  it("shows the versions of its applications, two at most, and counts its jobs and databases instead of listing them", () => {
    const shop = project({
      name: "shop",
      environments: [environment({ services: ["web", "api", "admin", "db", "purge", "report"] })],
      services: [
        service({ project: "shop", service: "web", version: "c364eba" }),
        service({ project: "shop", service: "api", version: "v1.8" }),
        service({ project: "shop", service: "admin", kind: "static", version: "r-12" }),
        service({ project: "shop", service: "db", kind: "database", version: "20261204T191906Z-local" }),
        service({ project: "shop", service: "purge", kind: "job", version: "20261201T153946Z-local" }),
        service({ project: "shop", service: "report", kind: "job", version: "20261201T153951Z-local" }),
      ],
    });
    const cell = homeMatrix([snapshot({ projects: [shop] })], NOW).rows[0].cells.production;
    expect(cell).toMatchObject({ kind: "answered", version: "web c364eba, api v1.8", moreVersions: 1, others: "1 database · 2 jobs" });
  });
});

describe("the environment that speaks for a project on its tile", () => {
  const cellOf = (staging: "live" | "down") =>
    mainCell(
      homeMatrix(
        [
          snapshot({
            projects: [
              project({
                name: "shop",
                environments: [environment({ services: ["web"] }), environment({ name: "staging", services: ["web"], state: staging })],
                services: [service({ project: "shop", service: "web", version: "v1" }), service({ project: "shop", service: "web", env: "staging", version: "v2", state: staging, state_reason: staging === "down" ? "connection refused" : undefined })],
              }),
            ],
          }),
        ],
        NOW,
      ).rows[0],
    );

  it("is production while all is fine, and the one that is not fine otherwise", () => {
    expect(cellOf("live")).toMatchObject({ version: "v1", cause: null });
    expect(cellOf("down")).toMatchObject({ version: "v2", cause: expect.stringContaining("connection refused") });
  });

  it("is nothing for a project without an environment", () => {
    expect(mainCell({ cells: {} })).toBeUndefined();
  });
});
