import { describe, expect, it } from "vitest";
import type { BackupInfo, DatabaseInfo, JobRun, Proof } from "@/contract/types";
import {
  addressOf,
  backupState,
  cloneSources,
  databaseHref,
  databaseRows,
  databaseRunToast,
  databasesHref,
  destinationLabel,
  engineLabel,
  findDatabase,
  isLocalDestination,
  isProblem,
  postgresView,
  proofLabel,
  proofsOf,
  retentionText,
} from "@/lib/database-view-core";
import { ago, MIN, ref, service } from "./fixtures";

const run = (status: JobRun["status"], over: Partial<JobRun> = {}): JobRun => ({ ...ref("shop", "db"), id: "r1", trigger: "schedule", status, started_at: ago(5 * MIN), ...over });
const backups = (over: Partial<BackupInfo> = {}): BackupInfo => ({ schedule: "0 3 * * *", timezone: "UTC", keep: 7, keep_days: 0, paused: false, destinations: ["local:/var/backups"], recipients: 1, ...over });
const info = (over: Partial<DatabaseInfo> = {}): DatabaseInfo => ({ engine: "postgres", managed: true, has_password: true, host: "db", port: 5432, database: "shop", user: "shop", version: 16, ...over });
const database = (name: string, db: Partial<DatabaseInfo> = {}, env = "production") => service({ service: name, env, kind: "database", database: info(db) });
const projects = (...services: ReturnType<typeof service>[]) => [{ services }];

describe("where the backups of a database stand", () => {
  it("is not configured without a backup section, and paused when paused", () => {
    expect(backupState(undefined)).toBe("not-configured");
    expect(backupState(backups({ paused: true, last_run: run("failed") }))).toBe("paused");
  });

  it("follows the last run, or what is awaited when there is none", () => {
    expect(backupState(backups({ last_run: run("failed") }))).toBe("failed");
    expect(backupState(backups({ last_run: run("missed") }))).toBe("overdue");
    expect(backupState(backups({ last_run: run("running") }))).toBe("running");
    expect(backupState(backups({ last_run: run("succeeded") }))).toBe("ok");
    expect(backupState(backups({ next_run: ago(-MIN) }))).toBe("first-pending");
    expect(backupState(backups())).toBe("never-scheduled");
  });

  it("flags what needs acting on, not what is only waiting", () => {
    for (const s of ["failed", "overdue", "never-scheduled", "not-configured", "paused"] as const) expect(isProblem(s)).toBe(true);
    for (const s of ["first-pending", "running", "ok"] as const) expect(isProblem(s)).toBe(false);
  });
});

describe("the rows of a server's databases", () => {
  const list = projects(
    service({ service: "web" }),
    database("ok", { backups: backups({ last_run: run("succeeded") }) }),
    database("bad", { backups: backups({ last_run: run("failed", { detail: "destination unreachable" }) }) }),
    database("none"),
    database("late", { backups: backups({ last_run: run("missed", { output: "agent was down" }) }) }),
  );

  it("lists the databases whose backup needs a look first, each group by reference", () => {
    expect(databaseRows(list).map((r) => r.ref.service)).toEqual(["bad", "late", "none", "ok"]);
  });

  it("gives the cause of a failed or a missed backup, and nothing for the others", () => {
    const rows = databaseRows(list);
    expect(rows.find((r) => r.ref.service === "bad")?.detail).toBe("destination unreachable");
    expect(rows.find((r) => r.ref.service === "late")?.detail).toBe("agent was down");
    expect(rows.find((r) => r.ref.service === "ok")?.detail).toBeUndefined();
  });

  it("finds one by its reference", () => {
    expect(findDatabase(list, ref("shop", "bad"))?.state).toBe("failed");
    expect(findDatabase(list, ref("shop", "web"))).toBeUndefined();
  });
});

describe("how a database is written", () => {
  it("shows where it is without a password", () => {
    expect(addressOf(info())).toBe("shop@db:5432/shop");
    expect(addressOf(info({ user: undefined }))).toBe("db:5432/shop");
    expect(addressOf(info({ host: undefined, port: undefined, user: undefined }))).toBe("shop");
    expect(addressOf(info({ host: undefined, port: undefined, database: undefined, user: undefined }))).toBe("");
  });

  it("shows a file database by its file", () => {
    const file = { engine: "sqlite", managed: false, has_password: false };
    expect(addressOf({ ...file, path: "/var/lib/docker/volumes/b42-api-data/_data/b42.sqlite" })).toBe("/var/lib/docker/volumes/b42-api-data/_data/b42.sqlite");
    expect(addressOf({ ...file, volume: "data", path: "app.sqlite" })).toBe("data:app.sqlite");
  });

  it("shows a volume database by its volume", () => {
    expect(addressOf({ engine: "volume", managed: false, has_password: false, volume: "data" })).toBe("data");
  });

  it("names the engine and its version", () => {
    expect(engineLabel({ engine: "postgres", version: 16 })).toBe("PostgreSQL 16");
    expect(engineLabel({ engine: "postgres" })).toBe("PostgreSQL");
    expect(engineLabel({ engine: "sqlite" })).toBe("SQLite");
    expect(engineLabel({ engine: "mysql" })).toBe("MySQL");
    expect(engineLabel({ engine: "mongodb", version: 8 })).toBe("mongodb 8");
  });

  it("tells this server's disk from a connection", () => {
    expect(isLocalDestination("local:/var/backups")).toBe(true);
    expect(destinationLabel("local:/var/backups")).toBe("This server: /var/backups");
    expect(destinationLabel("s3/backups")).toBe("Connection s3/backups");
  });

  it("writes the retention", () => {
    expect(retentionText({ keep: 7, keep_days: 0 })).toBe("Newest 7");
    expect(retentionText({ keep: 7, keep_days: 30 })).toBe("Newest 7, and nothing older than 30 days");
  });

  it("shows a shared PostgreSQL that is not there as missing, not as a Docker state", () => {
    expect(postgresView({ exists: false, state: "", health: "" }).label).not.toBe("");
    expect(postgresView({ exists: true, state: "running", health: "healthy" }).tone).toBe("success");
  });
});

describe("what a clone may copy", () => {
  const list = projects(
    database("db"),
    database("replica"),
    database("elsewhere", {}, "staging"),
    database("other-engine", { engine: "mysql" }),
    service({ service: "web" }),
    service({ project: "blog", service: "db", kind: "database", database: info() }),
  );

  it("is the other databases of the same engine, the target's own project first", () => {
    expect(cloneSources(list, ref("shop", "db")).map((s) => s.label)).toEqual(["shop/elsewhere@staging", "shop/replica@production", "blog/db@production"]);
  });

  it("is empty for a target that is not a database here", () => {
    expect(cloneSources(list, ref("shop", "nope"))).toEqual([]);
  });
});

describe("addresses and toasts", () => {
  it("escapes the whole reference as one segment, and points a run at its anchor", () => {
    expect(databasesHref("s1")).toBe("/servers/s1/databases");
    expect(databaseHref("s1", ref("shop", "db"))).toBe("/servers/s1/databases/shop%2Fdb%40production");
    expect(databaseHref("s1", ref("shop", "db"), "r7")).toBe("/servers/s1/databases/shop%2Fdb%40production?run=r7#run-r7");
  });

  it("says what started, and stays until dismissed", () => {
    expect(databaseRunToast("s1", ref("shop", "db"), "r7", "backup")).toMatchObject({ title: "Backup started", action: { label: "View output" } });
    expect(databaseRunToast("s1", ref("shop", "db"), "r7", "restore")).toMatchObject({ title: "Restore started", action: { label: "View restore" } });
    expect(databaseRunToast("s1", ref("shop", "db"), "r7", "clone").duration).toBe(Number.POSITIVE_INFINITY);
  });
});

describe("the proofs of a database", () => {
  const proof = (kind: string, project: string, service: string, at: string): Proof => ({ kind, project, service, env: "production", at });
  const list = [proof("key", "shop", "db", "2026-11-10T00:00:00Z"), proof("restore", "shop", "db", "2026-11-12T00:00:00Z"), proof("key", "shop", "other", "2026-11-11T00:00:00Z"), proof("alert", "", "", "2026-11-13T00:00:00Z")];

  it("keeps the ones that name the database, newest first", () => {
    expect(proofsOf(list, ref("shop", "db")).map((p) => p.kind)).toEqual(["restore", "key"]);
  });

  it("names a kind in words, and a kind nobody named as the agent wrote it", () => {
    expect(proofLabel("restore")).toBe("Restore tested");
    expect(proofLabel("future")).toBe("future");
  });
});
