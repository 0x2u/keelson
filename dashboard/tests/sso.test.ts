import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { SignJWT, UnsecuredJWT, exportJWK, generateKeyPair, type JWTPayload } from "jose";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkSso, readDiscovery } from "@/lib/sso-core";

const dir = mkdtempSync(path.join(tmpdir(), "keelson-sso-"));
process.env.KEELSON_DASHBOARD_DATA_DIR = dir;
process.env.KEELSON_DASHBOARD_KEY = "ab".repeat(32);
process.env.KEELSON_PUBLIC_URL = "https://dash.example.com";

const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "user-agent": "test" }),
  cookies: async () => ({
    get: (name: string) => (jar.get(name) ? { value: jar.get(name) } : undefined),
    set: (name: string, value: string) => void jar.set(name, value),
    delete: (name: string) => void jar.delete(name),
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  notFound: () => {
    throw new Error("not found");
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const { hashPassword } = await import("@/lib/password");
process.env.KEELSON_ADMIN_PASSWORD_HASH = hashPassword("the owner's password");
const { db } = await import("@/lib/db");
const accounts = await import("@/lib/accounts");
const session = await import("@/lib/session");
const store = await import("@/lib/auth/store");
const sso = await import("@/lib/sso");
const { login } = await import("@/app/actions");
const { saveSsoAction, removeSsoAction } = await import("@/app/sso-actions");
const { createAccountAction } = await import("@/app/account-actions");
const { GET: start } = await import("@/app/api/auth/sso/start/route");
const { GET: callback } = await import("@/app/api/auth/sso/callback/route");

const ISSUER = "https://id.example.com/realm";
const CLIENT = "keelson";
const SECRET = "s3cret:with/odd+chars";
const { privateKey, publicKey } = await generateKeyPair("RS256");
const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256" };

/** The identity provider: what it answers can be changed by each test. */
const idp = {
  discovery: {} as Record<string, unknown>,
  claims: {} as JWTPayload,
  userinfo: {} as Record<string, unknown>,
  sign: null as ((claims: JWTPayload) => Promise<string>) | null,
  down: false,
  requests: [] as { url: string; init: RequestInit }[],
};
const rs256 = (claims: JWTPayload) => new SignJWT(claims).setProtectedHeader({ alg: "RS256", kid: "k1" }).sign(privateKey);
vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
  idp.requests.push({ url, init });
  if (idp.down) throw new Error("connection refused");
  if (url.endsWith("/.well-known/openid-configuration")) return Response.json(idp.discovery);
  if (url.endsWith("/token")) return Response.json({ access_token: "at", id_token: await (idp.sign ?? rs256)(idp.claims) });
  if (url.endsWith("/keys")) return Response.json({ keys: [jwk] });
  if (url.endsWith("/userinfo")) return Response.json(idp.userinfo);
  return new Response("no", { status: 404 });
});

const provider = { name: "Acme ID", issuer: ISSUER, clientId: CLIENT, clientSecret: SECRET, only: false, trustEmail: false };
const location = (res: Response) => res.headers.get("location") ?? "";
const alice = (over = {}) => accounts.createAccount({ login: "alice", name: "Alice", email: "alice@example.com", role: "deploy", projects: null, ...over });

/** Starts a sign-in as a browser does; the provider's token will be for it. */
async function begin(claims: JWTPayload = {}): Promise<URL> {
  const to = new URL(location(await start()));
  const now = Math.floor(Date.now() / 1000);
  idp.claims = { iss: ISSUER, aud: CLIENT, sub: "u-1", iat: now, exp: now + 300, nonce: to.searchParams.get("nonce")!, email: "alice@example.com", email_verified: true, ...claims };
  return to;
}
const comeBack = (to: URL, query: Record<string, string> = {}) => callback(new Request(`https://dash.example.com/api/auth/sso/callback?${new URLSearchParams({ code: "c0de", state: to.searchParams.get("state")!, ...query })}`));
/** One whole sign-in: "in", or the problem /login is told. */
async function signIn(claims: JWTPayload = {}, query: Record<string, string> = {}): Promise<string> {
  const res = await comeBack(await begin(claims), query);
  return res.status === 200 ? "in" : location(res).replace("/login?sso=", "");
}

beforeEach(() => {
  jar.clear();
  db().exec("DELETE FROM accounts WHERE id <> 'owner'; DELETE FROM sessions; DELETE FROM login_failures; DELETE FROM audit_log");
  sso.saveSso(provider, null);
  Object.assign(idp, { discovery: { issuer: ISSUER, authorization_endpoint: `${ISSUER}/auth`, token_endpoint: `${ISSUER}/token`, jwks_uri: `${ISSUER}/keys`, userinfo_endpoint: `${ISSUER}/userinfo` }, userinfo: {}, sign: null, down: false, requests: [] });
});
afterEach(() => vi.useRealTimers());
afterAll(() => {
  vi.unstubAllGlobals();
  db().close();
  rmSync(dir, { recursive: true, force: true });
});

describe("signing in at the identity provider", () => {
  it("asks for a code with PKCE, and opens the session of the account that has the address", async () => {
    const account = alice();
    const to = await begin();
    expect(to.href.startsWith(`${ISSUER}/auth?`)).toBe(true);
    expect(Object.fromEntries(to.searchParams)).toMatchObject({ response_type: "code", client_id: CLIENT, redirect_uri: "https://dash.example.com/api/auth/sso/callback", code_challenge_method: "S256" });
    const res = await comeBack(to);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("url=/");
    expect((await session.currentAccount())?.id).toBe(account.id);
    expect((await session.currentSession())?.method).toBe("sso");
    expect(accounts.getAccount(account.id)?.sso).toBe(true);

    const exchange = idp.requests.find((r) => r.url.endsWith("/token"))!.init;
    const body = new URLSearchParams(String(exchange.body));
    expect(createHash("sha256").update(body.get("code_verifier")!).digest("base64url")).toBe(to.searchParams.get("code_challenge"));
    expect(body.has("client_secret")).toBe(false);
    const [user, secret] = Buffer.from((exchange.headers as Record<string, string>).authorization.slice(6), "base64").toString().split(":");
    expect([user, decodeURIComponent(secret)]).toEqual([CLIENT, SECRET]);
    expect(JSON.stringify(store.recentAudit())).not.toContain(SECRET);
  });

  it("takes an answer once, in the browser that asked, with the state it gave", async () => {
    alice();
    const to = await begin();
    expect(location(await comeBack(to, { state: "x".repeat(43) }))).toBe("/login?sso=expired");
    expect(location(await comeBack(to))).toBe("/login?sso=expired");
    const again = await begin();
    expect((await comeBack(again)).status).toBe(200);
    expect(location(await comeBack(again))).toBe("/login?sso=expired");
    const elsewhere = await begin();
    jar.clear();
    expect(location(await comeBack(elsewhere))).toBe("/login?sso=expired");
  });

  it("refuses a token that is not the provider's, for this dashboard, for this sign-in, now", async () => {
    alice();
    const now = Math.floor(Date.now() / 1000);
    const hs256 = (claims: JWTPayload) => new SignJWT(claims).setProtectedHeader({ alg: "HS256" }).sign(new TextEncoder().encode(SECRET));
    const other = await generateKeyPair("RS256");
    const cases: [string, JWTPayload, ((c: JWTPayload) => Promise<string>)?][] = [
      ["nonce", { nonce: "another" }],
      ["audience", { aud: "another" }],
      ["authorized party", { aud: [CLIENT, "another"], azp: "another" }],
      ["several audiences, none named", { aud: [CLIENT, "another"] }],
      ["issuer", { iss: "https://evil.example.com" }],
      ["expiry", { exp: now - 3600 }],
      ["subject", { sub: "" }],
      ["signed with the client secret", {}, hs256],
      ["not signed", {}, async (c) => new UnsecuredJWT(c).encode()],
      ["another key", {}, (c) => new SignJWT(c).setProtectedHeader({ alg: "RS256", kid: "k1" }).sign(other.privateKey)],
    ];
    for (const [what, claims, sign] of cases) {
      db().exec("DELETE FROM login_failures");
      idp.sign = sign ?? null;
      expect(await signIn(claims), what).toBe("failed");
      expect(await session.signedIn(), what).toBe(false);
    }
  });

  it("refuses an answer that names another provider", async () => {
    alice();
    expect(await signIn({}, { iss: "https://evil.example.com" })).toBe("failed");
    expect(await signIn({}, { iss: ISSUER })).toBe("in");
  });

  it("matches an address only when the provider vouches for it", async () => {
    alice();
    expect(await signIn({ email_verified: false })).toBe("unverified");
    expect(await signIn({ email_verified: undefined })).toBe("unverified");
    sso.saveSso({ ...provider, trustEmail: true }, null);
    expect(await signIn({ email_verified: false })).toBe("unverified");
    expect(await signIn({ email_verified: undefined })).toBe("in");
  });

  it("knows the person from then on, whatever their address, and nobody else who gets it", async () => {
    const account = alice();
    expect(await signIn()).toBe("in");
    expect(await signIn({ email: "alice.married@example.com" })).toBe("in");
    expect((await session.currentAccount())?.id).toBe(account.id);
    expect(await signIn({ sub: "u-2" })).toBe("taken");
  });

  it("opens no account that is not there, is disabled, or is the owner's", async () => {
    expect(await signIn()).toBe("unknown");
    const account = alice();
    accounts.setAccountDisabled(account.id, true);
    expect(await signIn()).toBe("disabled");
    db().exec("UPDATE accounts SET email = 'boss@example.com', sso_issuer = '" + ISSUER + "', sso_subject = 'boss' WHERE id = 'owner'");
    expect(await signIn({ sub: "boss", email: "boss@example.com" })).toBe("unknown");
    db().exec("UPDATE accounts SET email = NULL, sso_issuer = NULL, sso_subject = NULL WHERE id = 'owner'");
  });

  it("asks for the address when the token leaves it out, and believes it only for the same person", async () => {
    alice();
    const bare = { email: undefined, email_verified: undefined };
    idp.userinfo = { sub: "someone-else", email: "alice@example.com", email_verified: true };
    expect(await signIn(bare)).toBe("unknown");
    idp.userinfo = { ...idp.userinfo, sub: "u-1" };
    expect(await signIn(bare)).toBe("in");
  });

  it("does not lock the owner's password out when the provider is down", async () => {
    alice();
    idp.down = true;
    for (let i = 0; i < 8; i++) expect(location(await start())).toBe("/login?sso=unreachable");
    expect(store.recentAudit().filter((e) => e.event === "sso_failed")).toHaveLength(1);
    const f = new FormData();
    f.set("password", "the owner's password");
    await expect(login({}, f)).rejects.toThrow("redirect /");
  });

  it("answers nothing when it is not set up", async () => {
    sso.removeSso(null);
    expect(location(await start())).toBe("/login?sso=off");
    expect(location(await callback(new Request("https://dash.example.com/api/auth/sso/callback?code=a&state=b")))).toBe("/login?sso=off");
  });
});

describe("the only way in", () => {
  const password = async (name: string, value: string) => {
    const f = new FormData();
    f.set("login", name);
    f.set("password", value);
    return login({}, f).catch((err: Error) => err.message);
  };

  it("closes the passwords of accounts and ends the sessions they opened, but for the owner", async () => {
    const account = alice();
    accounts.setPasswordByLink(accounts.issueLink(account.id), hashPassword("alice's password"));
    const open = (id: string, method: "password" | "sso" | "passkey") => store.createSessionRecord({ account: id, method }).id;
    const [byPassword, byPasskey, bySso, owner, mine] = [open(account.id, "password"), open(account.id, "passkey"), open(account.id, "sso"), open("owner", "password"), open(account.id, "password")];
    sso.saveSso({ ...provider, only: true }, mine);
    expect([byPassword, byPasskey, bySso, owner, mine].map((id) => store.liveSession(id) !== null)).toEqual([false, false, true, true, true]);
    const refused = { error: "Accounts sign in with Acme ID here. Only the owner's has a password." };
    expect(await password("alice", "alice's password")).toEqual(refused);
    expect(await password("nobody", "x")).toEqual(refused);
    expect(await password("", "the owner's password")).toBe("redirect /");
  });

  it("makes an account without a password link, and asks for the address that finds it", async () => {
    sso.saveSso({ ...provider, only: true }, null);
    await session.createSession({ id: "owner", login: "owner" }, "password");
    const input = { login: "bob", name: "", email: "", role: "read", projects: null };
    expect((await createAccountAction(input, "the owner's password")).errors?.email).toBeTruthy();
    expect(await createAccountAction({ ...input, email: "bob@example.com" }, "the owner's password")).toEqual({ ok: true });
  });
});

describe("managing single sign-on", () => {
  beforeEach(async () => {
    sso.removeSso(null);
    await session.createSession({ id: "owner", login: "owner" }, "password");
  });

  it("asks for the password, and tries the address before it keeps it", async () => {
    expect(await saveSsoAction(provider, "wrong")).toEqual({ password: "Wrong password." });
    idp.discovery.issuer = "https://other.example.com";
    expect((await saveSsoAction(provider, "the owner's password")).errors?.issuer).toContain("https://other.example.com");
    expect(sso.ssoConfig()).toBeNull();
    idp.discovery.issuer = `${ISSUER}/`;
    expect(await saveSsoAction(provider, "the owner's password")).toEqual({ ok: true });
    expect(sso.ssoConfig()?.issuer).toBe(`${ISSUER}/`);
    expect(String((db().prepare("SELECT secret_enc FROM sso_provider").get() as { secret_enc: string }).secret_enc)).not.toContain(SECRET);
  });

  it("does not send the stored secret to another provider or client", async () => {
    await saveSsoAction(provider, "the owner's password");
    const kept = { ...provider, clientSecret: "" };
    expect(await saveSsoAction({ ...kept, name: "Acme" }, "the owner's password")).toEqual({ ok: true });
    expect((await saveSsoAction({ ...kept, clientId: "other" }, "the owner's password")).errors).toHaveProperty("clientSecret");
    expect((await saveSsoAction({ ...kept, issuer: "https://evil.example.com" }, "the owner's password")).errors).toHaveProperty("clientSecret");
  });

  it("signs out whoever came through it when it is removed, and is an admin's alone", async () => {
    await saveSsoAction(provider, "the owner's password");
    const account = alice();
    const theirs = store.createSessionRecord({ account: account.id, method: "sso" }).id;
    expect(await removeSsoAction("the owner's password")).toEqual({ ok: true });
    expect(store.liveSession(theirs)).toBeNull();
    jar.clear();
    await session.createSession(account, "password");
    await expect(saveSsoAction(provider, "x")).rejects.toThrow("redirect /no-access");
    await expect(removeSsoAction("x")).rejects.toThrow("redirect /no-access");
  });

  it("unties the identity when an admin gives the account another address", async () => {
    sso.saveSso(provider, null);
    const account = alice();
    await signIn();
    const sid = (await session.currentSession())!.id;
    const values = { name: "Alice", email: "alice@example.com", role: "deploy" as const, projects: null };
    accounts.updateAccount(account.id, { ...values, name: "Alice L." });
    expect(store.liveSession(sid)).not.toBeNull();
    accounts.updateAccount(account.id, { ...values, email: "other@example.com" });
    expect(store.liveSession(sid)).toBeNull();
    expect(accounts.getAccount(account.id)?.sso).toBe(false);
    expect(await signIn()).toBe("unknown");
  });
});

describe("the provider's address", () => {
  const ok = { ...provider };
  it("is https, unless the dashboard itself is on plain http", () => {
    for (const issuer of ["", "accounts.google.com", "http://id.example.com", "https://user:pw@id.example.com", "https://id.example.com/?a=b", "file:///etc/passwd"]) expect(checkSso({ ...ok, issuer }, false, false).ok, issuer).toBe(false);
    expect(checkSso({ ...ok, issuer: "http://127.0.0.1:9999" }, false, true).ok).toBe(true);
    expect(checkSso({ ...ok, issuer: `${ISSUER}/.well-known/openid-configuration` }, false, false)).toMatchObject({ value: { issuer: ISSUER } });
    expect(checkSso({ ...ok, clientSecret: "" }, false, false).ok).toBe(false);
    expect(checkSso({ ...ok, clientSecret: "" }, true, false)).toMatchObject({ value: { clientSecret: null } });
  });

  it("describes a provider of that name with https addresses", () => {
    const doc = { issuer: ISSUER, authorization_endpoint: `${ISSUER}/a`, token_endpoint: `${ISSUER}/t`, jwks_uri: `${ISSUER}/k` };
    expect(readDiscovery(ISSUER, doc, false)).toMatchObject({ issuer: ISSUER, secretInBody: false });
    expect(readDiscovery(ISSUER, { ...doc, token_endpoint_auth_methods_supported: ["client_secret_post"] }, false)).toMatchObject({ secretInBody: true });
    expect(readDiscovery(ISSUER, { ...doc, token_endpoint: "http://id.example.com/t" }, false)).toHaveProperty("error");
    expect(readDiscovery("https://login.microsoftonline.com/common/v2.0", { ...doc, issuer: "https://login.microsoftonline.com/{tenantid}/v2.0" }, false)).toEqual({ error: expect.stringContaining("your own tenant") });
    for (const bad of [null, "x", {}, []]) expect(readDiscovery(ISSUER, bad, false)).toHaveProperty("error");
  });
});
