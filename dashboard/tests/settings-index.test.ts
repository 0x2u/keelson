import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ConfigDocument, Retention } from "@/contract/types";
import { dashboardBackupItem } from "@/lib/readiness-core";
import { backupStatus, capabilitiesStatus, cloudflareStatus, githubStatus, notificationState, retentionStatus, accountsStatus, securityStatus, settingsCards, tokensStatus, type SettingsInput } from "@/lib/settings-core";

const { SettingsIndex } = await import("@/components/settings/SettingsIndex");

const NOW = Date.parse("2026-11-02T12:00:00Z");
const backupItem = (lastBackupAt: number | null) => dashboardBackupItem(lastBackupAt, NOW);
const DAY = 86_400;
const retention = (over: Partial<Retention> = {}): Retention => ({ deployments: 200, logs_seconds: 30 * DAY, artifacts_seconds: 14 * DAY, stats_seconds: DAY, ...over });
const input = (over: Partial<SettingsInput> = {}): SettingsInput => ({ accounts: [{ admin: true, secondFactor: true }], totp: true, passkeys: 2, tokens: ["active", "active", "expired", "revoked"], githubApp: { label: "keelson-acme" }, githubAccount: null, cloudflare: { expiresOn: "2027-01-01T00:00:00Z" }, backup: backupItem(NOW - 3 * 86_400_000), statusPages: 1,
  retentions: [retention()], capabilities: { active: 30, planned: 12 }, now: NOW, ...over });

const doc = (content: string, over: Partial<ConfigDocument> = {}): ConfigDocument => ({ content, hash: "h", applied_hash: "h", modified_at: "", issues: [], ...over });

describe("the one-line status of each settings section", () => {
  it("says what protects the dashboard", () => {
    expect(securityStatus(true, 2)).toEqual({ tone: "success", label: "2FA on: an authenticator app and 2 passkeys" });
    expect(securityStatus(false, 1).label).toBe("2FA on: 1 passkey");
    expect(securityStatus(true, 0).label).toBe("2FA on: an authenticator app");
    expect(securityStatus(false, 0)).toMatchObject({ tone: "warning", label: expect.stringContaining("2FA off") });
  });

  it("says whether a copy of the dashboard exists and whether it is out of date", () => {
    expect(backupStatus(backupItem(null), NOW)).toEqual({ tone: "warning", label: "No copy yet" });
    expect(backupStatus(backupItem(NOW - 3 * 86_400_000), NOW)).toEqual({ tone: "success", label: "Last copy made 3 d ago" });
    expect(backupStatus(backupItem(NOW - 40 * 86_400_000), NOW)).toEqual({ tone: "warning", label: "Last copy made 40 d ago: it is out of date" });
  });

  it("counts the accounts, and warns of an admin whose password is all there is", () => {
    const [safe, bare] = [{ admin: true, secondFactor: true }, { admin: true, secondFactor: false }];
    expect(accountsStatus([bare])).toEqual({ tone: "muted", label: "Only the owner's account" });
    expect(accountsStatus([safe, { admin: false, secondFactor: false }])).toEqual({ tone: "success", label: "2 accounts" });
    expect(accountsStatus([safe, bare])).toEqual({ tone: "warning", label: "2 accounts: an admin has no second factor" });
  });

  it("counts the tokens that work, apart from expired and revoked ones", () => {
    expect(tokensStatus(["active", "active", "expired", "revoked"])).toEqual({ tone: "success", label: "2 active tokens, 1 expired" });
    expect(tokensStatus(["active"]).label).toBe("1 active token");
    expect(tokensStatus(["expired"]).label).toBe("No active token (1 expired)");
    expect(tokensStatus([])).toEqual({ tone: "muted", label: "No API token" });
  });

  it("says whether GitHub is connected, as an App or as a personal token", () => {
    expect(githubStatus({ label: "keelson-acme" }, null).label).toBe("Connected: GitHub App keelson-acme");
    expect(githubStatus(null, "octo").label).toBe("Connected as octo (personal token)");
    expect(githubStatus(null, null)).toEqual({ tone: "muted", label: "Not connected" });
  });

  it("says whether Cloudflare is connected, with the token's expiry when known", () => {
    expect(cloudflareStatus({ expiresOn: "2027-01-01T00:00:00Z" }).label).toBe("Connected, token expires 2027-01-01");
    expect(cloudflareStatus({ expiresOn: null }).label).toBe("Connected");
    expect(cloudflareStatus(null)).toEqual({ tone: "muted", label: "Not connected" });
  });

  it("says what the servers keep: one span, or the range when they differ", () => {
    expect(retentionStatus([])).toEqual({ tone: "muted", label: "No server reports what it keeps" });
    expect(retentionStatus([retention(), retention()])).toEqual({ tone: "success", label: "Logs kept 30 days" });
    expect(retentionStatus([retention(), retention({ logs_seconds: 7 * DAY })]).label).toBe("Logs kept from 7 days to 30 days, by server");
  });

  it("says how much of the registry is active, or that no server answers", () => {
    expect(capabilitiesStatus({ active: 30, planned: 12 })).toEqual({ tone: "success", label: "30 active, 12 planned" });
    expect(capabilitiesStatus(null)).toEqual({ tone: "muted", label: "No server answers yet" });
  });

  it("orders the cards, links GitHub and Cloudflare to the connections and adds Retention and Capabilities", () => {
    const cards = settingsCards(input());
    expect(cards.map((c) => [c.id, c.href])).toEqual([
      ["security", "/settings/security"],
      ["accounts", "/settings/accounts"],
      ["backup", "/settings/backup"],
      ["api-tokens", "/settings/api-tokens"],
      ["github", "/settings/connections"],
      ["cloudflare", "/settings/connections"],
      ["status-pages", "/settings/status-pages"],
      ["retention", "/settings/retention"],
      ["capabilities", "/settings/capabilities"],
    ]);
  });
});

describe("a server's notifications", () => {
  it("derives the channels from the server's file", () => {
    expect(notificationState({ data: doc("notifications:\n  channels: [telegram/ops, webhook/pager]\n") })).toEqual({ kind: "configured", channels: ["telegram/ops", "webhook/pager"] });
    expect(notificationState({ data: doc("name: alpha\n") })).toEqual({ kind: "none" });
    expect(notificationState({ data: doc("notifications:\n  events: [service.down]\n") })).toEqual({ kind: "none" });
  });

  it("says it can't tell when the file could not be read or is not in force", () => {
    expect(notificationState({ error: "connect ECONNREFUSED" })).toEqual({ kind: "unknown", reason: "connect ECONNREFUSED" });
    expect(notificationState({ data: doc("name: alpha\n", { error: "yaml: bad" }) })).toMatchObject({ kind: "unknown" });
  });
});

const render = (over: Partial<SettingsInput> = {}, notifications: Parameters<typeof SettingsIndex>[0]["notifications"] = [], about: Parameters<typeof SettingsIndex>[0]["about"] = { version: "v0.1.0", agent: "v0.1.0", releaseNotes: "https://github.com/0x2u/keelson/releases/tag/v0.1.0" }) =>
  renderToStaticMarkup(createElement(SettingsIndex, { cards: settingsCards(input(over)), notifications, about }));

describe("the settings index", () => {
  it("links every section and says where each stands when all is set up", () => {
    const html = render({}, [{ id: "s1", name: "alpha", state: { kind: "configured", channels: ["telegram/ops"] } }]);
    for (const href of ["/settings/security", "/settings/api-tokens", "/settings/connections", "/settings/retention", "/settings/capabilities"]) expect(html).toContain(`href="${href}"`);
    expect(html).toContain("2FA on: an authenticator app and 2 passkeys");
    expect(html).toContain("2 active tokens, 1 expired");
    expect(html).toContain("Connected: GitHub App keelson-acme");
    expect(html).toContain("Connected, token expires 2027-01-01");
    expect(html).toContain('href="/settings/notifications"');
    expect(html).toContain("telegram/ops");
    expect(html).toContain("Logs kept 30 days");
    expect(html).toContain("30 active, 12 planned");
  });

  it("warns when the dashboard has no second factor and nothing is connected", () => {
    const html = render({ totp: false, passkeys: 0, tokens: [], githubApp: null, cloudflare: null });
    expect(html).toContain("2FA off");
    expect(html).toContain("No API token");
    expect(html.match(/Not connected/g)).toHaveLength(2);
  });

  it("says it can't tell for a server whose configuration could not be read, instead of 'not configured'", () => {
    const html = render({}, [
      { id: "s1", name: "alpha", state: { kind: "none" } },
      { id: "s2", name: "beta", state: { kind: "unknown", reason: "connect ECONNREFUSED" } },
    ]);
    expect(html).toContain("No channel yet");
    expect(html).toContain("Can&#x27;t tell: connect ECONNREFUSED");
    expect(html.match(/data-server=/g)).toHaveLength(2);
  });

  it("says which Keelson this is and what agent it carries, with the release notes only for a published tag", () => {
    const html = render();
    expect(html).toContain('data-testid="about"');
    expect(html).toContain("v0.1.0");
    expect(html).toContain('href="https://github.com/0x2u/keelson/releases/tag/v0.1.0"');
    const between = render({}, [], { version: "v0.1.0-4-gabc1234", agent: "v0.1.0-4-gabc1234", releaseNotes: null });
    expect(between).toContain("v0.1.0-4-gabc1234");
    expect(between).not.toContain("Release notes");
    expect(render({}, [], { version: "dev", agent: null, releaseNotes: null })).toContain("none");
  });

  it("makes each section a link and puts its warning in words beside the dot", () => {
    const html = render({ totp: false, passkeys: 0 });
    expect(html).toMatch(/<li[^>]*data-card="security"[\s\S]*?href="\/settings\/security"[\s\S]*?2FA off: a password is all that protects this dashboard/);
  });

  it("explains the empty case of no server yet", () => {
    const html = render();
    expect(html).toContain('data-testid="notifications-empty"');
    expect(html).toContain('href="/servers/new"');
  });
});
