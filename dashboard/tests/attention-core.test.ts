import { describe, expect, it } from "vitest";
import { attentionItems, cantTell, failureIsCurrent, firstLine, itemsOf, spanText, summarize } from "@/lib/attention-core";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { HOUR, MIN, NOW, ago, deployment, info, iso, meta, project, service, snapshot, system } from "./fixtures";

const items = (...snaps: ServerSnapshot[]) => attentionItems(snaps, NOW);
const withService = (over: Parameters<typeof service>[0], extra: Partial<ServerSnapshot> = {}) => snapshot({ projects: [project({ services: [service(over)] })], ...extra });

describe("a healthy fleet", () => {
  it("has nothing that needs attention and the verdict says so", () => {
    expect(items(snapshot())).toEqual([]);
    expect(summarize([])).toEqual({ tone: "success", label: "Everything is fine", count: 0 });
  });
});

describe("the machine itself", () => {
  const health = (checks: { id: string; status: "ok" | "warn" | "critical" | "unknown" }[]) => ({
    checked_at: ago(MIN),
    checks: checks.map((c) => ({ ...c, category: "system" as const, title: `Check ${c.id}`, detail: `found ${c.status}` })),
  });

  it("raises what the agent found on the host, worst first, and says nothing of what is fine or cannot be told", () => {
    const got = items(snapshot({ health: health([{ id: "reboot", status: "warn" }, { id: "ssh-root", status: "critical" }, { id: "firewall", status: "unknown" }, { id: "updates", status: "ok" }]) }));
    expect(got.map((i) => [i.kind, i.subject, i.severity])).toEqual([["host", "ssh-root", "critical"], ["host", "reboot", "warning"]]);
    expect(got[1]).toMatchObject({ message: "Check reboot: found warn", actions: [{ label: "Restart", href: "/servers/s1/system#restart" }] });
    expect(got[0].actions).toEqual([{ label: "Health", href: "/servers/s1/system" }]);
  });

  it("sends to the images what is about them", () => {
    expect(items(snapshot({ health: health([{ id: "images", status: "warn" }]) }))[0].actions).toEqual([{ label: "Images", href: "/servers/s1/images" }]);
  });

  it("leaves disk and memory to the resource signals, which already raise them", () => {
    expect(items(snapshot({ health: health([{ id: "disk", status: "critical" }, { id: "memory", status: "warn" }]) }))).toEqual([]);
  });

  it("is silent for an agent that does not report it", () => {
    expect(items(snapshot({ health: undefined }))).toEqual([]);
  });
});

describe("services", () => {
  it("flags a down service as critical with the agent's reason, since when, and links to the service and its deployment", () => {
    const [item] = items(withService({ state: "down", state_reason: "the container exited with code 1\nsecond line", updated_at: ago(2 * MIN) }));
    expect(item).toMatchObject({ severity: "critical", kind: "service", subject: "shop/web", message: "shop/web is down: the container exited with code 1", since: ago(2 * MIN) });
    expect(item.actions.map((a) => a.href)).toEqual(["/projects/shop/services/web?env=production", "/deployments/d1"]);
  });

  it("names the environment unless it is production", () => {
    const [item] = items(withService({ env: "staging", state: "down" }));
    expect(item.subject).toBe("shop/web@staging");
  });

  it("flags a degraded and a blocked service as warnings", () => {
    expect(items(withService({ state: "degraded", state_reason: "health check flaps" }))[0]).toMatchObject({ severity: "warning", message: "shop/web is degraded: health check flaps" });
    expect(items(withService({ state: "blocked", state_reason: "connection telegram/ops is missing" }))[0]).toMatchObject({ severity: "warning", message: "shop/web is blocked: connection telegram/ops is missing" });
  });

  it("says what changed behind a stale service, and since when the oldest change", () => {
    const stale = [
      { kind: "secret" as const, name: "DATABASE_URL", changed_at: ago(3 * HOUR) },
      { kind: "connection" as const, name: "telegram/ops", changed_at: ago(HOUR) },
    ];
    expect(items(withService({ state: "stale", stale }))[0]).toMatchObject({ severity: "warning", message: "shop/web must be deployed again: DATABASE_URL, telegram/ops changed after it started", since: ago(3 * HOUR) });
  });

  it("flags a service that was never deployed as info, and one with an unknown state after a deployment", () => {
    expect(items(withService({ state: "unknown", last_deployment: undefined }))[0]).toMatchObject({ severity: "info", message: "shop/web is configured but has never been deployed", since: null });
    expect(items(withService({ state: "unknown" }))[0]).toMatchObject({ severity: "info", message: "shop/web: its state is not known" });
  });

  it("raises nothing for a service stopped on purpose, even with a failed last deployment, and flags its sibling that died", () => {
    const failed = deployment({ status: "failed", finished_at: ago(MIN) });
    const stopped = service({ state: "stopped", last_deployment: failed });
    const disabled = service({ service: "old", enabled: false, state: "down" });
    expect(items(snapshot({ projects: [project({ services: [stopped, disabled] })] }))).toEqual([]);
    const sibling = service({ service: "worker", state: "down" });
    expect(items(snapshot({ projects: [project({ services: [stopped, sibling] })] })).map((i) => i.subject)).toEqual(["shop/worker"]);
  });
});

describe("deployments that went wrong", () => {
  const last = (over: Parameters<typeof deployment>[0]) => withService({ last_deployment: deployment(over) });

  it("flags a failed deployment while it is recent, with the error", () => {
    const [item] = items(last({ status: "failed", error: "health check failed\nsecond line", finished_at: ago(2 * MIN) }));
    expect(item).toMatchObject({ severity: "warning", kind: "deployment", message: "Deploy of shop/web v2 failed: health check failed", since: ago(2 * MIN) });
    expect(item.actions[0].href).toBe("/deployments/d1");
  });

  it("says a service once: the failed deployment that degraded it, or the service when it is down", () => {
    const degraded = items(withService({ state: "degraded", state_reason: "the deployment of v2 was rolled back", last_deployment: deployment({ status: "rolled_back", error: "unhealthy" }) }));
    expect(degraded.map((i) => i.kind)).toEqual(["deployment"]);
    expect(degraded[0].actions.map((a) => a.label)).toEqual(["Deployment", "Service"]);
    const down = items(withService({ state: "down", state_reason: "connection refused", last_deployment: deployment({ status: "failed", error: "unhealthy" }) }));
    expect(down.map((i) => [i.kind, i.severity])).toEqual([["service", "critical"]]);
  });

  it("flags a rolled back deployment as a warning and a failed rollback as critical", () => {
    expect(items(last({ status: "rolled_back", error: "unhealthy" }))[0]).toMatchObject({ severity: "warning", message: "Deploy of shop/web v2 was rolled back: unhealthy" });
    const notRestored = items(last({ status: "rollback_failed" }))[0];
    expect(notRestored.severity).toBe("critical");
    expect(notRestored.message).toBe("Deploy of shop/web v2 failed and the previous version could not be restored");
    expect(items(last({ status: "rollback_failed", trigger: "rollback" }))[0].message).toBe("Rollback of shop/web v2 failed");
  });

  it("stops flagging a failed or rolled back deployment a day after it ended, because the service serves what it served before", () => {
    const old = (status: "failed" | "rolled_back") => last({ status, started_at: ago(14 * 24 * HOUR), finished_at: ago(14 * 24 * HOUR - 1000) });
    expect(items(old("failed"))).toEqual([]);
    expect(items(old("rolled_back"))).toEqual([]);
    expect(items(last({ status: "failed", finished_at: ago(23 * HOUR) }))).toHaveLength(1);
  });

  it("never stops flagging a deployment that left nothing known to serve", () => {
    const stuck = last({ status: "rollback_failed", started_at: ago(30 * 24 * HOUR), finished_at: ago(30 * 24 * HOUR) });
    expect(items(stuck)[0]).toMatchObject({ severity: "critical", kind: "deployment" });
  });

  it("does not colour a healthy environment with an old failure, but still flags a service that is down whatever its last deployment", () => {
    const old = deployment({ status: "failed", finished_at: ago(14 * 24 * HOUR) });
    expect(items(withService({ state: "live", last_deployment: old }))).toEqual([]);
    expect(items(withService({ state: "down", last_deployment: old })).map((i) => i.kind)).toEqual(["service"]);
  });

  it("does not flag a deployment that succeeded after a failed one (the latest wins)", () => {
    expect(items(last({ status: "succeeded" }))).toEqual([]);
  });

  it("decides the window with failureIsCurrent, falling back to the start and then the creation time", () => {
    const base = { created_at: ago(2 * 24 * HOUR) };
    expect(failureIsCurrent({ ...base, status: "failed" }, NOW)).toBe(false);
    expect(failureIsCurrent({ ...base, status: "failed", started_at: ago(HOUR) }, NOW)).toBe(true);
    expect(failureIsCurrent({ ...base, status: "succeeded", started_at: ago(HOUR) }, NOW)).toBe(false);
    expect(failureIsCurrent({ ...base, status: "failed", created_at: "nonsense" }, NOW)).toBe(true);
  });
});

describe("approvals", () => {
  it("flags a deployment that waits behind a manual gate once, however many places know of it", () => {
    const pending = deployment({ id: "d9", status: "pending", waiting_for: "approval", created_at: ago(5 * MIN), finished_at: undefined, version: "v3" });
    const snap = snapshot({ projects: [project({ services: [service({ last_deployment: pending })] })], deployments: [pending] });
    expect(items(snap)).toEqual([
      expect.objectContaining({ kind: "approval", severity: "warning", message: "shop/web v3 waits for approval", since: ago(5 * MIN), actions: [{ label: "Review", href: "/deployments/d9" }] }),
    ]);
  });

  it("ignores one that waits for a build slot", () => {
    const queued = deployment({ status: "pending", waiting_for: "slot" });
    expect(items(snapshot({ deployments: [queued] }))).toEqual([]);
  });
});

describe("connections", () => {
  const conn = (over: Partial<ServerSnapshot["connections"][number]>) => ({ name: "telegram/ops", type: "telegram", defined: true, fields: {}, secrets_set: [], missing: [], used_by: [{ project: "shop", service: "web", env: "production" }], ...over });

  it("flags a used connection whose secret is missing, or that is not declared", () => {
    expect(items(snapshot({ connections: [conn({ missing: ["token"] })] }))[0]).toMatchObject({ kind: "connection", severity: "warning", message: "The connection telegram/ops is missing for shop/web: its token is not set" });
    expect(items(snapshot({ connections: [conn({ defined: false })] }))[0].message).toContain("is not declared on this server");
  });

  it("leaves a complete connection and an unused one alone", () => {
    expect(items(snapshot({ connections: [conn({ secrets_set: ["token"] })] }))).toEqual([]);
    expect(items(snapshot({ connections: [conn({ missing: ["token"], used_by: [] })] }))).toEqual([]);
  });
});

describe("jobs and backups", () => {
  const run = (status: "failed" | "missed" | "succeeded") => ({ ...{ project: "shop", service: "nightly", env: "production" }, id: "r1", trigger: "schedule" as const, status, detail: "exit status 2", started_at: ago(HOUR), finished_at: ago(HOUR - 1000) });

  it("flags a job whose last run failed or was missed, unless it is paused", () => {
    const job = (status: "failed" | "missed" | "succeeded", paused = false) => withService({ service: "nightly", kind: "job", job: { action: "run", paused, last_run: run(status) } });
    expect(items(job("failed"))[0]).toMatchObject({ kind: "job", severity: "warning", message: "The job shop/nightly failed: exit status 2" });
    expect(items(job("missed"))[0].message).toBe("The job shop/nightly did not run when it was due: exit status 2");
    expect(items(job("failed", true))).toEqual([]);
    expect(items(job("succeeded"))).toEqual([]);
  });

  it("flags a failed backup of a database as critical, and leaves its backup job to this rule", () => {
    const db = withService({ service: "db", kind: "database", database: { engine: "postgres", managed: true, has_password: true, backups: { keep: 7, keep_days: 30, paused: false, destinations: [], recipients: 1, last_run: run("failed") } }, job: { action: "backup", paused: false, last_run: run("failed") } });
    expect(items(db)).toEqual([expect.objectContaining({ kind: "backup", severity: "critical", message: "The last backup of shop/db failed: exit status 2" })]);
  });
});

describe("proxy and host", () => {
  it("flags a proxy out of sync and one that cannot be read", () => {
    const proxy = { type: "caddy", admin: "", generated: "", routes: [], unrouted: [] };
    expect(items(snapshot({ proxy: { ...proxy, in_sync: false } }))[0]).toMatchObject({ kind: "proxy", message: "The proxy's live configuration differs from what Keelson generates", actions: [{ label: "Proxy", href: "/servers/s1/proxy" }] });
    const closed = { kind: "service" as const, hosts: ["staging.example"], target: "", running: true, protected: true, closed: "the secret PW of user alice has no value" };
    expect(items(snapshot({ proxy: { ...proxy, routes: [closed, closed] } })).map((i) => i.message)).toEqual([expect.stringMatching(/^staging\.example lets nobody in.*secret PW/)]);
    expect(items(snapshot({ proxy: { ...proxy, live_error: "connection refused" } }))[0].message).toBe("The proxy's live configuration cannot be read: connection refused");
    expect(items(snapshot({ proxy: { ...proxy, in_sync: true } }))).toEqual([]);
  });

  it("flags disk and memory pressure, a Docker that does not answer and a full build queue", () => {
    const GIB = 1024 ** 3;
    const sys = system({ disk: { path: "/", total: 100 * GIB, free: 3 * GIB }, memory: { total: 4 * GIB, available: 0.1 * GIB, swap_total: 0, swap_free: 0 } }, { engine_error: "cannot connect" });
    const kinds = items(snapshot({ system: sys })).map((i) => i.kind).sort();
    expect(kinds).toEqual(["disk", "engine", "memory"]);
    const base = system();
    const full = { ...base, build: { ...base.build, queued: 8, queue_capacity: 8, running: 1 } };
    expect(items(snapshot({ system: full }))[0]).toMatchObject({ kind: "build", message: "The build queue is full (8 waiting, 1 running)" });
  });
});

describe("servers that do not answer", () => {
  it("is a warning saying how long it has been, with the reason, and hides nothing else", () => {
    const down = snapshot({ reach: "down", error: "connection refused", lastSeen: NOW - 12 * MIN, projects: [project({ services: [service({ state: "down" })] })] });
    expect(items(down)).toEqual([
      expect.objectContaining({ id: "s1:unreachable", severity: "warning", kind: "unreachable", message: "vps-1 did not answer (connection refused); last answered 12 min ago", since: ago(12 * MIN) }),
    ]);
  });

  it("says when the dashboard never had an answer, and says nothing while a server is still loading", () => {
    expect(items(snapshot({ reach: "down", lastSeen: null }))[0].message).toBe("vps-1 did not answer; this dashboard has never had an answer from it");
    expect(items(snapshot({ reach: "loading" }))).toEqual([]);
  });

  it("leaves a build machine out: a laptop that is closed is not an incident", () => {
    expect(items(snapshot({ reach: "down", server: { id: "m1", name: "mac", url: "", transport: "relay", serves: false, canDeploy: false } }))).toEqual([]);
  });
});

describe("ranking and verdict", () => {
  it("sorts critical before warning before info, then the newest first, items without a time last", () => {
    const snap = snapshot({
      projects: [
        project({
          services: [
            service({ service: "a", state: "degraded", updated_at: ago(HOUR) }),
            service({ service: "b", state: "degraded", updated_at: ago(MIN) }),
            service({ service: "c", state: "down", updated_at: ago(3 * HOUR) }),
            service({ service: "d", state: "unknown", last_deployment: undefined }),
            service({ service: "e", state: "degraded", updated_at: undefined, last_deployment: undefined }),
          ],
        }),
      ],
    });
    expect(items(snap).map((i) => i.subject)).toEqual(["shop/c", "shop/b", "shop/a", "shop/e", "shop/d"]);
  });

  it("never says everything is fine while any item exists, and takes its tone from the worst", () => {
    const all = items(withService({ state: "unknown", last_deployment: undefined }));
    expect(summarize(all)).toEqual({ tone: "info", label: "1 thing needs attention", count: 1 });
    const more = items(snapshot({ projects: [project({ services: [service({ state: "down" }), service({ service: "w", state: "degraded" })] })] }));
    expect(summarize(more)).toEqual({ tone: "danger", label: "2 things need attention", count: 2 });
  });

  it("filters the items of one server", () => {
    const a = withService({ state: "down" });
    const b = snapshot({ server: { id: "s2", name: "vps-2", url: "", transport: "direct", serves: true, canDeploy: true }, projects: [project({ services: [service({ state: "degraded" })] })] });
    expect(itemsOf(items(a, b), "s2").map((i) => i.server.id)).toEqual(["s2"]);
  });
});

describe("helpers", () => {
  it("says what stands in place of an empty list when a server did not answer", () => {
    expect(cantTell([{ name: "vps-1", error: "timed out" }, { name: "vps-2" }])).toBe("Can't tell: vps-1, vps-2 did not answer (timed out)");
  });

  it("shortens spans and error lines", () => {
    expect([spanText(40_000), spanText(12 * MIN), spanText(3 * HOUR), spanText(60 * HOUR)]).toEqual(["40 s", "12 min", "3 h", "2 d"]);
    expect(firstLine("\n  first\nsecond")).toBe("first");
    expect(firstLine("x".repeat(300), 10)).toBe(`${"x".repeat(9)}…`);
  });
});

describe("certificates that end soon", () => {
  const DAY = 24 * HOUR;
  const serverEnds = (at: number) => snapshot({ info: info({ certificates: { server_not_after: iso(at) } }) });

  it("says nothing 61 days before, and warns from 60 days on", () => {
    expect(items(serverEnds(NOW + 60 * DAY + 1))).toEqual([]);
    expect(items(serverEnds(NOW + 60 * DAY))).toMatchObject([{ kind: "certificate", severity: "warning", subject: "server certificate" }]);
  });

  it("is critical once it has ended", () => {
    expect(items(serverEnds(NOW + 1000))[0].severity).toBe("warning");
    expect(items(serverEnds(NOW))[0].severity).toBe("critical");
    expect(items(serverEnds(NOW - 3 * DAY))[0]).toMatchObject({ severity: "critical", message: expect.stringContaining("ended 3 d ago") });
  });

  it("covers the authority and the dashboard's own certificate, also for a server that stopped answering", () => {
    const snap = snapshot({ server: meta({ clientCertExpires: NOW - DAY }), reach: "down", info: info({ certificates: { ca_not_after: iso(NOW + 10 * DAY) } }) });
    expect(items(snap).filter((i) => i.kind === "certificate").map((i) => i.subject).sort()).toEqual(["certificate authority", "dashboard's client certificate"]);
  });

  it("warns of nothing it does not know, and not for a machine that connects out", () => {
    expect(items(snapshot({ info: info({ certificates: {} }) }))).toEqual([]);
    expect(items(snapshot({ server: meta({ transport: "relay" }), info: info({ certificates: { server_not_after: iso(NOW) } }) }))).toEqual([]);
  });
});
