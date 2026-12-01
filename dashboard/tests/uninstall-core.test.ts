import { describe, expect, it } from "vitest";
import { busyWork } from "@/lib/uninstall-core";
import { deployment, service } from "./fixtures";

const job = (name: string, status: "running" | "succeeded") => service({ service: name, kind: "job", job: { action: "run", paused: false, last_run: { project: "shop", service: name, env: "production", id: "r", trigger: "schedule", status, started_at: "2026-10-20T10:00:00Z" } } });
const database = (name: string, status: "running" | "succeeded") =>
  service({ service: name, kind: "database", database: { engine: "postgres", managed: true, has_password: true, backups: { keep: 7, keep_days: 30, paused: false, destinations: [], recipients: 1, last_run: { project: "shop", service: name, env: "production", id: "b", trigger: "schedule", status, started_at: "2026-10-20T10:00:00Z" } } } });

describe("busyWork", () => {
  it("names the deployments, runs of jobs and backups in flight, and nothing that has finished", () => {
    expect(
      busyWork(
        [deployment({ service: "web", status: "running" }), deployment({ service: "api", status: "succeeded" }), deployment({ service: "old", status: "failed" }), deployment({ service: "web", env: "staging", status: "running", version: "v9" })],
        [job("cleanup", "succeeded"), job("sync", "running"), database("db", "running"), database("db2", "succeeded")],
      ),
    ).toEqual(["a deployment of web (v2)", "a deployment of web in staging (v9)", "the job sync", "a backup of db"]);
  });

  it("is empty when the agent is idle", () => {
    expect(busyWork([deployment({ status: "succeeded" })], [])).toEqual([]);
    expect(busyWork([], [])).toEqual([]);
  });
});
