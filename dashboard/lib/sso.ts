import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { createLocalJWKSet, jwtVerify, type JSONWebKeySet, type JWTPayload } from "jose";
import { OWNER } from "@/lib/accounts-core";
import { decrypt, encrypt } from "@/lib/crypto";
import { db } from "@/lib/db";
import { publicUrl, secureCookies } from "@/lib/env";
import { authorizationUrl, discoveryUrl, identityOf, readDiscovery, type Identity, type Provider, type SsoFlow, type SsoValues } from "@/lib/sso-core";

export const CALLBACK_PATH = "/api/auth/sso/callback";

/** The provider this dashboard signs in with, without its secret. */
export interface SsoConfig {
  name: string;
  issuer: string;
  clientId: string;
  only: boolean;
  trustEmail: boolean;
}

interface Row {
  name: string;
  issuer: string;
  client_id: string;
  secret_enc: string;
  only: number;
  trust_email: number;
}

const row = (): Row | undefined => db().prepare("SELECT * FROM sso_provider WHERE id = 1").get() as unknown as Row | undefined;

export function ssoConfig(): SsoConfig | null {
  const r = row();
  return r ? { name: r.name, issuer: r.issuer, clientId: r.client_id, only: r.only === 1, trustEmail: r.trust_email === 1 } : null;
}

/** The provider when an account's own password and passkeys no longer open a session; the owner's always do. */
export function ssoOnlyFor(accountId: string | null): SsoConfig | null {
  const config = accountId === OWNER ? null : ssoConfig();
  return config?.only ? config : null;
}

/** Where the provider sends people back, or null while the dashboard does not know its own address. */
export function redirectUri(): string | null {
  const base = publicUrl();
  return base && (base.protocol === "https:" || !secureCookies()) ? new URL(CALLBACK_PATH, base.origin).href : null;
}

/**
 * Keeps the provider. From the moment members may only come through it, the sessions they opened another way end, but for
 * `keepSession`, the one that asked: whoever the provider no longer knows must not stay.
 */
export function saveSso(v: SsoValues, keepSession: string | null, now: number = Date.now()): void {
  const secret = v.clientSecret === null ? row()?.secret_enc : encrypt(v.clientSecret);
  if (!secret) throw new Error("no client secret");
  forget();
  db()
    .prepare(
      `INSERT INTO sso_provider (id, name, issuer, client_id, secret_enc, only, trust_email, updated_at) VALUES (1, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET name = excluded.name, issuer = excluded.issuer, client_id = excluded.client_id, secret_enc = excluded.secret_enc,
         only = excluded.only, trust_email = excluded.trust_email, updated_at = excluded.updated_at`,
    )
    .run(v.name, v.issuer, v.clientId, secret, v.only ? 1 : 0, v.trustEmail ? 1 : 0, now);
  if (v.only) db().prepare("UPDATE sessions SET revoked_at = ? WHERE revoked_at IS NULL AND account_id <> 'owner' AND method <> 'sso' AND id IS NOT ?").run(now, keepSession);
}

/** Forgets the provider; the sessions it opened end. The identities stay with their accounts, for the day it comes back. */
export function removeSso(keepSession: string | null, now: number = Date.now()): void {
  forget();
  db().prepare("DELETE FROM sso_provider").run();
  db().prepare("UPDATE sessions SET revoked_at = ? WHERE revoked_at IS NULL AND method = 'sso' AND id IS NOT ?").run(now, keepSession);
}

// ---- Talking to the provider -------------------------------------------------------------------

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

const TIMEOUT_MS = 10_000;
const MAX_ANSWER = 1024 * 1024;

export class SsoError extends Error {
  constructor(
    message: string,
    readonly problem: "unreachable" | "failed" = "failed",
  ) {
    super(message);
  }
}

/** One JSON answer of the provider: never a redirect followed, never an answer without end. The errors name no secret. */
async function ask(fetcher: Fetch, what: string, url: string, init: RequestInit = {}): Promise<Record<string, unknown>> {
  let status: number;
  let body: string;
  try {
    const res = await fetcher(url, { ...init, headers: { accept: "application/json", ...init.headers }, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
    status = res.status;
    body = await readLimited(res);
  } catch (err) {
    if (err instanceof SsoError) throw err;
    throw new SsoError(`${what}: no answer from ${new URL(url).host}`, "unreachable");
  }
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    throw new SsoError(`${what}: ${new URL(url).host} answered ${status} with something else than JSON`);
  }
  const doc = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  if (status !== 200) throw new SsoError(`${what}: ${new URL(url).host} answered ${status}${typeof doc.error === "string" ? ` (${doc.error.slice(0, 80)})` : ""}`);
  return doc;
}

async function readLimited(res: Response): Promise<string> {
  if (!res.body) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > MAX_ANSWER) throw new SsoError("the provider's answer is too long");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** The provider as it describes itself now. */
export async function discover(issuer: string, fetcher: Fetch = fetch): Promise<Provider> {
  const found = readDiscovery(issuer, await ask(fetcher, "discovery", discoveryUrl(issuer)), !secureCookies());
  if ("error" in found) throw new SsoError(found.error);
  return found;
}

const KEEP_MS = 5 * 60 * 1000;
const KEEP_FAILURE_MS = 15 * 1000;
let last: { issuer: string; until: number; provider: Promise<Provider> } | undefined;

/** `discover`, asked once for a while: anyone can start a sign-in, and none of them should make this dashboard call out each time. */
function discovered(issuer: string, fetcher: Fetch): Promise<Provider> {
  if (last?.issuer === issuer && Date.now() < last.until) return last.provider;
  const entry = { issuer, until: Date.now() + KEEP_MS, provider: discover(issuer, fetcher) };
  entry.provider.catch(() => (entry.until = Date.now() + KEEP_FAILURE_MS));
  last = entry;
  return entry.provider;
}

/** After a change of the provider: the next sign-in reads it again. */
const forget = (): void => void (last = undefined);

const random = (): string => randomBytes(32).toString("base64url");

/** Where to send someone who signs in, and what to remember until they are back. */
export async function startSso(config: SsoConfig, redirect: string, fetcher: Fetch = fetch): Promise<{ url: string; flow: SsoFlow }> {
  const provider = await discovered(config.issuer, fetcher);
  const flow = { state: random(), nonce: random(), verifier: random() };
  return { url: authorizationUrl(provider, config.clientId, redirect, flow, createHash("sha256").update(flow.verifier).digest("base64url")), flow };
}

/** Signatures only the provider can make: never one keyed with the client secret, never none. */
const ALGORITHMS = ["RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512", "EdDSA"];

/** Exchanges the code for the ID token, verifies it, and says who it is about. `iss` is what the return address carried. */
export async function finishSso(config: SsoConfig, redirect: string, flow: SsoFlow, code: string, iss: string | null, fetcher: Fetch = fetch): Promise<Identity> {
  const stored = row();
  if (!stored) throw new SsoError("single sign-on was removed meanwhile");
  const secret = decrypt(stored.secret_enc);
  const provider = await discovered(config.issuer, fetcher);
  if (iss === null ? provider.namesIssuer : iss !== provider.issuer) throw new SsoError("the answer came from another provider");

  const form = new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirect, code_verifier: flow.verifier, client_id: config.clientId });
  const headers: Record<string, string> = { "content-type": "application/x-www-form-urlencoded" };
  if (provider.secretInBody) form.set("client_secret", secret);
  // RFC 6749, 2.3.1: both halves are form-encoded before they are joined.
  else headers.authorization = `Basic ${Buffer.from([config.clientId, secret].map((s) => new URLSearchParams({ s }).toString().slice(2)).join(":")).toString("base64")}`;
  const tokens = await ask(fetcher, "code exchange", provider.token, { method: "POST", headers, body: form.toString() });
  if (typeof tokens.id_token !== "string") throw new SsoError("the provider gave no ID token");

  const keys = await ask(fetcher, "signing keys", provider.jwks);
  let claims: JWTPayload;
  try {
    const verified = await jwtVerify(tokens.id_token, createLocalJWKSet(keys as unknown as JSONWebKeySet), { issuer: provider.issuer, audience: config.clientId, algorithms: ALGORITHMS, clockTolerance: 60, requiredClaims: ["sub", "exp", "iat"] });
    claims = verified.payload;
  } catch (err) {
    throw new SsoError(`the ID token is not valid: ${err instanceof Error ? err.message.slice(0, 200) : "unreadable"}`);
  }
  if (claims.nonce !== flow.nonce) throw new SsoError("the ID token is not for this sign-in");
  if ((claims.azp !== undefined || (Array.isArray(claims.aud) && claims.aud.length > 1)) && claims.azp !== config.clientId) throw new SsoError("the ID token is for another application");
  if (typeof claims.sub !== "string" || claims.sub === "" || claims.sub.length > 255) throw new SsoError("the ID token names nobody");

  // Some providers keep the address out of the ID token and give it on demand; the answer counts only for the same person.
  let about: Record<string, unknown> = claims;
  if (claims.email === undefined && provider.userinfo && typeof tokens.access_token === "string") {
    const info = await ask(fetcher, "user info", provider.userinfo, { headers: { authorization: `Bearer ${tokens.access_token}` } });
    if (info.sub === claims.sub) about = info;
  }
  return identityOf(provider.issuer, claims.sub, about, config.trustEmail);
}
