import { describe, expect, it } from "vitest";
import { parseDocument } from "yaml";
import {
  backupsDraft,
  backupsErrors,
  backupsOps,
  jobDraft,
  jobErrors,
  jobOps,
  newCode,
  newServiceDraft,
  newServiceErrors,
  newServiceValue,
  serviceVariables,
} from "@/lib/service-edit-core";
import { isMap, type Raw } from "@/lib/stage-edit-core";

const FILE = `
schema: 2
project: shop
secrets: [CRON_TOKEN]
services:
  web:
    kind: container
    image: ghcr.io/acme/web
    env: {NODE_ENV: production}
    secrets: [CRON_SECRET]
  report:
    kind: job
    schedule: "0 7 * * *"
    timezone: Europe/Paris
    alert_after: 2
    http:
      url: https://shop.example/api/report
      method: post
      headers: {X-From: keelson}
      bearer: {from: web, env: CRON_SECRET}
  clean:
    kind: job
    run: {image: alpine:3, command: [sh, -c, "rm -rf /tmp/x"], dir: scripts}
    retry: {attempts: 3, backoff: 30s}
  script:
    kind: job
    schedule: "@daily"
    build: {preset: python, python: "3.11", start: python main.py}
    run: {env: {MODE: full}}
  db:
    kind: database
    engine: postgres
    managed: true
    backups:
      schedule: "40 3 * * *"
      keep: 7
      keep_pre_deploy: 3
      destinations:
        - local: /var/backups/keelson
`;

const doc = parseDocument(FILE).toJS() as { services: Record<string, Raw> };
const raw = (name: string): Raw => doc.services[name];
const path = (name: string) => ["services", name];

describe("the job form", () => {
  it("reads the job and its bearer, and saves nothing when nothing changed", () => {
    const d = jobDraft(raw("report"));
    expect(d).toMatchObject({ schedule: "0 7 * * *", timezone: "Europe/Paris", alertAfter: "2", bearer: "service", bearerService: "web", bearerEnv: "CRON_SECRET", action: { kind: "http", method: "POST" } });
    expect(jobErrors(d)).toEqual({});
    expect(jobOps(path("report"), raw("report"), d, d)).toEqual([]);
  });

  it("edits the keys it changed inside the http block, keeping its headers, and moves the bearer to a secret", () => {
    const d = jobDraft(raw("report"));
    const ops = jobOps(path("report"), raw("report"), d, { ...d, paused: true, timezone: "", bearer: "secret", bearerSecret: "CRON_TOKEN" });
    expect(ops).toEqual([
      { op: "delete", path: ["services", "report", "timezone"] },
      { op: "set", path: ["services", "report", "paused"], value: true },
      { op: "set", path: ["services", "report", "http", "bearer"], value: { secret: "CRON_TOKEN" } },
    ]);
  });

  it("replaces the action when its kind changes, and keeps the run's other keys when only its command changes", () => {
    const d = jobDraft(raw("clean"));
    expect(d.action).toMatchObject({ kind: "run", image: "alpine:3", command: "sh -c 'rm -rf /tmp/x'" });
    expect(jobOps(path("clean"), raw("clean"), d, { ...d, action: { ...d.action, command: "sh -c 'rm -rf /tmp/y'" } })).toEqual([
      { op: "set", path: ["services", "clean", "run", "command"], value: ["sh", "-c", "rm -rf /tmp/y"] },
    ]);
    expect(jobOps(path("clean"), raw("clean"), d, { ...d, action: { ...d.action, kind: "backup", database: "db" } })).toEqual([
      { op: "delete", path: ["services", "clean", "run"] },
      { op: "set", path: ["services", "clean", "backup"], value: "db" },
    ]);
  });

  it("edits a retry key by key and removes the whole retry when its attempts are emptied", () => {
    const d = jobDraft(raw("clean"));
    expect(jobOps(path("clean"), raw("clean"), d, { ...d, backoff: "" })).toEqual([{ op: "delete", path: ["services", "clean", "retry", "backoff"] }]);
    expect(jobOps(path("clean"), raw("clean"), d, { ...d, attempts: "", backoff: "" })).toEqual([{ op: "delete", path: ["services", "clean", "retry"] }]);
  });

  it("refuses what the agent would: a bad schedule, too many attempts, a bearer half given", () => {
    const d = jobDraft(raw("report"));
    expect(jobErrors({ ...d, schedule: "every day", attempts: "11", bearer: "service", bearerEnv: "" })).toMatchObject({ schedule: expect.any(String), attempts: expect.any(String), bearer: expect.any(String) });
    expect(jobErrors({ ...d, attempts: "", backoff: "10s" }).attempts).toBeDefined();
  });

  it("edits the code a job runs, keeping what it does not show, and writes nothing for what is untouched", () => {
    const d = jobDraft(raw("script"));
    const code = d.code!;
    expect(code).toEqual({ builder: "python", dockerfile: "", command: "python main.py" });
    expect(jobErrors(d)).toEqual({});
    expect(jobOps(path("script"), raw("script"), d, d)).toEqual([]);
    expect(jobOps(path("script"), raw("script"), d, { ...d, code: { ...code, command: "python other.py" } })).toEqual([{ op: "set", path: ["services", "script", "build", "start"], value: "python other.py" }]);
    // The command of an image that has its own is given to the run, whose variables stay.
    const go = jobOps(path("script"), raw("script"), d, { ...d, code: { ...code, builder: "go", command: "app --once" } });
    expect(go).toContainEqual({ op: "set", path: ["services", "script", "run", "command"], value: ["app", "--once"] });
    expect(go).toContainEqual({ op: "delete", path: ["services", "script", "build", "start"] });
    expect(go).not.toContainEqual(expect.objectContaining({ path: ["services", "script", "run"] }));
  });

  it("keeps the command where the file gives it: in the run, over the build's own", () => {
    const given: Raw = { kind: "job", build: { preset: "python" }, run: { command: ["python", "a.py"], env: { A: "1" } } };
    const d = jobDraft(given);
    expect(jobOps(["services", "j"], given, d, d)).toEqual([]);
    expect(jobOps(["services", "j"], given, d, { ...d, code: { ...d.code!, command: "" } })).toEqual([{ op: "delete", path: ["services", "j", "run", "command"] }]);
  });

  it("moves a job from an action to the project's code and back", () => {
    const clean = jobDraft(raw("clean"));
    const ops = jobOps(path("clean"), raw("clean"), clean, { ...clean, code: newCode() });
    expect(ops).toEqual([
      { op: "set", path: ["services", "clean", "build"], value: { preset: "python", start: "python main.py" } },
      { op: "delete", path: ["services", "clean", "run"] },
    ]);
    const script = jobDraft(raw("script"));
    const back = jobOps(path("script"), raw("script"), script, { ...script, code: null, action: { ...script.action, kind: "backup", database: "db" } });
    expect(back).toContainEqual({ op: "delete", path: ["services", "script", "build"] });
    expect(back).toContainEqual({ op: "set", path: ["services", "script", "backup"], value: "db" });
    expect(newServiceValue({ ...newServiceDraft(), kind: "job", job: { ...jobDraft({}), code: { builder: "dockerfile", dockerfile: "jobs/Dockerfile", command: "" } } })).toEqual({ kind: "job", build: { dockerfile: "jobs/Dockerfile" } });
    expect(jobErrors({ ...script, code: { builder: "dockerfile", dockerfile: " ", command: "" } }).dockerfile).toBeDefined();
  });

  it("offers a service's variables and secrets for a bearer", () => {
    expect(serviceVariables(doc, "web")).toEqual(["CRON_SECRET", "NODE_ENV"]);
  });
});

describe("the backups form", () => {
  it("edits the block key by key and keeps what it does not show", () => {
    const d = backupsDraft(raw("db"));
    expect(d).toMatchObject({ enabled: true, schedule: "40 3 * * *", keep: "7", destinations: [{ kind: "local", local: "/var/backups/keelson" }] });
    const ops = backupsOps(path("db"), raw("db"), d, { ...d, keepDays: "30", destinations: [...d.destinations, { id: "n", kind: "connection", local: "", connection: "s3/offsite" }] });
    expect(ops).toEqual([
      { op: "set", path: ["services", "db", "backups", "keep_days"], value: 30 },
      { op: "set", path: ["services", "db", "backups", "destinations"], value: [{ local: "/var/backups/keelson" }, { connection: "s3/offsite" }] },
    ]);
    expect(ops.some((o) => o.path.includes("keep_pre_deploy"))).toBe(false);
  });

  it("writes a whole block for a database without one, and removes it when backups are switched off", () => {
    const bare = { kind: "database", engine: "sqlite", path: "/srv/app.db" };
    const d = backupsDraft(bare);
    expect(d).toMatchObject({ enabled: false, schedule: "0 3 * * *" });
    expect(backupsOps(path("lite"), bare, d, { ...d, enabled: true, keep: "5" })).toEqual([{ op: "set", path: ["services", "lite", "backups"], value: { schedule: "0 3 * * *", keep: 5 } }]);
    const full = backupsDraft(raw("db"));
    expect(backupsOps(path("db"), raw("db"), full, { ...full, enabled: false })).toEqual([{ op: "delete", path: ["services", "db", "backups"] }]);
  });

  it("refuses a recipient that is not an age public key and a relative local path", () => {
    const d = backupsDraft(raw("db"));
    const errors = backupsErrors({ ...d, recipients: ["ssh-ed25519 AAAA", `age1${"q".repeat(58)}`], destinations: [{ id: "x", kind: "local", local: "backups", connection: "" }] });
    expect(errors.recipients).toContain("ssh-ed25519 AAAA");
    expect(errors.recipients).not.toContain("q".repeat(58));
    expect(errors.destinations).toHaveProperty("x");
  });
});

describe("a new service", () => {
  it("proposes a new job as a script of the project when the project has code", () => {
    expect(newServiceValue({ ...newServiceDraft(true), kind: "job" })).toMatchObject({ kind: "job", build: { preset: "python" }, timeout: "15m" });
    expect(newServiceDraft(false).job.code).toBeNull();
  });

  it("writes the minimal service of each kind", () => {
    const d = newServiceDraft();
    expect(newServiceValue({ ...d, image: "ghcr.io/acme/api:1", port: "8080" })).toEqual({ kind: "container", image: "ghcr.io/acme/api:1", run: { port: 8080 } });
    expect(newServiceValue({ ...d, kind: "build", builder: "preset", preset: "vite" })).toEqual({ kind: "container", build: { preset: "vite" } });
    expect(newServiceValue({ ...d, kind: "static", from: ["dist/**", " "] })).toEqual({ kind: "static", from: ["dist/**"] });
    expect(newServiceValue({ ...d, kind: "database" })).toEqual({ kind: "database", engine: "postgres", managed: true, backups: { schedule: "0 3 * * *" } });
    expect(newServiceValue({ ...d, kind: "database" }, { recipients: ["age1abc"], destinations: [] })).toMatchObject({ backups: { schedule: "0 3 * * *", recipients: ["age1abc"] } });
    expect(newServiceValue({ ...d, kind: "database", engine: "postgres-external", host: "db.internal", database: "shop", user: "shop", nightly: false })).toEqual({ kind: "database", engine: "postgres", host: "db.internal", database: "shop", user: "shop" });
    const job = { ...d.job, schedule: "@daily", action: { ...d.job.action, url: "https://shop.example/api/cron" }, bearer: "secret" as const, bearerSecret: "CRON_TOKEN", attempts: "2" };
    expect(newServiceValue({ ...d, kind: "job", job })).toEqual({ kind: "job", schedule: "@daily", http: { url: "https://shop.example/api/cron", bearer: { secret: "CRON_TOKEN" } }, retry: { attempts: 2 } });
  });

  it("says what is missing for each kind before anything is sent", () => {
    const d = newServiceDraft();
    expect(newServiceErrors(d).image).toBeDefined();
    expect(newServiceErrors({ ...d, image: "nginx:1.27", port: "70000" })).toEqual({ port: expect.any(String) });
    expect(newServiceErrors({ ...d, kind: "database", engine: "sqlite", path: "app.db" }).path).toBeDefined();
    expect(newServiceErrors({ ...d, kind: "job" }).job?.url).toBeDefined();
    expect(isMap(newServiceValue({ ...d, kind: "job" }))).toBe(true);
  });
});
