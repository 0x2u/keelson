import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountValues } from "@/lib/accounts-core";

const dir = mkdtempSync(path.join(tmpdir(), "keelson-session-access-"));
process.env.KEELSON_DASHBOARD_DATA_DIR = dir;
process.env.KEELSON_DASHBOARD_KEY = "ab".repeat(32);

// The browser of the test: its cookies, kept from one request to the next.
const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "user-agent": "test" }),
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { value: jar.get(name) } : undefined), set: (name: string, value: string) => void jar.set(name, value), delete: (name: string) => void jar.delete(name) }),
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
const { login } = await import("@/app/actions");
const { setPasswordAction } = await import("@/app/welcome/actions");
const { changePasswordAction } = await import("@/app/auth-actions");
const accountActions = await import("@/app/account-actions");

afterAll(() => {
  db().close();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  jar.clear();
  db().exec("DELETE FROM accounts WHERE id <> 'owner'; DELETE FROM sessions; DELETE FROM login_failures; DELETE FROM audit_log");
});

const form = (values: Record<string, string>): FormData => {
  const f = new FormData();
  for (const [k, v] of Object.entries(values)) f.set(k, v);
  return f;
};
const make = (over: Partial<AccountValues> = {}) => accounts.createAccount({ login: "alice", name: "Alice", email: null, role: "deploy", projects: null, ...over });
const outcome = (p: Promise<unknown>) => p.then(() => "ok", (err: Error) => err.message);
const signIn = (account: { id: string; login: string }) => session.createSession(account, "password");
const events = () => store.recentAudit().map((e) => [e.event, e.actor ?? null]);

describe("what a session may do", () => {
  it("is nothing without one, and an admin's only when the caller says nothing", async () => {
    expect(await outcome(session.requireSession({ role: "read" }))).toBe("redirect /login");
    await signIn(make());
    expect(await outcome(session.requireSession())).toBe("redirect /no-access");
    expect(await outcome(session.requireSession({ role: "deploy" }))).toBe("ok");
    expect(await session.hasSession()).toBe(false);
    expect(await session.signedIn()).toBe(true);
  });

  it("does not say that a project exists to an account that is not held to it", async () => {
    await signIn(make({ projects: ["shop"] }));
    expect(await outcome(session.requireSession({ role: "deploy", project: "shop" }))).toBe("ok");
    expect(await outcome(session.requireSession({ role: "deploy", project: "blog" }))).toBe("not found");
    expect(await outcome(session.requireSession({ role: "read" }))).toBe("redirect /no-access");
  });

  it("follows the account at once: lowered, then disabled", async () => {
    const alice = make({ role: "admin" });
    await signIn(alice);
    expect(await outcome(session.requireSession())).toBe("ok");
    accounts.updateAccount(alice.id, { name: "Alice", email: null, role: "read", projects: null });
    expect(await outcome(session.requireSession())).toBe("redirect /no-access");
    accounts.setAccountDisabled(alice.id, true);
    expect(await outcome(session.requireSession({ role: "read" }))).toBe("redirect /login");
  });

  it("ends a stream whose account may do less than when it was opened", async () => {
    vi.useFakeTimers();
    try {
      const alice = make({ projects: ["shop", "blog"] });
      await signIn(alice);
      const signal = await session.sessionSignal(new AbortController().signal);
      await vi.advanceTimersByTimeAsync(6000);
      expect(signal.aborted).toBe(false);
      accounts.updateAccount(alice.id, { name: "Alice", email: null, role: "deploy", projects: ["shop"] });
      await vi.advanceTimersByTimeAsync(6000);
      expect(signal.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

/** An account whose person has chosen a password with the link. */
const invite = async (values: Partial<AccountValues> = {}) => {
  const account = make(values);
  const token = accounts.issueLink(account.id);
  expect(await outcome(setPasswordAction({}, form({ token, password: "alice's password", confirm: "alice's password" })))).toBe("redirect /login?reason=password&user=alice");
  return { account, token };
};

describe("signing in to an account", () => {
  it("starts with the link, which works once and refuses a weak password without being spent", async () => {
    const account = make();
    const token = accounts.issueLink(account.id);
    expect(await setPasswordAction({}, form({ token, password: "short", confirm: "short" }))).toHaveProperty("password");
    expect(await outcome(setPasswordAction({}, form({ token, password: "alice's password", confirm: "alice's password" })))).toMatch(/^redirect/);
    expect(await setPasswordAction({}, form({ token, password: "another password", confirm: "another password" }))).toHaveProperty("error");
    expect(events()).toContainEqual(["account_password_set", "alice"]);
  });

  it("signs out whoever was signed in to that browser, not the person elsewhere", async () => {
    const elsewhere = await signIn({ id: "owner", login: "owner" });
    jar.clear();
    await signIn({ id: "owner", login: "owner" });
    await invite();
    expect(await session.signedIn()).toBe(false);
    expect(store.liveSession(elsewhere)).not.toBeNull();
  });

  it("takes each account's own password, the owner's when no username is given", async () => {
    await invite();
    expect(await login({}, form({ login: "alice", password: "the owner's password" }))).toEqual({ error: "Wrong username or password." });
    expect(await login({}, form({ login: "nobody", password: "alice's password" }))).toEqual({ error: "Wrong username or password." });
    expect(await login({}, form({ password: "alice's password" }))).toEqual({ error: "Wrong username or password." });
    expect(await outcome(login({}, form({ login: "Alice", password: "alice's password" })))).toBe("redirect /");
    expect((await session.currentAccount())?.login).toBe("alice");
    expect(events()).toContainEqual(["login", "alice"]);
    jar.clear();
    expect(await outcome(login({}, form({ password: "the owner's password" })))).toBe("redirect /");
    expect((await session.currentAccount())?.id).toBe("owner");
  });

  it("is refused to a disabled account, with the same words", async () => {
    const { account } = await invite();
    accounts.setAccountDisabled(account.id, true);
    expect(await login({}, form({ login: "alice", password: "alice's password" }))).toEqual({ error: "Wrong username or password." });
  });

  it("changes one's own password with the current one, never the owner's", async () => {
    const { account } = await invite();
    await signIn(account);
    const change = (password: string) => changePasswordAction(form({ password, new: "a newer password", confirm: "a newer password" }));
    expect(await change("wrong")).toEqual({ current: "Wrong password." });
    expect(await change("alice's password")).toEqual({ ok: true });
    jar.clear();
    await signIn({ id: "owner", login: "owner" });
    expect(await change("the owner's password")).toHaveProperty("current");
  });
});

describe("managing accounts", () => {
  const input = { login: "bob", name: "", email: "", role: "admin", projects: null };

  it("is refused to anyone but an admin, whatever they send", async () => {
    const alice = make();
    await signIn(alice);
    const calls = [
      () => accountActions.createAccountAction(input, ""),
      () => accountActions.updateAccountAction(alice.id, input, ""),
      () => accountActions.disableAccountAction(alice.id),
      () => accountActions.enableAccountAction(alice.id, ""),
      () => accountActions.deleteAccountAction("owner"),
      () => accountActions.issueLinkAction(alice.id, ""),
      () => accountActions.clearFactorsAction(alice.id, ""),
    ];
    for (const call of calls) expect(await outcome(call())).toBe("redirect /no-access");
    expect(accounts.listAccounts()).toHaveLength(2);
  });

  it("leaves the owner and one's own account alone, and names who did it", async () => {
    const { account: admin } = await invite({ role: "admin" });
    await signIn(admin);
    const mine = "alice's password";
    expect(await accountActions.createAccountAction(input, "wrong")).toEqual({ password: "Wrong password." });
    expect(accounts.accountByLogin("bob")).toBeNull();
    const made = await accountActions.createAccountAction(input, mine);
    expect(made.error).toBeUndefined();
    expect(accounts.accountOfLink(made.link!.token)?.login).toBe("bob");
    expect(events()).toContainEqual(["account_created", "alice"]);
    expect(JSON.stringify(store.recentAudit())).not.toContain(made.link!.token);
    for (const id of ["owner", admin.id]) {
      for (const call of [accountActions.deleteAccountAction, accountActions.disableAccountAction, accountActions.enableAccountAction, accountActions.issueLinkAction, accountActions.clearFactorsAction]) expect(await call(id, mine)).toHaveProperty("error");
      expect(await accountActions.updateAccountAction(id, input, mine)).toHaveProperty("error");
    }
    const bob = accounts.accountByLogin("bob")!.id;
    expect(await accountActions.disableAccountAction(bob)).toEqual({ ok: true });
    expect(await accountActions.enableAccountAction(bob, "wrong")).toEqual({ password: "Wrong password." });
    expect(accounts.activeAccount(bob)).toBeNull();
    expect(await accountActions.enableAccountAction(bob, mine)).toEqual({ ok: true });
    expect(accounts.activeAccount(bob)).not.toBeNull();
    expect(await accountActions.createAccountAction(input, mine)).toEqual({ errors: { login: "That username is taken" } });
  });
});
