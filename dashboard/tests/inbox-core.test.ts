import { describe, expect, it } from "vitest";
import {
  NO_SETUP,
  bellLabel,
  countText,
  groupInbox,
  inboxItems,
  inboxView,
  liveIndicator,
  relativeTime,
  reconcile,
  toastsFor,
  type Episode,
  type InboxItem,
  type InboxState,
} from "@/lib/inbox-core";
import { HOUR, MIN, NOW, ago, deployment, project, service, snapshot } from "./fixtures";

const DAY = 24 * HOUR;
const none: ReadonlySet<string> = new Set();
const state = (over: Partial<InboxState> = {}): InboxState => ({ seenAt: NOW - HOUR, read: none, dismissed: none, ...over });
const items = (over: { snapshots?: ReturnType<typeof snapshot>[]; episodes?: Episode[]; setup?: typeof NO_SETUP; now?: number } = {}) =>
  inboxItems({ snapshots: over.snapshots ?? [snapshot()], episodes: over.episodes ?? [], restores: [], setup: over.setup ?? NO_SETUP, now: over.now ?? NOW });
const withService = (svc: Parameters<typeof service>[0], extra: Partial<ReturnType<typeof snapshot>> = {}) => snapshot({ projects: [project({ services: [service(svc)] })], ...extra });

describe("deployments", () => {
  it("makes a notification of a failed deployment, with its cause and a link to it, and none of a successful one", () => {
    const failed = deployment({ id: "d9", service: "worker", version: "v9", status: "failed", error: "the health check failed\nmore", finished_at: ago(2 * MIN) });
    const ok = deployment({ id: "d10", status: "succeeded", finished_at: ago(MIN) });
    const out = items({ snapshots: [snapshot({ deployments: [failed, ok], projects: [] })] });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      id: "deployment:s1:d9:failed",
      kind: "deployment_failed",
      severity: "critical",
      title: "shop/worker v9 failed to deploy",
      detail: "the health check failed",
      href: "/deployments/d9",
      at: NOW - 2 * MIN,
      notable: true,
      resolved: false,
    });
  });

  it("tells a rollback that worked from one that did not, and words the other kinds of deployment", () => {
    const rolled = deployment({ id: "a", status: "rolled_back", finished_at: ago(MIN) });
    const lost = deployment({ id: "b", status: "rollback_failed", finished_at: ago(2 * MIN) });
    const promo = deployment({ id: "c", trigger: "promotion", status: "failed", finished_at: ago(3 * MIN) });
    const [x, y, z] = items({ snapshots: [snapshot({ deployments: [rolled, lost, promo], projects: [] })] });
    expect(x).toMatchObject({ kind: "deployment_rolled_back", severity: "warning", title: "shop/web v2 was rolled back" });
    expect(y).toMatchObject({ kind: "deployment_rollback_failed", severity: "critical", title: "shop/web v2 failed and could not be rolled back" });
    expect(z.title).toBe("Promotion of shop/web v2 failed");
  });

  it("lists a deployment once however many places the snapshot holds it, and forgets it after a week", () => {
    const failed = deployment({ id: "d9", status: "failed", finished_at: ago(MIN) });
    const out = items({ snapshots: [withService({ last_deployment: failed }, { deployments: [failed] })] });
    expect(out.filter((i) => i.kind === "deployment_failed")).toHaveLength(1);
    const old = deployment({ id: "old", status: "failed", finished_at: ago(8 * DAY) });
    expect(items({ snapshots: [snapshot({ deployments: [old], projects: [] })] })).toEqual([]);
  });

  it("flags a deployment that waits for approval", () => {
    const waiting = deployment({ id: "w", status: "pending", waiting_for: "approval", created_at: ago(MIN) });
    expect(items({ snapshots: [snapshot({ deployments: [waiting], projects: [] })] })[0]).toMatchObject({ id: "approval:s1:w", kind: "deployment_approval", title: "shop/web v2 waits for approval", notable: true });
    const queued = deployment({ id: "q", status: "pending", created_at: ago(MIN) });
    expect(items({ snapshots: [snapshot({ deployments: [queued], projects: [] })] })).toEqual([]);
  });
});

describe("backups", () => {
  it("notices a backup that failed", () => {
    const run = { id: "r1", project: "shop", service: "db", env: "production", trigger: "schedule", status: "failed", detail: "disk full", started_at: ago(5 * MIN), finished_at: ago(4 * MIN) } as never;
    const db = service({ service: "db", database: { engine: "postgres", managed: true, has_password: true, backups: { keep: 7, keep_days: 7, paused: false, destinations: [], recipients: 0, last_run: run } } });
    const [item] = items({ snapshots: [snapshot({ projects: [project({ services: [db] })] })] });
    expect(item).toMatchObject({ kind: "backup_failed", severity: "critical", title: "Backup of shop/db failed", detail: "disk full", notable: false });
  });
});

describe("episodes: what lasts", () => {
  const down = withService({ state: "down", state_reason: "the health check fails" });

  it("begins one when a service goes down, at the time the agent gives when the dashboard did not see it, and at now when it did", () => {
    const unseen = reconcile([], [withService({ state: "down", updated_at: ago(10 * MIN), last_deployment: undefined })], NOW, new Set());
    expect(unseen.begin).toHaveLength(1);
    expect(unseen.begin[0]).toMatchObject({ key: "service:s1:shop/web", state: "down", at: NOW - 10 * MIN, resolvedAt: null });
    const watched = reconcile([], [down], NOW, new Set(["s1"]));
    expect(watched.begin[0]).toMatchObject({ at: NOW, detail: "the health check fails", id: `service:s1:shop/web:down:${NOW}` });
  });

  it("does not begin it again while it lasts, and ends it when the service is up", () => {
    const [episode] = reconcile([], [down], NOW, new Set(["s1"])).begin;
    expect(reconcile([episode], [down], NOW + MIN, new Set(["s1"]))).toEqual({ begin: [], end: [] });
    expect(reconcile([episode], [snapshot()], NOW + 2 * MIN, new Set(["s1"]))).toEqual({ begin: [], end: [{ id: episode.id, at: NOW + 2 * MIN }] });
  });

  it("ends a down episode and begins a degraded one when the state changes", () => {
    const [episode] = reconcile([], [down], NOW, new Set(["s1"])).begin;
    const out = reconcile([episode], [withService({ state: "degraded" })], NOW + MIN, new Set(["s1"]));
    expect(out.end).toHaveLength(1);
    expect(out.begin[0]).toMatchObject({ state: "degraded" });
  });

  it("leaves what a server ran as it was while the server does not answer, and records the silence once", () => {
    const [episode] = reconcile([], [down], NOW, new Set(["s1"])).begin;
    const silent = snapshot({ reach: "down", error: "connection refused", lastSeen: NOW - MIN, projects: [] });
    const out = reconcile([episode], [silent], NOW + MIN, new Set(["s1"]));
    expect(out.end).toEqual([]);
    expect(out.begin[0]).toMatchObject({ kind: "agent", key: "agent:s1", state: "unreachable", detail: "connection refused" });
    const again = reconcile([episode, ...out.begin], [silent], NOW + 2 * MIN, new Set(["s1"]));
    expect(again).toEqual({ begin: [], end: [] });
    const back = reconcile([episode, ...out.begin], [snapshot()], NOW + 3 * MIN, new Set(["s1"]));
    expect(back.end.map((e) => e.id).sort()).toEqual([episode.id, out.begin[0].id].sort());
  });

  it("raises nothing for a server still loading, a service stopped on purpose or a machine that only builds", () => {
    expect(reconcile([], [snapshot({ reach: "loading" })], NOW, new Set())).toEqual({ begin: [], end: [] });
    expect(reconcile([], [withService({ state: "down", enabled: false })], NOW, new Set())).toEqual({ begin: [], end: [] });
    expect(reconcile([], [snapshot({ reach: "down", server: { id: "laptop", name: "laptop", url: "", transport: "relay", serves: false, canDeploy: false } })], NOW, new Set())).toEqual({ begin: [], end: [] });
  });

  it("is one item for a service that is down, which turns resolved and quiet when it recovers", () => {
    const [episode] = reconcile([], [down], NOW - 10 * MIN, new Set(["s1"])).begin;
    const open = items({ episodes: [episode] });
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ kind: "service_down", severity: "critical", title: "shop/web is down", detail: "the health check fails", resolved: false, notable: true, href: "/projects/shop/services/web?env=production" });
    const closed = items({ episodes: [{ ...episode, resolvedAt: NOW }] });
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({ id: open[0].id, title: "shop/web is back up", resolved: true, resolvedAt: NOW });
  });

  it("shows a failed deployment and the outage it caused as one item, whose cause line says what became of the service", () => {
    const failed = deployment({ id: "d9", status: "failed", error: "the build failed: exit 1", finished_at: ago(MIN) });
    const [episode] = reconcile([], [down], NOW - MIN, new Set(["s1"])).begin;
    const out = items({ snapshots: [snapshot({ deployments: [failed], projects: [] })], episodes: [episode] });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ id: "deployment:s1:d9:failed", detail: "the build failed: exit 1. shop/web is down." });
  });

  it("keeps the outage alone when no deployment failed nearby, and shows it as back up once it ends", () => {
    const failed = deployment({ id: "d9", status: "failed", error: "boom", finished_at: ago(30 * MIN) });
    const [episode] = reconcile([], [down], NOW - MIN, new Set(["s1"])).begin;
    const apart = items({ snapshots: [snapshot({ deployments: [failed], projects: [] })], episodes: [episode] });
    expect(apart.map((i) => i.kind)).toEqual(["service_down", "deployment_failed"]);
    const near = deployment({ id: "d8", status: "failed", error: "boom", finished_at: ago(MIN) });
    const closed = items({ snapshots: [snapshot({ deployments: [near], projects: [] })], episodes: [{ ...episode, resolvedAt: NOW }] });
    expect(closed.map((i) => [i.kind, i.resolved])).toEqual([["deployment_failed", false], ["service_down", true]]);
    expect(closed.find((i) => i.resolved)?.title).toBe("shop/web is back up");
  });

  it("makes items of an unreachable agent and a proxy that drifted, and words their ends", () => {
    const agent: Episode = { id: "agent:s1:1", key: "agent:s1", kind: "agent", serverId: "s1", serverName: "vps-1", subject: "", state: "unreachable", detail: "timeout", at: NOW - MIN, resolvedAt: null };
    const proxy: Episode = { id: "proxy:s1:1", key: "proxy:s1", kind: "proxy", serverId: "s1", serverName: "vps-1", subject: "", state: "drift", detail: "differs", at: NOW - 2 * MIN, resolvedAt: null };
    const [a, p] = items({ episodes: [agent, proxy] });
    expect(a).toMatchObject({ kind: "agent_unreachable", title: "vps-1 is unreachable", href: "/servers/s1", notable: false });
    expect(p).toMatchObject({ kind: "proxy_drift", href: "/servers/s1/proxy" });
    expect(items({ episodes: [{ ...agent, resolvedAt: NOW }] })[0]).toMatchObject({ title: "vps-1 is reachable again", resolved: true });
  });

  it("drops an episode a week after it ended", () => {
    const old: Episode = { id: "x", key: "agent:s1", kind: "agent", serverId: "s1", serverName: "vps-1", subject: "", state: "unreachable", detail: "", at: NOW - 20 * DAY, resolvedAt: NOW - 8 * DAY };
    expect(items({ episodes: [old] })).toEqual([]);
  });
});

describe("standing suggestions", () => {
  const setup = { secondFactorOff: true, alertsUntested: ["vps-1"], noBackup: [{ name: "shop/db", ref: { project: "shop", service: "db", env: "production" } }], backupsHere: [{ server: { id: "s1", name: "vps-1" }, databases: 2 }], update: { tag: "v1.2.0" } };

  it("are listed after the events, never unread, and gone once dismissed", () => {
    const failed = deployment({ id: "d9", status: "failed", finished_at: ago(MIN) });
    const out = items({ snapshots: [snapshot({ deployments: [failed], projects: [] })], setup });
    expect(out.map((i) => i.id)).toEqual(["deployment:s1:d9:failed", "setup:second-factor", "setup:alerts-untested", "setup:no-backup", "setup:backups-here:s1", "setup:update:v1.2.0"]);
    const view = inboxView(out, state({ dismissed: new Set(["setup:second-factor"]) }), NOW);
    expect(view.items.map((i) => i.id)).not.toContain("setup:second-factor");
    expect(view.items.filter((i) => i.setup).every((i) => !i.unread)).toBe(true);
    expect(view.unread).toBe(1);
  });
});

describe("the read model", () => {
  const at = (id: string, ms: number, over: Partial<InboxItem> = {}): InboxItem => ({ id, kind: "deployment_failed", severity: "warning", title: id, at: ms, href: "/", resolved: false, setup: false, notable: true, ...over });

  it("counts what is newer than the cursor and not read one by one, and lights the red dot only for a critical one", () => {
    const list = [at("new-warning", NOW - MIN), at("old", NOW - 2 * HOUR), at("read", NOW - 2 * MIN)];
    const view = inboxView(list, state({ read: new Set(["read"]) }), NOW);
    expect(view.items.map((i) => [i.id, i.unread])).toEqual([["new-warning", true], ["old", false], ["read", false]]);
    expect(view.unread).toBe(1);
    expect(view.critical).toBe(false);
    expect(inboxView([at("c", NOW - MIN, { severity: "critical" })], state(), NOW).critical).toBe(true);
    expect(inboxView([at("c", NOW - MIN, { severity: "critical", resolved: true })], state(), NOW)).toMatchObject({ unread: 0, critical: false });
  });

  it("groups New and Earlier", () => {
    const view = inboxView([at("a", NOW - MIN), at("b", NOW - 3 * HOUR)], state(), NOW);
    const { fresh, earlier } = groupInbox(view.items);
    expect([fresh.map((i) => i.id), earlier.map((i) => i.id)]).toEqual([["a"], ["b"]]);
  });

  it("words the bell for a screen reader, and caps the count", () => {
    expect(bellLabel(0)).toBe("Notifications");
    expect(bellLabel(3)).toBe("Notifications, 3 unread");
    expect(countText(4)).toBe("4");
    expect(countText(12)).toBe("9+");
  });
});

describe("toasts", () => {
  const entry = (id: string, over: Partial<InboxItem> = {}) => inboxView([{ id, kind: "deployment_failed", severity: "critical", title: id, at: NOW - 10_000, href: "/d", resolved: false, setup: false, notable: true, ...over }], state(), NOW).items[0];
  const view = (...ids: ReturnType<typeof entry>[]) => ({ items: ids, unread: ids.length, critical: true, now: NOW });

  it("never on the first load", () => {
    expect(toastsFor(null, view(entry("a")))).toEqual([]);
  });

  it("for a new notable event that arrived since the last answer, once", () => {
    const previous = { ids: new Set(["a"]), now: NOW - 5_000 };
    expect(toastsFor(previous, view(entry("a"), entry("b"))).map((i) => i.id)).toEqual(["b"]);
    expect(toastsFor({ ids: new Set(["a", "b"]), now: NOW }, view(entry("a"), entry("b")))).toEqual([]);
  });

  it("not for an old event that only now shows up, a quiet kind, a resolved item or one already read", () => {
    const previous = { ids: new Set<string>(), now: NOW - 5_000 };
    expect(toastsFor(previous, view(entry("old", { at: NOW - 2 * HOUR })))).toEqual([]);
    expect(toastsFor(previous, view(entry("backup", { notable: false })))).toEqual([]);
    expect(toastsFor(previous, view(entry("up", { resolved: true })))).toEqual([]);
    expect(toastsFor(previous, inboxView([{ id: "r", kind: "deployment_failed", severity: "critical", title: "r", at: NOW - 1000, href: "/", resolved: false, setup: false, notable: true }], state({ read: new Set(["r"]) }), NOW))).toEqual([]);
  });
});

describe("relative time", () => {
  it("is one unit: seconds, minutes, hours, then days after two", () => {
    expect([0, 12_000, 3 * MIN, 5 * HOUR, 47 * HOUR, 120 * HOUR].map(relativeTime)).toEqual(["just now", "12 s ago", "3 min ago", "5 h ago", "47 h ago", "5 d ago"]);
  });
});

describe("the live indicator", () => {
  it("says Live, Reconnecting… and Stale since a time", () => {
    expect(liveIndicator("live", true, null)).toMatchObject({ label: "Live", tone: "live" });
    expect(liveIndicator("connecting", true, 1)).toMatchObject({ label: "Reconnecting…", tone: "quiet" });
    expect(liveIndicator("connecting", false, null).label).toBe("Connecting…");
    const stale = liveIndicator("down", true, Date.parse("2026-11-20T12:03:00"));
    expect(stale.tone).toBe("stale");
    expect(stale.label).toMatch(/^Stale since \d\d:\d\d$/);
  });
});
