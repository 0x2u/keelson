import "server-only";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { decrypt, encrypt } from "@/lib/crypto";
import type { LastTest, StoredConnection } from "@/lib/connections-core";
import { db } from "@/lib/db";

// The library of connections in the dashboard's database: the non-secret half as JSON, the secret half as one JSON object
// encrypted with the master key (lib/crypto.ts). The secrets leave this module only through `secrets()`, for the two things that
// need them: pushing them to a server and using them (a test, a GitHub call). Nothing else reads them, and no listing carries
// more than their names.

export class DuplicateConnectionError extends Error {
  constructor(ref: string) {
    super(`there is already a connection ${ref}`);
    this.name = "DuplicateConnectionError";
  }
}

export interface NewConnection {
  type: string;
  name: string;
  scope: StoredConnection["scope"];
  fields: Record<string, string>;
  secrets: Record<string, string>;
}

export interface ConnectionPatch {
  /** Replaces the whole non-secret half. */
  fields?: Record<string, string>;
  /** Sets or replaces these secret fields and keeps the others. */
  secrets?: Record<string, string>;
  /** Replaces the list of servers. */
  assigned?: string[];
}

export interface ConnectionStore {
  list(): StoredConnection[];
  get(type: string, name: string): StoredConnection | undefined;
  /** The decrypted secret half. Empty when there is none. */
  secrets(type: string, name: string): Record<string, string>;
  create(input: NewConnection): StoredConnection;
  /** Undefined when there is no such connection. Fields and secrets bump the time of the last change; the assignment does not. */
  update(type: string, name: string, patch: ConnectionPatch): StoredConnection | undefined;
  recordTest(type: string, name: string, test: LastTest): void;
  delete(type: string, name: string): boolean;
}

type Row = Record<string, unknown>;

const COLUMNS = "id, name, type, scope, fields_json, secrets_enc, assigned_servers_json, last_test_json, created_at, updated_at";

function parseObject(text: unknown): Record<string, string> {
  if (typeof text !== "string") return {};
  const value: unknown = JSON.parse(text);
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter((e): e is [string, string] => typeof e[1] === "string"));
}

/** The names of the secret fields without keeping the values around longer than this call. */
function secretNamesOf(enc: unknown): string[] {
  if (typeof enc !== "string") return [];
  return Object.keys(parseObject(decrypt(enc))).sort();
}

function parseTest(text: unknown): LastTest | undefined {
  if (typeof text !== "string") return undefined;
  const v = JSON.parse(text) as Partial<LastTest>;
  return typeof v.at === "number" && typeof v.ok === "boolean" ? { at: v.at, ok: v.ok, ...(v.reason ? { reason: v.reason } : {}) } : undefined;
}

function toStored(row: Row): StoredConnection {
  const assigned: unknown = JSON.parse(String(row.assigned_servers_json));
  const lastTest = parseTest(row.last_test_json);
  return {
    id: String(row.id),
    type: String(row.type),
    name: String(row.name),
    scope: row.scope === "dashboard" ? "dashboard" : "agent",
    fields: parseObject(row.fields_json),
    secretNames: secretNamesOf(row.secrets_enc),
    assigned: Array.isArray(assigned) ? assigned.filter((s): s is string => typeof s === "string") : [],
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    ...(lastTest ? { lastTest } : {}),
  };
}

/** The store over a database; the dashboard's own unless a test brings one. */
export function sqliteConnectionStore(database: DatabaseSync = db()): ConnectionStore {
  const select = (type: string, name: string): Row | undefined => database.prepare(`SELECT ${COLUMNS} FROM connections WHERE type = ? AND name = ?`).get(type, name);

  return {
    list: () => database.prepare(`SELECT ${COLUMNS} FROM connections ORDER BY type, name`).all().map(toStored),

    get: (type, name) => {
      const row = select(type, name);
      return row ? toStored(row) : undefined;
    },

    secrets: (type, name) => {
      const row = database.prepare("SELECT secrets_enc FROM connections WHERE type = ? AND name = ?").get(type, name);
      return typeof row?.secrets_enc === "string" ? parseObject(decrypt(row.secrets_enc)) : {};
    },

    create: (input) => {
      const now = Date.now();
      const id = randomUUID();
      try {
        database
          .prepare("INSERT INTO connections (id, name, type, scope, fields_json, secrets_enc, assigned_servers_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, '[]', ?, ?)")
          .run(id, input.name, input.type, input.scope, JSON.stringify(input.fields), Object.keys(input.secrets).length > 0 ? encrypt(JSON.stringify(input.secrets)) : null, now, now);
      } catch (err) {
        if (err instanceof Error && /UNIQUE/.test(err.message)) throw new DuplicateConnectionError(`${input.type}/${input.name}`);
        throw err;
      }
      return toStored(select(input.type, input.name) as Row);
    },

    update: (type, name, patch) => {
      const row = select(type, name);
      if (!row) return undefined;
      const sets: string[] = [];
      const values: (string | number | null)[] = [];
      if (patch.fields !== undefined) {
        sets.push("fields_json = ?");
        values.push(JSON.stringify(patch.fields));
      }
      if (patch.secrets !== undefined && Object.keys(patch.secrets).length > 0) {
        const merged = { ...(typeof row.secrets_enc === "string" ? parseObject(decrypt(row.secrets_enc)) : {}), ...patch.secrets };
        sets.push("secrets_enc = ?");
        values.push(encrypt(JSON.stringify(merged)));
      }
      if (sets.length > 0) {
        sets.push("updated_at = ?");
        values.push(Date.now());
      }
      if (patch.assigned !== undefined) {
        sets.push("assigned_servers_json = ?");
        values.push(JSON.stringify([...new Set(patch.assigned)].sort()));
      }
      if (sets.length > 0) database.prepare(`UPDATE connections SET ${sets.join(", ")} WHERE type = ? AND name = ?`).run(...values, type, name);
      return toStored(select(type, name) as Row);
    },

    recordTest: (type, name, test) => {
      database.prepare("UPDATE connections SET last_test_json = ? WHERE type = ? AND name = ?").run(JSON.stringify(test), type, name);
    },

    delete: (type, name) => Number(database.prepare("DELETE FROM connections WHERE type = ? AND name = ?").run(type, name).changes) > 0,
  };
}
