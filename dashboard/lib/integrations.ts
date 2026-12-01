import "server-only";
import { randomBytes } from "node:crypto";
import { connectionRef, type StoredConnection } from "@/lib/connections-core";
import { DuplicateConnectionError, sqliteConnectionStore, type ConnectionStore } from "@/lib/connections-store";

// GitHub and Cloudflare, as the dashboard itself uses them, read from the library of connections (lib/connections-store.ts):
// they are connections of the dashboard's scope, `github/<name>` and `cloudflare/<name>`, never sent to an agent. This module
// is the one place that knows which field of such a connection means what; the rest of the code asks for "the GitHub App" or
// "the Cloudflare token". When several connections of a type could answer, the first by name does: an operator who keeps two
// removes one.
//
//   github: token (a personal token) + account, or app_id + app_slug + private_key (+ account, account_type, app_name) for a
//           GitHub App, and webhook_secret for the signature of the deliveries a repository's webhook or the App sends.
//   cloudflare: token (+ account_id, token_id, expires_on).

const GITHUB = "github";
const CLOUDFLARE = "cloudflare";

/** The name a GitHub connection made without a better one gets. */
export const DEFAULT_TOKEN_NAME = "token";
/** The connection that holds a webhook secret generated here, for a repository's webhook set up by hand. */
export const WEBHOOK_NAME = "webhook";
export const DEFAULT_CLOUDFLARE_NAME = "default";

const of = (store: ConnectionStore, type: string): StoredConnection[] => store.list().filter((c) => c.type === type).sort((a, b) => a.name.localeCompare(b.name));

const has = (c: StoredConnection, secret: string): boolean => c.secretNames.includes(secret);

// ---- GitHub ---------------------------------------------------------------------------------------------------------------

export interface GithubConnection {
  /** "github/<name>". */
  ref: string;
  token: string;
  /** The GitHub account the token belongs to; empty when it was not recorded. */
  account: string;
}

/** The stored GitHub token, or null when none is connected. */
export function githubConnection(store: ConnectionStore = sqliteConnectionStore()): GithubConnection | null {
  const c = of(store, GITHUB).find((x) => has(x, "token"));
  if (!c) return null;
  return { ref: connectionRef(c.type, c.name), token: store.secrets(c.type, c.name).token, account: c.fields.account ?? "" };
}

export interface GithubAppSummary {
  /** "github/<name>". */
  ref: string;
  appId: string;
  /** The App's URL name on GitHub (github.com/apps/<slug>), or null when it is not known. */
  slug: string | null;
  /** The App's display name and its owner on GitHub: known only for an App Keelson created itself. */
  name: string | null;
  owner: { login: string; type: string } | null;
  createdAt: number;
}

/** What is stored about the GitHub App, never its private key; null when none is set. */
export function githubAppSummary(store: ConnectionStore = sqliteConnectionStore()): GithubAppSummary | null {
  const c = of(store, GITHUB).find((x) => has(x, "private_key") && (x.fields.app_id ?? "") !== "");
  if (!c) return null;
  const login = c.fields.account ?? "";
  const type = c.fields.account_type ?? "";
  return {
    ref: connectionRef(c.type, c.name),
    appId: c.fields.app_id,
    slug: c.fields.app_slug ?? null,
    name: c.fields.app_name ?? null,
    owner: login !== "" && type !== "" ? { login, type } : null,
    createdAt: c.createdAt,
  };
}

/** The App's ID and private key for signing, or null when none is set. Only the GitHub App client reads it: the UI never gets the key back. */
export function githubAppCredentials(store: ConnectionStore = sqliteConnectionStore()): { appId: string; privateKey: string } | null {
  const app = githubAppSummary(store);
  if (!app) return null;
  const [type, name] = [GITHUB, app.ref.slice(GITHUB.length + 1)];
  const privateKey = store.secrets(type, name).private_key;
  return privateKey ? { appId: app.appId, privateKey } : null;
}

/**
 * Every webhook secret the dashboard holds: a delivery is believed if its signature matches any of them (the App's, and one
 * a repository's webhook was set up with by hand), compared in constant time by the caller.
 */
export function webhookSecrets(store: ConnectionStore = sqliteConnectionStore()): string[] {
  return of(store, GITHUB)
    .filter((c) => has(c, "webhook_secret"))
    .map((c) => store.secrets(c.type, c.name).webhook_secret);
}

/** When the oldest webhook secret was last written (milliseconds), or null when there is none. */
export function webhookSecretSince(store: ConnectionStore = sqliteConnectionStore()): number | null {
  const times = of(store, GITHUB).filter((c) => has(c, "webhook_secret")).map((c) => c.updatedAt);
  return times.length === 0 ? null : Math.min(...times);
}

export interface NewGithubApp {
  appId: string;
  /** The App's URL name; null when it is not known (an App entered by hand without it). */
  slug: string | null;
  privateKey: string;
  /** The secret GitHub generated for an App the manifest flow created; an App entered by hand uses the webhook secret generated here. */
  webhookSecret?: string;
  name?: string | null;
  owner?: { login: string; type: string } | null;
}

/**
 * Stores a GitHub App as `github/<slug>` (`github/app-<id>` without a slug), replacing the previous App and the webhook
 * secret that came with it (they are one pair: the old App's deliveries stop being believed). A name already taken by
 * another connection gets `-app` after it. Returns whether it replaced an App.
 */
export function saveGithubApp(app: NewGithubApp, store: ConnectionStore = sqliteConnectionStore()): { replaced: boolean } {
  const previous = githubAppSummary(store);
  if (previous) store.delete(GITHUB, previous.ref.slice(GITHUB.length + 1));
  const fields: Record<string, string> = { app_id: app.appId };
  if (app.slug) fields.app_slug = app.slug;
  if (app.name) fields.app_name = app.name;
  if (app.owner) Object.assign(fields, { account: app.owner.login, account_type: app.owner.type });
  const secrets: Record<string, string> = { private_key: app.privateKey };
  if (app.webhookSecret) secrets.webhook_secret = app.webhookSecret;
  const wanted = app.slug ?? `app-${app.appId}`;
  const name = store.get(GITHUB, wanted) ? `${wanted}-app` : wanted;
  store.create({ type: GITHUB, name, scope: "dashboard", fields, secrets });
  return { replaced: previous !== null };
}

/** Removes the App, with the webhook secret it brought. */
export function removeGithubApp(store: ConnectionStore = sqliteConnectionStore()): boolean {
  const app = githubAppSummary(store);
  return app ? store.delete(GITHUB, app.ref.slice(GITHUB.length + 1)) : false;
}

/** Stores a personal token (replacing the one there), as `github/token`. */
export function saveGithubToken(token: string, account: string, store: ConnectionStore = sqliteConnectionStore()): void {
  const existing = githubConnection(store);
  if (existing) {
    const name = existing.ref.slice(GITHUB.length + 1);
    store.update(GITHUB, name, { fields: { ...(store.get(GITHUB, name)?.fields ?? {}), account }, secrets: { token } });
    return;
  }
  try {
    store.create({ type: GITHUB, name: DEFAULT_TOKEN_NAME, scope: "dashboard", fields: { account }, secrets: { token } });
  } catch (err) {
    if (!(err instanceof DuplicateConnectionError)) throw err;
    store.update(GITHUB, DEFAULT_TOKEN_NAME, { fields: { ...(store.get(GITHUB, DEFAULT_TOKEN_NAME)?.fields ?? {}), account }, secrets: { token } });
  }
}

export function removeGithubToken(store: ConnectionStore = sqliteConnectionStore()): boolean {
  const existing = githubConnection(store);
  return existing ? store.delete(GITHUB, existing.ref.slice(GITHUB.length + 1)) : false;
}

/**
 * Generates the secret of a repository's webhook set up by hand, as `github/webhook`, replacing any (a rotation). Returned
 * once, here: it cannot be read back afterwards.
 */
export function regenerateWebhookSecret(store: ConnectionStore = sqliteConnectionStore()): string {
  const secret = randomBytes(32).toString("base64url");
  if (store.get(GITHUB, WEBHOOK_NAME)) store.update(GITHUB, WEBHOOK_NAME, { secrets: { webhook_secret: secret } });
  else store.create({ type: GITHUB, name: WEBHOOK_NAME, scope: "dashboard", fields: {}, secrets: { webhook_secret: secret } });
  return secret;
}

export function removeWebhookSecret(store: ConnectionStore = sqliteConnectionStore()): boolean {
  return store.delete(GITHUB, WEBHOOK_NAME);
}

// ---- Cloudflare -----------------------------------------------------------------------------------------------------------

export interface CloudflareSummary {
  /** "cloudflare/<name>". */
  ref: string;
  /** The token's id at Cloudflare (not its value); null when Cloudflare has no verify endpoint for this kind of token. */
  tokenId: string | null;
  expiresOn: string | null;
  connectedAt: number;
}

const cloudflare = (store: ConnectionStore): StoredConnection | undefined => of(store, CLOUDFLARE).find((c) => has(c, "token"));

/** What is stored about the Cloudflare connection, never the token; null when none is connected. */
export function cloudflareSummary(store: ConnectionStore = sqliteConnectionStore()): CloudflareSummary | null {
  const c = cloudflare(store);
  return c ? { ref: connectionRef(c.type, c.name), tokenId: c.fields.token_id ?? null, expiresOn: c.fields.expires_on ?? null, connectedAt: c.createdAt } : null;
}

/** The Cloudflare API token, or null when none is connected. Only lib/cloudflare's callers read it: the UI never gets it back. */
export function cloudflareToken(store: ConnectionStore = sqliteConnectionStore()): string | null {
  const c = cloudflare(store);
  return c ? store.secrets(c.type, c.name).token : null;
}

/** Stores the Cloudflare token (replacing the one there), as `cloudflare/default`. */
export function saveCloudflare(token: string, meta: { tokenId: string | null; expiresOn: string | null }, store: ConnectionStore = sqliteConnectionStore()): void {
  const fields: Record<string, string> = {};
  if (meta.tokenId) fields.token_id = meta.tokenId;
  if (meta.expiresOn) fields.expires_on = meta.expiresOn;
  const existing = cloudflare(store);
  if (existing) {
    // The token's own details (id, expiry) belong to the old token: they are replaced, not merged. What the operator added stays.
    const kept = Object.fromEntries(Object.entries(existing.fields).filter(([name]) => name !== "token_id" && name !== "expires_on"));
    store.update(existing.type, existing.name, { fields: { ...kept, ...fields }, secrets: { token } });
  } else {
    store.create({ type: CLOUDFLARE, name: DEFAULT_CLOUDFLARE_NAME, scope: "dashboard", fields, secrets: { token } });
  }
}

export function removeCloudflare(store: ConnectionStore = sqliteConnectionStore()): boolean {
  const c = cloudflare(store);
  return c ? store.delete(c.type, c.name) : false;
}
