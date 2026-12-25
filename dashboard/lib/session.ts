import "server-only";
import { activeAccount, recordAccountLogin } from "@/lib/accounts";
import { ANY_PROJECT, accessOf, actorOfAccount, type Account, type Need } from "@/lib/accounts-core";
import { clientIpConfig, clientIpFrom } from "@/lib/client-ip";
import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { audit, createPendingLogin, createSessionRecord, endPendingLogin, liveSession, pendingLoginAccount, revokeSession, sessionStands, type LoginMethod, type SessionRecord } from "@/lib/auth/store";
import { recoveryStepOf } from "@/lib/auth/setup";
import { requireSecondFactor, secureCookies } from "@/lib/env";
import {
  PENDING_COOKIE,
  PENDING_SECONDS,
  SESSION_COOKIE,
  SESSION_SECONDS,
  SSO_COOKIE,
  SSO_SECONDS,
  sessionIdFromToken,
  signToken,
  verifyToken,
} from "@/lib/session-token";
import { RETURN_COOKIE, loginHref, returnPath } from "@/lib/return-path";
import type { SsoFlow } from "@/lib/sso-core";

export interface ClientInfo {
  /** "local" when the dashboard cannot tell clients apart (not behind a trusted proxy). */
  ip: string;
  userAgent?: string;
  /** The username of the account that is signed in, for the logs; undefined for the owner and for nobody. */
  actor?: string;
}

/** Who is calling: the address as lib/client-ip.ts reads it (a trusted proxy's header, never the client's own words). */
export async function clientInfo(): Promise<ClientInfo> {
  const h = await headers();
  const account = await currentAccount();
  return { ip: clientIpFrom(h, clientIpConfig()), userAgent: h.get("user-agent") ?? undefined, ...(account ? { actor: actorOfAccount(account) } : {}) };
}

async function setCookie(name: string, value: string, maxAge: number): Promise<void> {
  (await cookies()).set(name, value, { httpOnly: true, sameSite: "strict", secure: secureCookies(), path: "/", maxAge });
}

/** Opens a session: a row in the database (so it can be listed and revoked) and the cookie that names it. Returns the session's id. */
export async function createSession(account: Pick<Account, "id" | "login">, method: LoginMethod): Promise<string> {
  const client = await clientInfo();
  const session = createSessionRecord({ account: account.id, ip: client.ip, userAgent: client.userAgent, method });
  await setCookie(SESSION_COOKIE, await signToken("session", { sid: session.id }, SESSION_SECONDS), SESSION_SECONDS);
  (await cookies()).delete(PENDING_COOKIE);
  recordAccountLogin(account.id);
  audit("login", method, client.ip, actorOfAccount(account));
  return session.id;
}

/** The page this browser asked for before it was sent to sign in, or "/". */
export const askedPage = async (): Promise<string> => returnPath((await cookies()).get(RETURN_COOKIE)?.value);

/** The same, once: a sign-in is over and goes there. */
export async function takeAskedPage(): Promise<string> {
  const page = await askedPage();
  (await cookies()).delete(RETURN_COOKIE);
  return page;
}

/** Ends the current session everywhere it is known: the cookie and the database row. */
export async function destroySession(): Promise<void> {
  const jar = await cookies();
  const sid = await sessionIdFromToken(jar.get(SESSION_COOKIE)?.value);
  const { ip, actor } = await clientInfo();
  if (sid && revokeSession(sid)) audit("logout", undefined, ip, actor);
  jar.delete(SESSION_COOKIE);
  jar.delete(PENDING_COOKIE);
}

/** The live session of this request, or null: signed, not revoked, not expired, not idle for too long. */
export async function currentSession(): Promise<SessionRecord | null> {
  const sid = await sessionIdFromToken((await cookies()).get(SESSION_COOKIE)?.value);
  return sid ? liveSession(sid) : null;
}

/**
 * With KEELSON_REQUIRE_2FA=true, a session opened with the password alone can do one thing: set up a
 * second factor. Everything else needs a session that went through one.
 */
function isSetupOnly(session: SessionRecord): boolean {
  return requireSecondFactor() && session.method === "password";
}

/** The account that is signed in, or null. */
export async function currentAccount(): Promise<Account | null> {
  const session = await currentSession();
  return session && activeAccount(session.accountId);
}

/** For a route handler: the account of this request when it may do what is needed (an admin's thing unless said otherwise), else null. */
export async function sessionAccount(need: Need = {}): Promise<Account | null> {
  const session = await currentSession();
  if (!session || isSetupOnly(session)) return null;
  const account = activeAccount(session.accountId);
  return account && accessOf(account, need) === "ok" ? account : null;
}

/** Whether someone is signed in who may do what is needed: an admin's thing unless said otherwise, as for requireSession. */
export async function hasSession(need: Need = {}): Promise<boolean> {
  return (await sessionAccount(need)) !== null;
}

/** Whether anyone is signed in, whatever they may do. */
export const signedIn = (): Promise<boolean> => hasSession({ role: "read", project: ANY_PROJECT });

/** How often an open stream asks whether its session still stands. */
const STREAM_RECHECK_MS = 5000;

/**
 * For a stream: aborted when the request ends, or once its session is revoked (signed out, "Revoke all access"). The
 * check made when a stream opens does not hold for as long as the stream does.
 */
export async function sessionSignal(request: AbortSignal): Promise<AbortSignal> {
  const sid = await sessionIdFromToken((await cookies()).get(SESSION_COOKIE)?.value);
  const revoked = new AbortController();
  const opened = await currentAccount();
  // What the stream was opened with: an account that may do less from now on, or has other projects, opens it again.
  const rights = (account: Account | null) => account && JSON.stringify([account.role, account.projects]);
  const timer = setInterval(() => {
    if (!sid || !sessionStands(sid) || !opened || rights(activeAccount(opened.id)) !== rights(opened)) {
      clearInterval(timer);
      revoked.abort();
    }
  }, STREAM_RECHECK_MS);
  timer.unref();
  request.addEventListener("abort", () => clearInterval(timer), { once: true });
  return AbortSignal.any([request, revoked.signal]);
}

/**
 * Guards pages, server actions and route handlers. The proxy also redirects,
 * but it only checks the signature: this checks the session is still alive.
 * Every page calls it first, not only the layout above it: Next does not render a layout again when the browser moves
 * between two pages under it (tests/page-session.test.ts).
 * `allowSetupSession` is for the pages and actions that enrol a second factor.
 * The session that finished the first-run setup can do nothing else until it has closed the recovery step.
 *
 * Asks for an admin unless the caller opens the thing on purpose, with the least role that may use it and the project it is
 * about (lib/accounts-core.ts, Need). A project the account is not held to answers as one that does not exist.
 */
export async function requireSession(options: Need & { allowSetupSession?: boolean } = {}): Promise<Account> {
  const session = await currentSession();
  if (!session) redirect(loginHref((await headers()).get("x-asked")));
  if (recoveryStepOf(session.id)) redirect("/setup/recovery");
  if (isSetupOnly(session) && !options.allowSetupSession) redirect("/settings/security?required=1");
  const account = activeAccount(session.accountId);
  if (!account) redirect("/login");
  const access = accessOf(account, options);
  if (access === "project" && options.project !== undefined) notFound();
  if (access !== "ok") redirect("/no-access");
  return account;
}

/**
 * The password was right and a second factor is owed: remember it for a few minutes. The cookie names a row in the database
 * that counts the attempts (lib/auth/store.ts), so the cookie cannot be replayed for more tries than the row allows.
 */
export async function startPendingLogin(account: string): Promise<void> {
  const pid = createPendingLogin(account, PENDING_SECONDS * 1000);
  await setCookie(PENDING_COOKIE, await signToken("pending", { pid }, PENDING_SECONDS), PENDING_SECONDS);
}

/** The pending login this request holds and whose it is: a signed cookie, whose row is still open. Null when there is none. */
export async function pendingLogin(): Promise<{ id: string; account: Account } | null> {
  const payload = await verifyToken("pending", (await cookies()).get(PENDING_COOKIE)?.value);
  if (payload === null || typeof payload.pid !== "string") return null;
  const accountId = pendingLoginAccount(payload.pid);
  const account = accountId === null ? null : activeAccount(accountId);
  return account && { id: payload.pid, account };
}

/** The pending login is over, because it was used or ran out of attempts: the cookie goes and the row with it. */
export async function finishPendingLogin(pid: string): Promise<void> {
  endPendingLogin(pid);
  (await cookies()).delete(PENDING_COOKIE);
}

const SSO_PATH = "/api/auth/sso";

/** Remembers, in this browser only, what the identity provider must answer. SameSite=Lax: the provider's site sends the browser back. */
export async function startSsoLogin(flow: SsoFlow): Promise<void> {
  (await cookies()).set(SSO_COOKIE, await signToken("sso", { ...flow }, SSO_SECONDS), { httpOnly: true, sameSite: "lax", secure: secureCookies(), path: SSO_PATH, maxAge: SSO_SECONDS });
}

/** What was remembered, once: the cookie goes with it. */
export async function takeSsoFlow(): Promise<SsoFlow | null> {
  const jar = await cookies();
  const flow = await verifyToken("sso", jar.get(SSO_COOKIE)?.value);
  jar.set(SSO_COOKIE, "", { path: SSO_PATH, maxAge: 0 });
  return flow && typeof flow.state === "string" && typeof flow.nonce === "string" && typeof flow.verifier === "string" ? { state: flow.state, nonce: flow.nonce, verifier: flow.verifier } : null;
}
