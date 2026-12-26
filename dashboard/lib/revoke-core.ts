import type { DatabaseSync } from "node:sqlite";

// "Revoke all access", after a suspected leak: every way of being let in that was handed out and can be taken back. It
// takes the database and imports nothing else, because scripts/revoke-access.ts runs it from the command line, where the
// dashboard itself may not be reachable. Passwords, second factors and passkeys are not handed out here and stay.

export interface Revoked {
  sessions: number;
  tokens: number;
  logins: number;
  links: number;
  codes: number;
}

export interface RevokeOptions {
  /** The session of whoever asks, which stays; null from the command line. */
  keepSessionId: string | null;
  /** Where it was asked from, for the audit entries. */
  origin: string;
  ip?: string;
  now?: number;
}

export function revokeAccess(db: DatabaseSync, options: RevokeOptions): Revoked {
  const now = options.now ?? Date.now();
  db.exec("BEGIN IMMEDIATE");
  try {
    const changed = (sql: string, ...args: (number | string | null)[]) => Number(db.prepare(sql).run(...args).changes);
    const revoked: Revoked = {
      sessions: changed("UPDATE sessions SET revoked_at = ? WHERE revoked_at IS NULL AND expires_at > ? AND id IS NOT ?", now, now, options.keepSessionId),
      tokens: changed("UPDATE api_tokens SET revoked_at = ? WHERE revoked_at IS NULL AND expires_at > ?", now, now),
      // Someone who has the password and is at the second factor.
      logins: changed("DELETE FROM pending_logins"),
      // Links that would set the password of an account.
      links: changed("DELETE FROM account_links WHERE expires_at > ?", now),
      // Codes that would add a machine or update its agent and were not used yet.
      codes: changed("DELETE FROM relay_codes WHERE used_at IS NULL AND expires_at > ?", now),
    };
    const audit = db.prepare("INSERT INTO audit_log (at, event, detail, ip, actor) VALUES (?, ?, ?, ?, NULL)");
    const parts: [string, number][] = [
      ["access_sessions_revoked", revoked.sessions],
      ["access_tokens_revoked", revoked.tokens],
      ["access_logins_dropped", revoked.logins],
      ["access_links_dropped", revoked.links],
      ["access_codes_dropped", revoked.codes],
    ];
    for (const [event, count] of parts) audit.run(now, event, `${count} (${options.origin})`, options.ip ?? null);
    db.exec("COMMIT");
    return revoked;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

/** What was revoked, one line per part. */
export function revokedLines(r: Revoked): string[] {
  const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
  return [
    `${n(r.sessions, "session", "sessions")} signed out`,
    `${n(r.tokens, "API token", "API tokens")} revoked`,
    `${n(r.logins, "sign-in under way", "sign-ins under way")} dropped`,
    `${n(r.links, "unused password link", "unused password links")} dropped`,
    `${n(r.codes, "unused enrolment code", "unused enrolment codes")} dropped`,
  ];
}
