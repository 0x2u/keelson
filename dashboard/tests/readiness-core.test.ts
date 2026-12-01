import { describe, expect, it } from "vitest";
import { dashboardBackupItem, dashboardReadiness, secondFactorItem, STALE_AFTER_DAYS } from "@/lib/readiness-core";
import { NOW } from "./fixtures";

const DAY = 86_400_000;

describe("the second factor item", () => {
  it("is to do while a password is all there is, and points to the security page", () => {
    const item = secondFactorItem(false, 0);
    expect(item.state).toBe("todo");
    expect(item.action).toEqual({ label: "Add a second factor", href: "/settings/security" });
  });

  it("passes with an authenticator app or a passkey, and says which", () => {
    expect(secondFactorItem(true, 0)).toMatchObject({ state: "ok", detail: "2FA on: an authenticator app" });
    expect(secondFactorItem(false, 2).detail).toBe("2FA on: 2 passkeys");
  });
});

describe("the dashboard backup item", () => {
  it("is to do when no copy was ever downloaded", () => {
    expect(dashboardBackupItem(null, NOW)).toMatchObject({ state: "todo", action: { href: "/settings/backup" } });
    expect(dashboardBackupItem(null, NOW).since).toBeUndefined();
  });

  it("passes with a fresh copy and warns once it is older than the threshold", () => {
    const fresh = dashboardBackupItem(NOW - 2 * DAY, NOW);
    expect(fresh.state).toBe("ok");
    expect(fresh.since).toBe(new Date(NOW - 2 * DAY).toISOString());
    const stale = dashboardBackupItem(NOW - (STALE_AFTER_DAYS.dashboardBackup + 1) * DAY, NOW);
    expect(stale.state).toBe("warning");
    expect(stale.detail).toContain("servers and tokens added since are not in it");
  });
});

describe("dashboardReadiness", () => {
  it("lists the two items in order", () => {
    expect(dashboardReadiness({ totp: true, passkeys: 0, lastBackupAt: null }, NOW).map((i) => i.check)).toEqual(["second-factor", "dashboard-backup"]);
  });
});
