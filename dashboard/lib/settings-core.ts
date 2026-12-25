import type { ConfigDocument, Retention } from "@/contract/types";
import type { TokenStatus } from "@/lib/api-tokens-core";
import type { Loaded } from "@/lib/data";
import { spanText } from "@/lib/attention-core";
import { readNotifications } from "@/lib/notifications-read";
import { spanLabel } from "@/lib/retention-core";
import type { ReadinessItem } from "@/lib/readiness-core";
import type { Tone } from "@/lib/status-core";

// What the Settings index says about each section in one line: is it set up, and how. Pure: the page reads the stores and
// the agents, this words it.

export interface SettingsStatus {
  tone: Tone;
  label: string;
}

export interface SettingsCard {
  id: "security" | "accounts" | "backup" | "api-tokens" | "github" | "cloudflare" | "status-pages" | "retention" | "capabilities";
  title: string;
  href: string;
  description: string;
  status: SettingsStatus;
}

export interface SettingsInput {
  /** The accounts that can sign in. */
  accounts: { admin: boolean; secondFactor: boolean }[];
  totp: boolean;
  passkeys: number;
  tokens: TokenStatus[];
  /** The GitHub App, when one is connected (by its name, or its slug, or its id). */
  githubApp: { label: string } | null;
  /** The personal token's GitHub account, when one is connected. */
  githubAccount: string | null;
  cloudflare: { expiresOn: string | null } | null;
  /** The readiness item of the dashboard's own backup (see lib/readiness-core): the settings card says what the checklist says. */
  backup: ReadinessItem;
  /** How many status pages are public. */
  statusPages: number;
  /** The retention each server reports (System.storage), for servers that answered. */
  retentions: Retention[];
  /** How many entries of the capabilities registry are active and planned; null when no server answered it. */
  capabilities: { active: number; planned: number } | null;
  now: number;
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** "2FA on: an authenticator app and 2 passkeys", or the warning that a password is all there is. */
export function securityStatus(totp: boolean, passkeys: number): SettingsStatus {
  if (!totp && passkeys === 0) return { tone: "warning", label: "2FA off: a password is all that protects this dashboard" };
  const parts = [totp ? "an authenticator app" : null, passkeys > 0 ? plural(passkeys, "passkey") : null].filter((p) => p !== null);
  return { tone: "success", label: `2FA on: ${parts.join(" and ")}` };
}

/** Whether a copy of the dashboard's own state exists, and how old it is: the readiness item of it, in one line. */
export function backupStatus(item: ReadinessItem, now: number): SettingsStatus {
  if (item.since === undefined) return { tone: "warning", label: "No copy yet" };
  const age = `Last copy made ${spanText(now - Date.parse(item.since))} ago`;
  return item.state === "ok" ? { tone: "success", label: age } : { tone: "warning", label: `${age}: it is out of date` };
}

/** How many people sign in, and whether an admin among them has the password alone. */
export function accountsStatus(accounts: SettingsInput["accounts"]): SettingsStatus {
  if (accounts.length <= 1) return { tone: "muted", label: "Only the owner's account" };
  const bare = accounts.filter((a) => a.admin && !a.secondFactor).length;
  if (bare > 0) return { tone: "warning", label: `${plural(accounts.length, "account")}: ${bare === 1 ? "an admin has" : `${bare} admins have`} no second factor` };
  return { tone: "success", label: plural(accounts.length, "account") };
}

export function tokensStatus(tokens: TokenStatus[]): SettingsStatus {
  const active = tokens.filter((t) => t === "active").length;
  const expired = tokens.filter((t) => t === "expired").length;
  if (active === 0) return { tone: "muted", label: expired > 0 ? `No active token (${expired} expired)` : "No API token" };
  return { tone: "success", label: `${plural(active, "active token")}${expired > 0 ? `, ${expired} expired` : ""}` };
}

export function githubStatus(app: SettingsInput["githubApp"], account: string | null): SettingsStatus {
  if (app) return { tone: "success", label: `Connected: GitHub App ${app.label}` };
  if (account) return { tone: "success", label: `Connected as ${account} (personal token)` };
  return { tone: "muted", label: "Not connected" };
}

export function cloudflareStatus(connection: SettingsInput["cloudflare"]): SettingsStatus {
  if (!connection) return { tone: "muted", label: "Not connected" };
  return { tone: "success", label: connection.expiresOn ? `Connected, token expires ${connection.expiresOn.slice(0, 10)}` : "Connected" };
}

/** What the servers keep: the logs' span (the part people ask about), as one span or as the range the servers span. */
export function retentionStatus(retentions: readonly Retention[]): SettingsStatus {
  if (retentions.length === 0) return { tone: "muted", label: "No server reports what it keeps" };
  const spans = retentions.map((r) => r.logs_seconds);
  const shortest = Math.min(...spans);
  const longest = Math.max(...spans);
  return { tone: "success", label: shortest === longest ? `Logs kept ${spanLabel(shortest)}` : `Logs kept from ${spanLabel(shortest)} to ${spanLabel(longest)}, by server` };
}

export function capabilitiesStatus(counts: SettingsInput["capabilities"]): SettingsStatus {
  if (!counts) return { tone: "muted", label: "No server answers yet" };
  return { tone: "success", label: `${counts.active} active, ${counts.planned} planned` };
}

/** The cards of the index, in the order they are shown. */
export function settingsCards(input: SettingsInput): SettingsCard[] {
  return [
    {
      id: "security",
      title: "Security",
      href: "/settings/security",
      description: "Second factor, passkeys, recovery codes, signed-in sessions and the sign-in audit log.",
      status: securityStatus(input.totp, input.passkeys),
    },
    {
      id: "accounts",
      title: "Accounts",
      href: "/settings/accounts",
      description: "Who signs in here: a role for each person, and the projects they are held to.",
      status: accountsStatus(input.accounts),
    },
    {
      id: "backup",
      title: "Backup",
      href: "/settings/backup",
      description: "A copy of this dashboard's own state: its servers, tokens and settings, without the key that decrypts them.",
      status: backupStatus(input.backup, input.now),
    },
    {
      id: "api-tokens",
      title: "API tokens",
      href: "/settings/api-tokens",
      description: "Access for machines: the REST API and the MCP server, each with a scope and an expiry.",
      status: tokensStatus(input.tokens),
    },
    {
      id: "github",
      title: "GitHub",
      href: "/settings/connections",
      description: "The App that lists repositories, builds and deploys on push, and answers webhooks.",
      status: githubStatus(input.githubApp, input.githubAccount),
    },
    {
      id: "cloudflare",
      title: "Cloudflare",
      href: "/settings/connections",
      description: "DNS records for the domains of new projects, and live domain checks.",
      status: cloudflareStatus(input.cloudflare),
    },
    {
      id: "status-pages",
      title: "Status pages",
      href: "/settings/status-pages",
      description: "Public pages that say whether your services are up, their last 30 days and their incidents.",
      status: input.statusPages === 0 ? { tone: "muted", label: "None published" } : { tone: "success", label: `${plural(input.statusPages, "page")} published` },
    },
    {
      id: "retention",
      title: "Retention",
      href: "/settings/retention",
      description: "How many deployments, and how long logs, artifacts and stats, each server keeps, and the room that history takes.",
      status: retentionStatus(input.retentions),
    },
    {
      id: "capabilities",
      title: "Capabilities",
      href: "/settings/capabilities",
      description: "Everything the model can express: what the agent runs today, and what the schema only reserves for later.",
      status: capabilitiesStatus(input.capabilities),
    },
  ];
}

/** What one server's notifications are, as the dashboard learned it from the agent. */
export type NotificationState =
  /** The channels the server's file names, as connections ("telegram/ops"). */
  | { kind: "configured"; channels: string[] }
  | { kind: "none" }
  /** The file could not be read (the agent did not answer, or its file is invalid): not "none". */
  | { kind: "unknown"; reason: string };

/** The state of a server's notifications from what its agent answered about its file. */
export function notificationState(config: Loaded<ConfigDocument>): NotificationState {
  if (config.error !== undefined) return { kind: "unknown", reason: config.error };
  if (config.data.error) return { kind: "unknown", reason: "its configuration file is invalid" };
  const block = readNotifications(config.data.content);
  if (!block.ok) return { kind: "unknown", reason: block.error };
  return block.value.channels.length > 0 ? { kind: "configured", channels: block.value.channels } : { kind: "none" };
}

export function notificationStatus(state: NotificationState): SettingsStatus {
  switch (state.kind) {
    case "configured":
      return { tone: "success", label: state.channels.join(", ") };
    case "none":
      return { tone: "muted", label: "No channel yet" };
    case "unknown":
      return { tone: "warning", label: `Can't tell: ${state.reason}` };
  }
}
