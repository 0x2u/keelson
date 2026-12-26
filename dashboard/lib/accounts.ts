import "server-only";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { LINK_TTL_MS, OWNER, type Account, type AccountValues, type Role } from "@/lib/accounts-core";
import type { Identity, SsoProblem } from "@/lib/sso-core";
import { db } from "@/lib/db";
import { adminPasswordHash } from "@/lib/env";

interface Row {
  id: string;
  login: string;
  name: string;
  email: string | null;
  role: Role;
  projects: string | null;
  password_hash: string | null;
  sso_issuer: string | null;
  sso_subject: string | null;
  created_at: number;
  disabled_at: number | null;
  last_login_at: number | null;
}

/** The projects of a limited account. What cannot be read as a list of names limits to none: it never widens. */
function projectsOf(raw: string | null): string[] | null {
  if (raw === null) return null;
  try {
    const list: unknown = JSON.parse(raw);
    return Array.isArray(list) ? list.filter((p): p is string => typeof p === "string") : [];
  } catch {
    return [];
  }
}

function toAccount(r: Row): Account {
  return {
    id: r.id,
    login: r.login,
    name: r.name,
    email: r.email,
    role: r.role,
    projects: projectsOf(r.projects),
    createdAt: r.created_at,
    disabledAt: r.disabled_at,
    lastLoginAt: r.last_login_at,
    hasPassword: r.id === OWNER || r.password_hash !== null,
    sso: r.sso_subject !== null,
  };
}

const one = (where: string, ...args: (string | number)[]): Row | undefined => db().prepare(`SELECT * FROM accounts WHERE ${where}`).get(...args) as unknown as Row | undefined;

export function getAccount(id: string): Account | null {
  const row = one("id = ?", id);
  return row ? toAccount(row) : null;
}

/** The account if it may be used now: it exists and is not disabled. */
export function activeAccount(id: string): Account | null {
  const account = getAccount(id);
  return account && account.disabledAt === null ? account : null;
}

export function listAccounts(): Account[] {
  return (db().prepare("SELECT * FROM accounts ORDER BY id = 'owner' DESC, login").all() as unknown as Row[]).map(toAccount);
}

/** Whether anyone but the owner has an account: the sign-in then asks for a username. */
export function hasMembers(): boolean {
  return db().prepare("SELECT 1 FROM accounts WHERE id <> 'owner' LIMIT 1").get() !== undefined;
}

export function accountByLogin(login: string): Account | null {
  const row = one("login = ?", login.trim().toLowerCase());
  return row ? toAccount(row) : null;
}

/** The hash an account's password is checked against, or null when it has none (it was not set yet, or the account signs in elsewhere). */
export function passwordHashOf(id: string): string | null {
  if (id === OWNER) return adminPasswordHash();
  return one("id = ?", id)?.password_hash ?? null;
}

export function recordAccountLogin(id: string, now: number = Date.now()): void {
  db().prepare("UPDATE accounts SET last_login_at = ? WHERE id = ?").run(now, id);
}

/**
 * The account of someone the identity provider vouches for: the one its identity is tied to, else the one an admin gave that
 * address to, which is tied to it from then on. An address handed to somebody else at the provider does not open the account
 * of whoever had it. Never the owner's: it is the way in when the provider is not.
 */
export function accountOfIdentity(who: Identity): { account: Account } | { problem: SsoProblem } {
  const open = (row: Row) => (row.disabled_at === null ? { account: getAccount(row.id)! } : { problem: "disabled" as const });
  const tied = one("sso_issuer = ? AND sso_subject = ? AND id <> 'owner'", who.issuer, who.subject);
  if (tied) return open(tied);
  if (who.email === null) return { problem: who.unverified ? "unverified" : "unknown" };
  const named = one("email = ? AND id <> 'owner'", who.email);
  if (!named) return { problem: "unknown" };
  if (named.disabled_at !== null) return { problem: "disabled" };
  if (named.sso_subject !== null && named.sso_issuer === who.issuer) return { problem: "taken" };
  db().prepare("UPDATE accounts SET sso_issuer = ?, sso_subject = ? WHERE id = ?").run(who.issuer, who.subject, named.id);
  return open(named);
}

// ---- Managing them ----------------------------------------------------------------------------

/** Another account already has that username or that address. */
export class TakenError extends Error {
  constructor(readonly field: "login" | "email") {
    super(field === "login" ? "That username is taken" : "Another account has that address");
  }
}

function refuseTakenEmail(email: string | null, except?: string): void {
  const holder = email === null ? undefined : one("email = ?", email);
  if (holder && holder.id !== except) throw new TakenError("email");
}

export function createAccount(v: AccountValues, now: number = Date.now()): Account {
  if (accountByLogin(v.login)) throw new TakenError("login");
  refuseTakenEmail(v.email);
  const id = randomUUID();
  db()
    .prepare("INSERT INTO accounts (id, login, name, email, role, projects, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(id, v.login, v.name, v.email, v.role, v.projects === null ? null : JSON.stringify(v.projects), now);
  return getAccount(id)!;
}

/**
 * Changes what an account is and may do. The username stays: the logs name the account by it. Another address unties the
 * identity it had at the provider, and ends the sessions that one opened: the next sign-in there ties the new one. False for the owner and for one that
 * is gone.
 */
export function updateAccount(id: string, v: Omit<AccountValues, "login">): boolean {
  refuseTakenEmail(v.email, id);
  const before = one("id = ? AND id <> 'owner'", id);
  if (!before) return false;
  return inTransaction(() => {
    if (before.sso_subject !== null && before.email !== v.email) {
      db().prepare("UPDATE accounts SET sso_issuer = NULL, sso_subject = NULL WHERE id = ?").run(id);
      db().prepare("UPDATE sessions SET revoked_at = ? WHERE account_id = ? AND method = 'sso' AND revoked_at IS NULL").run(Date.now(), id);
    }
    db()
      .prepare("UPDATE accounts SET name = ?, email = ?, role = ?, projects = ? WHERE id = ?")
      .run(v.name, v.email, v.role, v.projects === null ? null : JSON.stringify(v.projects), id);
    return true;
  });
}

/** Signs an account out everywhere and drops what would let it in again half-way: its sessions, sign-ins under way and link. */
function endAccess(id: string, now: number): void {
  db().prepare("UPDATE sessions SET revoked_at = ? WHERE account_id = ? AND revoked_at IS NULL").run(now, id);
  db().prepare("DELETE FROM pending_logins WHERE account_id = ?").run(id);
  db().prepare("DELETE FROM account_links WHERE account_id = ?").run(id);
}

function inTransaction<T>(run: () => T): T {
  const conn = db();
  conn.exec("BEGIN IMMEDIATE");
  try {
    const value = run();
    conn.exec("COMMIT");
    return value;
  } catch (err) {
    conn.exec("ROLLBACK");
    throw err;
  }
}

export function setAccountDisabled(id: string, disabled: boolean, now: number = Date.now()): boolean {
  return inTransaction(() => {
    const changed = db().prepare("UPDATE accounts SET disabled_at = ? WHERE id = ? AND id <> 'owner'").run(disabled ? now : null, id);
    if (Number(changed.changes) !== 1) return false;
    if (disabled) endAccess(id, now);
    return true;
  });
}

/** Removes an account with its factors, sessions and links (ON DELETE CASCADE). What it did stays in the logs. */
export function deleteAccount(id: string): boolean {
  return Number(db().prepare("DELETE FROM accounts WHERE id = ? AND id <> 'owner'").run(id).changes) === 1;
}

/** Takes the second factors of an account away, for someone who lost them: the password is then enough until a new one is set up. */
export function clearFactors(id: string, now: number = Date.now()): boolean {
  if (id === OWNER) return false;
  return inTransaction(() => {
    db().prepare("DELETE FROM account_factors WHERE account_id = ?").run(id);
    db().prepare("DELETE FROM recovery_codes WHERE account_id = ?").run(id);
    db().prepare("DELETE FROM passkeys WHERE account_id = ?").run(id);
    endAccess(id, now);
    return true;
  });
}

// ---- The link that sets a password -------------------------------------------------------------

const digest = (token: string): string => createHash("sha256").update(token).digest("hex");

/** Makes the one link of an account (an earlier one stops working) and gives its token: the one place it is ever seen. */
export function issueLink(accountId: string, now: number = Date.now()): string {
  if (accountId === OWNER) throw new Error("the owner's password is not set by a link");
  const token = randomBytes(32).toString("base64url");
  db()
    .prepare(
      `INSERT INTO account_links (account_id, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (account_id) DO UPDATE SET token_hash = excluded.token_hash, created_at = excluded.created_at, expires_at = excluded.expires_at`,
    )
    .run(accountId, digest(token), now, now + LINK_TTL_MS);
  return token;
}

/** The account a link is for, while the link works and the account may be used. */
export function accountOfLink(token: string, now: number = Date.now()): Account | null {
  const row = db().prepare("SELECT account_id FROM account_links WHERE token_hash = ? AND expires_at > ?").get(digest(token), now) as { account_id: string } | undefined;
  return row ? activeAccount(row.account_id) : null;
}

/** When the link of each account that has one stops working. */
export function openLinks(now: number = Date.now()): Map<string, number> {
  const rows = db().prepare("SELECT account_id, expires_at FROM account_links WHERE expires_at > ?").all(now) as { account_id: string; expires_at: number }[];
  return new Map(rows.map((r) => [r.account_id, r.expires_at]));
}

/** Spends the link and stores the password in one transaction, and ends every session the old password opened. Null when the link no longer works. */
export function setPasswordByLink(token: string, hash: string, now: number = Date.now()): Account | null {
  return inTransaction(() => {
    const account = accountOfLink(token, now);
    if (!account || account.id === OWNER) return null;
    db().prepare("UPDATE accounts SET password_hash = ? WHERE id = ?").run(hash, account.id);
    endAccess(account.id, now);
    return getAccount(account.id);
  });
}

/** Changes the password from inside; the session that asked stays. False for the owner, whose password lives elsewhere. */
export function changePassword(id: string, hash: string, keepSession: string, now: number = Date.now()): boolean {
  return inTransaction(() => {
    if (Number(db().prepare("UPDATE accounts SET password_hash = ? WHERE id = ? AND id <> 'owner'").run(hash, id).changes) !== 1) return false;
    db().prepare("UPDATE sessions SET revoked_at = ? WHERE account_id = ? AND revoked_at IS NULL AND id <> ?").run(now, id, keepSession);
    db().prepare("DELETE FROM pending_logins WHERE account_id = ?").run(id);
    db().prepare("DELETE FROM account_links WHERE account_id = ?").run(id);
    return true;
  });
}
