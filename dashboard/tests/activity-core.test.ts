import { describe, expect, it } from "vitest";
import type { AuditEntry as AgentAuditEntry, JobRun, NotificationRecord, ServiceView } from "@/contract/types";
import { MAX_ROWS, PAGE_SIZE, buildFeed, deliveryView, filterHref, parseFilter, type ActivityFilter, type ServerActivity } from "@/lib/activity-core";
import type { AuditEntry as DashboardAuditEntry } from "@/lib/auth/store";
import { MIN, NOW, ago, deployment, service } from "./fixtures";

const FILTER: ActivityFilter = { failed: false, window: "7d", limit: PAGE_SIZE };

const audit = (id: number, minutes: number, over: Partial<AgentAuditEntry> = {}): AgentAuditEntry => ({
  id,
  at: ago(minutes * MIN),
  method: "POST",
  path: "/v2/services/shop/web@production/deployments",
  action: "deploy",
  status: 200,
  actor: "dashboard",
  ...over,
});
const dash = (id: number, minutes: number, event: string, detail: string | null = null, over: Partial<DashboardAuditEntry> = {}): DashboardAuditEntry => ({
  id,
  at: NOW - minutes * MIN,
  event,
  detail,
  ip: "local",
  actor: null,
  ...over,
});
const run = (id: string, minutes: number, over: Partial<JobRun> = {}): JobRun => ({ project: "shop", service: "nightly", env: "production", id, trigger: "schedule", status: "succeeded", started_at: ago(minutes * MIN), ...over });
const jobService = (last: JobRun) => ({ ...service({ service: "nightly" }), job: { last_run: last } }) as unknown as ServiceView;
const alert = (minutes: number, over: Partial<NotificationRecord> = {}): NotificationRecord => ({
  project: "",
  service: "",
  env: "",
  type: "disk_low",
  severity: "warning",
  server: "a",
  time: ago(minutes * MIN),
  title: "Disk is 91 % full",
  status: "delivered",
  failed_channels: [],
  ...over,
});

function server(id: string, over: Partial<ServerActivity> = {}): ServerActivity {
  return { server: { id, name: `srv-${id}` }, deployments: [], services: [], audit: [], gaps: [], ...over };
}
const feed = (servers: ServerActivity[], over: { filter?: Partial<ActivityFilter>; dashboard?: DashboardAuditEntry[] } = {}) =>
  buildFeed({ servers, dashboard: over.dashboard ?? [], now: NOW, filter: { ...FILTER, ...over.filter } });

describe("buildFeed: failures", () => {
  it("lists what failed beyond the page, of what the filter is about", () => {
    const a = server("a", {
      deployments: [deployment({ id: "d1", created_at: ago(5 * MIN) }), deployment({ id: "d2", status: "failed", created_at: ago(90 * MIN) }), deployment({ id: "d3", project: "blog", status: "failed", created_at: ago(95 * MIN) })],
    });
    const out = feed([a], { filter: { limit: 1, project: "shop" } });
    expect(out.events.map((e) => e.id)).toEqual(["a:d:d1"]);
    expect(out.failures.map((e) => e.id)).toEqual(["a:d:d2"]);
  });
});

describe("buildFeed: merging", () => {
  it("merges deployments, runs, alerts and audit entries of every server, newest first", () => {
    const a = server("a", {
      deployments: [deployment({ id: "d1", created_at: ago(30 * MIN) }), deployment({ id: "d2", created_at: ago(5 * MIN) })],
      services: [jobService(run("r1", 10))],
    });
    const b = server("b", { alerts: [alert(20)], audit: [audit(9, 1, { action: "project.save", path: "/v2/projects/shop/config" })] });
    const out = feed([a, b], { dashboard: [dash(1, 2, "login", "password")] });
    expect(out.events.map((e) => e.id)).toEqual(["b:a:9", "dash:1", "a:d:d2", "a:r:shop/nightly:r1", "b:n:" + alert(20).time + ":disk_low::", "a:d:d1"]);
    expect(out.total).toBe(6);
  });
  it("words a deployment and links it and its service", () => {
    const [e] = feed([server("a", { deployments: [deployment({ id: "d7", env: "staging", status: "failed", error: "health check failed\nmore", actor: "token:ci" })] })]).events;
    expect(e).toMatchObject({
      kind: "deployment",
      failed: true,
      summary: "Deploy of shop/web@staging failed",
      note: "health check failed",
      actor: "token:ci",
      project: "shop",
      service: "web",
      href: "/deployments/d7",
      subject: { label: "shop/web@staging", href: "/projects/shop/services/web?env=staging" },
    });
  });
  it("does not list the request that created a deployment, but lists a refused one", () => {
    const out = feed([server("a", { deployments: [deployment()], audit: [audit(1, 10), audit(2, 5, { status: 409 })] })]);
    expect(out.events.filter((e) => e.id.includes(":a:")).map((e) => e.id)).toEqual(["a:a:2"]);
  });
  it("gives the actor of a request to the run it started, once", () => {
    const out = feed([server("a", { services: [jobService(run("r1", 10, { trigger: "manual" }))], audit: [audit(1, 10, { action: "job.run", path: "/v2/services/shop/nightly@production/runs", actor: "token:ci" })] })]);
    expect(out.events).toHaveLength(1);
    expect(out.events[0]).toMatchObject({ kind: "job", actor: "token:ci" });
  });
  it("names the dashboard's own actor, and leaves out what is not for the feed", () => {
    const out = feed([], { dashboard: [dash(1, 5, "login"), dash(2, 5, "logout"), dash(3, 5, "api_token_created", "ci", { actor: "token:admin" })] });
    expect(out.events.map((e) => [e.id, e.actor])).toEqual([["dash:1", "dashboard"], ["dash:3", "token:admin"]]);
  });
  it("shows an alert with how its delivery ended", () => {
    const [e] = feed([server("a", { alerts: [alert(5, { status: "partial", failed_channels: ["telegram/ops"] })] })]).events;
    expect(e).toMatchObject({ kind: "alert", failed: true, note: "Failed on telegram/ops", severity: "warning" });
    expect(deliveryView("delivered")).toMatchObject({ failed: false });
    expect(deliveryView("failed")).toMatchObject({ failed: true });
  });
});

describe("buildFeed: servers that do not answer", () => {
  it("names them instead of dropping them, and adds nothing of theirs", () => {
    const out = feed([server("a", { deployments: [deployment()] }), server("b", { unreachable: "connection refused" })]);
    expect(out.unanswered).toEqual([{ id: "b", name: "srv-b", reason: "connection refused" }]);
    expect(out.events).toHaveLength(1);
  });
  it("names only the chosen server when one is filtered, and reports a missing source", () => {
    const servers = [server("a", { gaps: [{ source: "audit log", reason: "timeout" }] }), server("b", { unreachable: "down" })];
    expect(feed(servers, { filter: { server: "a" } }).unanswered).toEqual([]);
    expect(feed(servers, { filter: { server: "a" } }).gaps).toEqual([{ server: { id: "a", name: "srv-a" }, source: "audit log", reason: "timeout" }]);
  });
});

describe("buildFeed: filters", () => {
  const servers = [
    server("a", {
      deployments: [deployment({ id: "d1", created_at: ago(5 * MIN) }), deployment({ id: "d2", project: "blog", service: "site", status: "failed", created_at: ago(6 * MIN), actor: "token:ci" })],
      services: [jobService(run("r1", 7))],
    }),
    server("b", { deployments: [deployment({ id: "d3", created_at: ago(8 * MIN) })] }),
  ];
  it("by project, service, server, actor, kind and failed", () => {
    expect(feed(servers, { filter: { project: "blog" } }).events.map((e) => e.id)).toEqual(["a:d:d2"]);
    expect(feed(servers, { filter: { service: "nightly" } }).events.map((e) => e.id)).toEqual(["a:r:shop/nightly:r1"]);
    expect(feed(servers, { filter: { server: "b" } }).events.map((e) => e.id)).toEqual(["b:d:d3"]);
    expect(feed(servers, { filter: { actor: "token:ci" } }).events.map((e) => e.id)).toEqual(["a:d:d2"]);
    expect(feed(servers, { filter: { kind: "job" } }).events.map((e) => e.id)).toEqual(["a:r:shop/nightly:r1"]);
    expect(feed(servers, { filter: { failed: true } }).events.map((e) => e.id)).toEqual(["a:d:d2"]);
  });
  it("leaves the dashboard's own events out when a server or project is chosen", () => {
    expect(feed(servers, { dashboard: [dash(1, 1, "login")], filter: { project: "shop" } }).events.some((e) => e.id === "dash:1")).toBe(false);
  });
  it("by window, and offers what the window holds", () => {
    const old = server("c", { deployments: [deployment({ id: "d9", created_at: ago(3 * 60 * MIN) })] });
    expect(feed([old], { filter: { window: "1h" } }).events).toEqual([]);
    expect(feed([old], { filter: { window: "24h" } }).events).toHaveLength(1);
    expect(feed(servers).options).toMatchObject({ projects: ["blog", "shop"], services: ["nightly", "site", "web"], actors: ["token:ci"] });
  });
  it("pages, capped at MAX_ROWS", () => {
    const many = server("a", { deployments: Array.from({ length: 250 }, (_, i) => deployment({ id: `d${i}`, created_at: ago((i + 1) * MIN) })) });
    expect(feed([many]).events).toHaveLength(PAGE_SIZE);
    expect(feed([many]).more).toBe(true);
    const all = feed([many], { filter: { limit: MAX_ROWS } });
    expect(all.events).toHaveLength(MAX_ROWS);
    expect(all).toMatchObject({ more: false, capped: true, total: 250 });
  });
});

describe("the filter in the URL", () => {
  it("reads what is recognised and falls back to the default for the rest", () => {
    expect(parseFilter({ kind: "job", window: "1h", project: "shop", failed: "1", limit: "80" })).toEqual({ kind: "job", window: "1h", project: "shop", failed: true, limit: 80, server: undefined, service: undefined, actor: undefined });
    expect(parseFilter({ kind: "nope", window: "1y", limit: "-3" })).toMatchObject({ kind: undefined, window: "7d", limit: PAGE_SIZE });
    expect(parseFilter({ limit: "9999" }).limit).toBe(MAX_ROWS);
  });
  it("writes it back without the defaults, and starts again at the first page when a filter changes", () => {
    const f = parseFilter({ project: "shop", limit: "80" });
    expect(filterHref(f, { limit: 120 })).toBe("/activity?project=shop&limit=120");
    expect(filterHref(f, { kind: "job" })).toBe("/activity?kind=job&project=shop");
    expect(filterHref(parseFilter({}))).toBe("/activity");
    expect(filterHref(f, { window: "24h", actor: "token:ci" })).toBe("/activity?project=shop&actor=token%3Aci&window=24h");
  });
});
