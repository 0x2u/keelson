import { spanText } from "@/lib/attention-core";
import { securityStatus } from "@/lib/settings-core";

// What the dashboard itself is missing before it can be trusted: a second factor on its sign-in and a recent copy of its own
// state. What a server can prove (a backup key that opens, a restore that worked, an alert that arrived) is Home's one line
// (lib/trust-core) and the database's own page; neither is an incident, so none of this is part of the attention model.

export type ReadinessState = "ok" | "warning" | "todo";

export interface ReadinessItem {
  /** Stable across refreshes. */
  id: string;
  check: "second-factor" | "dashboard-backup";
  state: ReadinessState;
  /** What is checked: the same words in every place. */
  title: string;
  /** Where it stands, and why. */
  detail: string;
  /** When it was last done (ISO), when there is such a time. */
  since?: string;
  /** The page that fixes it. */
  action: { label: string; href: string };
}

const DAY_MS = 86_400_000;

/** How long a copy of the dashboard's own state stays fresh: its credentials change whenever a server is added. */
export const STALE_AFTER_DAYS = { dashboardBackup: 30 } as const;

export interface DashboardReadinessInput {
  totp: boolean;
  passkeys: number;
  /** When a copy of the dashboard's state was last downloaded (ms), or null when none ever was. */
  lastBackupAt: number | null;
}

/** The second factor of the dashboard: an authenticator app or a passkey. */
export function secondFactorItem(totp: boolean, passkeys: number): ReadinessItem {
  const on = totp || passkeys > 0;
  return {
    id: "dashboard:second-factor",
    check: "second-factor",
    state: on ? "ok" : "todo",
    title: "Second factor on the dashboard",
    detail: on ? securityStatus(totp, passkeys).label : "Only a password protects this dashboard, and it can deploy to and read logs from every server.",
    action: { label: on ? "Open security" : "Add a second factor", href: "/settings/security" },
  };
}

/** A copy of the dashboard's own state: never made, made but older than `STALE_AFTER_DAYS.dashboardBackup`, or fresh. */
export function dashboardBackupItem(lastBackupAt: number | null, now: number): ReadinessItem {
  const base = { id: "dashboard:dashboard-backup", check: "dashboard-backup", title: "Dashboard's own state backed up" } as const;
  if (lastBackupAt === null) {
    return {
      ...base,
      state: "todo",
      detail: "No copy of the dashboard's state has been downloaded: its servers, tokens and settings live in one file on one machine.",
      action: { label: "Download a copy", href: "/settings/backup" },
    };
  }
  const since = new Date(lastBackupAt).toISOString();
  const stale = now - lastBackupAt > STALE_AFTER_DAYS.dashboardBackup * DAY_MS;
  const ago = `${spanText(now - lastBackupAt)} ago`;
  return {
    ...base,
    state: stale ? "warning" : "ok",
    detail: stale ? `The last copy was downloaded ${ago}: servers and tokens added since are not in it.` : `The last copy was downloaded ${ago}.`,
    since,
    action: { label: stale ? "Download a copy" : "Open backup", href: "/settings/backup" },
  };
}

/** The dashboard's own items: the second factor, and a copy of its state. */
export function dashboardReadiness(input: DashboardReadinessInput, now: number): ReadinessItem[] {
  return [secondFactorItem(input.totp, input.passkeys), dashboardBackupItem(input.lastBackupAt, now)];
}
