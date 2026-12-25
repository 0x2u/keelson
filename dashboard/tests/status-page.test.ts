import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { Availability, ServiceState } from "@/contract/types";
import { TooltipProvider } from "@/components/ui/overlay";
import { StatusPageView } from "@/components/status/StatusPageView";
import { checkStatusPage, dayTone, daysOf, publicStatus, slugOf, type StatusPage } from "@/lib/status-page-core";

vi.mock("server-only", () => ({}));

const dir = mkdtempSync(path.join(tmpdir(), "keelson-status-"));
process.env.KEELSON_DASHBOARD_DATA_DIR = dir;
const { openDatabase } = await import("@/lib/db");
const { deleteStatusPage, getStatusPage, loadPublicStatus, saveStatusPage } = await import("@/lib/status-pages");
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const NOW = Date.parse("2026-11-20T12:00:00Z");
const incident = (start: string, end: string | null) => ({ start, end, duration_seconds: Math.round(((end ? Date.parse(end) : NOW) - Date.parse(start)) / 1000) });
const month = (over: Partial<Availability> = {}): Availability => ({ from: "2026-10-21T12:00:00Z", to: "2026-11-20T12:00:00Z", since: "2026-10-21T12:00:00Z", covered_seconds: 30 * 86_400, down_seconds: 0, uptime_percent: 100, incidents: [], ...over });
const page = (over: Partial<StatusPage> = {}): StatusPage => ({ slug: "acme", title: "Acme", message: "", components: [{ server: "srv-1", project: "shop", service: "web", env: "production", label: "Website" }], ...over });

describe("the days of a service", () => {
  it("are thirty, today last, and an incident over midnight counts in both days", () => {
    const days = daysOf(month({ incidents: [incident("2026-11-18T23:50:00Z", "2026-11-19T00:20:00Z")] }), NOW);
    expect(days).toHaveLength(30);
    expect(days.at(-1)).toEqual({ date: "2026-11-20", down: 0 });
    expect(days.filter((d) => d.down).map((d) => [d.date, d.down])).toEqual([["2026-11-18", 600], ["2026-11-19", 1200]]);
    expect(days.filter((d) => d.down).map(dayTone)).toEqual(["warning", "danger"]);
  });

  it("are not called good when nobody watched, or when the agent's list of incidents is full", () => {
    expect(daysOf(month({ since: "2026-11-19T06:00:00Z" }), NOW).filter((d) => d.down !== null).map((d) => d.date)).toEqual(["2026-11-19", "2026-11-20"]);
    expect(daysOf(undefined, NOW).every((d) => d.down === null)).toBe(true);
    const full = Array.from({ length: 50 }, (_, i) => incident(new Date(Date.parse("2026-11-20T10:00:00Z") - i * 600_000).toISOString(), new Date(Date.parse("2026-11-20T10:01:00Z") - i * 600_000).toISOString()));
    expect(daysOf(month({ incidents: full }), NOW).filter((d) => d.down !== null).map((d) => d.date)).toEqual(["2026-11-20"]);
  });
});

describe("the verdict", () => {
  const up = { label: "Website", availability: month(), fresh: true };
  const down = { label: "API", availability: month({ incidents: [incident("2026-11-20T11:30:00Z", null)], down_seconds: 1800, uptime_percent: 99.93 }), fresh: true };
  it("is good only when every service answered and is up", () => {
    expect(publicStatus(page(), [up], NOW).overall).toEqual({ tone: "success", label: "Everything works" });
    expect(publicStatus(page(), [up, down], NOW).overall).toEqual({ tone: "danger", label: "One service is down" });
    expect(publicStatus(page(), [down, down], NOW).overall.label).toBe("Everything is down");
    expect(publicStatus(page(), [up, { ...up, fresh: false }], NOW).overall.tone).toBe("warning");
    // Its record still ends with "up": nothing watches a service that was stopped.
    expect(publicStatus(page(), [{ ...up, state: "stopped" }], NOW).overall.label).toBe("Down");
    expect(publicStatus(page(), [{ ...up, state: "stale" }], NOW).overall.tone).toBe("success");
    expect(publicStatus(page(), [up, { label: "New", availability: month({ since: null, uptime_percent: null }), fresh: true }], NOW).overall.tone).toBe("warning");
  });
});

describe("a page as it is written", () => {
  it("is refused with what is wrong", () => {
    expect(checkStatusPage(page({ slug: "../x", title: " " })).problems).toMatchObject({ slug: expect.any(String), title: expect.any(String) });
    expect(checkStatusPage(page({ components: [] })).problems?.components).toMatch(/at least one/);
    expect(checkStatusPage(page({ components: [page().components[0], page().components[0]] })).problems?.components).toMatch(/twice/);
    expect(checkStatusPage(page({ title: " Acme " })).page?.title).toBe("Acme");
    expect(slugOf("Société Générale, API & co")).toBe("societe-generale-api-co");
  });
});

describe("the pages of a dashboard", () => {
  const database = openDatabase(path.join(dir, "pages.db"));
  const options = { database, now: () => NOW };

  it("keeps two pages from sharing an address, and moves one that changes", () => {
    expect(saveStatusPage(page(), null, NOW, database)).toBe(true);
    expect(saveStatusPage(page({ title: "Other" }), null, NOW, database)).toBe(false);
    expect(saveStatusPage(page({ slug: "acme-2" }), "acme", NOW, database)).toBe(true);
    expect([getStatusPage("acme", database), getStatusPage("acme-2", database)?.title]).toEqual([undefined, "Acme"]);
    expect(deleteStatusPage("acme-2", database)).toBe(true);
  });

  it("asks the servers once a minute however many visitors come, and never for an address that does not exist", async () => {
    saveStatusPage(page({ slug: "busy" }), null, NOW, database);
    let now = NOW;
    const ask = vi.fn(async () => ({ state: "live" as const, availability: month() }));
    const visit = () => loadPublicStatus("busy", { ...options, now: () => now, ask });
    await Promise.all(Array.from({ length: 20 }, visit));
    now += 59_000;
    await visit();
    expect(ask).toHaveBeenCalledTimes(1);
    now += 1_000;
    await visit();
    expect(ask).toHaveBeenCalledTimes(2);
    expect(await loadPublicStatus("nope", { ...options, ask })).toBeUndefined();
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it("keeps the past of a server that stops answering, does not call it up, and says nothing of why", async () => {
    saveStatusPage(page({ slug: "gone" }), null, NOW, database);
    let now = NOW;
    let ask = async (): Promise<{ state: ServiceState; availability: Availability }> => ({ state: "live", availability: month() });
    const visit = () => loadPublicStatus("gone", { ...options, now: () => now, ask: () => ask() });
    await visit();
    ask = async () => {
      throw new Error("connect ECONNREFUSED 10.0.0.7:8443");
    };
    now += 60_000;
    const status = await visit();
    expect(status?.components[0]).toMatchObject({ state: "unknown", uptime: "100%" });
    expect(JSON.stringify(status)).not.toMatch(/ECONN|10\.0/);
  });

  it("shows visitors the labels and nothing of what is behind them", async () => {
    saveStatusPage(page({ slug: "leak", message: "<b>Maintenance</b> tonight" }), null, NOW, database);
    const status = await loadPublicStatus("leak", { ...options, ask: async () => ({ state: "live", availability: month({ incidents: [incident("2026-11-18T10:00:00Z", "2026-11-18T10:05:00Z")] }) }) });
    const html = renderToStaticMarkup(createElement(TooltipProvider, null, createElement(StatusPageView, { status: status! })));
    for (const secret of ["srv-1", "shop", "production"]) {
      expect(JSON.stringify(status)).not.toContain(secret);
      expect(html).not.toContain(secret);
    }
    expect(html).toContain("&lt;b&gt;Maintenance");
    expect(html).toContain("Website");
  });
});
