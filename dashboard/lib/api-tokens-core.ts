import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { OpScope } from "@/lib/ops/context";

// API tokens, without the database: the format, the hash, what a token may do. See lib/api-tokens.ts for the storage
// and lib/api-v1.ts for the request check.

/** What a token may do: the scopes of an operation (lib/ops/context), each one covering the ones before it. */
export type ApiScope = OpScope;

/** From the least to the most: a token of a scope may do what the scopes before it may. */
export const SCOPES = ["read", "deploy", "config"] as const satisfies readonly ApiScope[];

/** What each scope allows, for the page that creates tokens and for the error of a refused call. */
export const SCOPE_HELP: Record<ApiScope, string> = {
  read: "Read: everything the dashboard shows (servers, projects, services, deployments, logs, jobs, databases, previews, proxy), and nothing it changes.",
  deploy: "Deploy: read, plus deploying, rolling back, promoting, approving and cancelling deployments, starting and stopping services, running jobs and backups, and previews. It cannot edit configuration or secrets.",
  config: "Config: deploy, plus editing the files of the server and of projects, deleting a project, and writing secrets.",
};

/** The name of each scope for people: what it lets the token do, in a few words. */
export const SCOPE_LABEL: Record<ApiScope, string> = {
  read: "Read",
  deploy: "Read and deploy",
  config: "Read, deploy and edit configuration",
};

export const isScope = (value: string): value is ApiScope => (SCOPES as readonly string[]).includes(value);

export const TOKEN_PREFIX = "kst_";
/** "kst_" and 32 random bytes in base64url: 43 characters. */
const TOKEN_PATTERN = /^kst_[A-Za-z0-9_-]{43}$/;
/** What the list shows to recognise a token: "kst_" and the first four characters of the secret part. */
export const PREFIX_LENGTH = 8;

export const DEFAULT_EXPIRY_DAYS = 30;
export const MAX_EXPIRY_DAYS = 365;
export const DAY_MS = 24 * 60 * 60 * 1000;
export const NAME_MAX = 60;

export function generateToken(): string {
  return TOKEN_PREFIX + randomBytes(32).toString("base64url");
}

/** The only form in which a token is stored and looked up: the hex SHA-256 of the whole token. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function tokenPrefix(token: string): string {
  return token.slice(0, PREFIX_LENGTH);
}

/** The token in an `Authorization: Bearer` header, or null when the header is missing or is not a Keelson token. */
export function parseBearer(header: string | null): string | null {
  if (header === null) return null;
  const match = /^Bearer ([^\s]+)$/i.exec(header.trim());
  if (!match) return null;
  return TOKEN_PATTERN.test(match[1]) ? match[1] : null;
}

/** Compares two hex hashes without leaking where they differ. */
export function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** A token as stored (never the secret itself). */
export interface ApiToken {
  id: string;
  name: string;
  prefix: string;
  scope: ApiScope;
  /** Server ids the token is limited to; null = every server. */
  servers: string[] | null;
  /** Names of the projects the token is limited to; null = every project. */
  projects: string[] | null;
  createdAt: number;
  expiresAt: number;
  lastUsedAt: number | null;
  lastUsedIp: string | null;
  revokedAt: number | null;
}

export type TokenStatus = "active" | "expired" | "revoked";

export function tokenStatus(t: Pick<ApiToken, "expiresAt" | "revokedAt">, now: number): TokenStatus {
  if (t.revokedAt !== null) return "revoked";
  return t.expiresAt <= now ? "expired" : "active";
}

export type Refusal = { ok: true } | { ok: false; reason: string };

/** Whether a token may do something needing `scope` (each scope covers the ones before it), on `serverId` when the call is about one. */
export function tokenAllows(t: Pick<ApiToken, "scope" | "servers">, scope: ApiScope, serverId?: string): Refusal {
  if (SCOPES.indexOf(t.scope) < SCOPES.indexOf(scope)) return { ok: false, reason: `this token has the ${t.scope} scope; this needs the ${scope} scope` };
  if (serverId !== undefined && !canSee(t, serverId)) return { ok: false, reason: "this token is not allowed on that server" };
  return { ok: true };
}

/** Whether a server is among those a token may see: the registry filtered by its server list. */
export const canSee = (t: Pick<ApiToken, "servers">, serverId: string): boolean => t.servers === null || t.servers.includes(serverId);

export interface NewTokenInput {
  name: string;
  scope: string;
  /** null or empty = every server. */
  servers: string[] | null;
  /** null or empty = every project. */
  projects: string[] | null;
  days: number;
}

export interface NewTokenValues {
  name: string;
  scope: ApiScope;
  servers: string[] | null;
  projects: string[] | null;
  days: number;
}

/** A project's name, as the agent accepts it. */
const PROJECT = /^[a-z0-9][a-z0-9_-]{0,62}$/;

/** The validated values, or the message to show. Server ids are checked against the registry by the caller. */
export function validateNewToken(input: NewTokenInput): { ok: true; values: NewTokenValues } | { ok: false; error: string } {
  const name = input.name.trim();
  if (name.length < 1 || name.length > NAME_MAX) return { ok: false, error: `The name must be between 1 and ${NAME_MAX} characters.` };
  if (/[\u0000-\u001f\u007f]/.test(name)) return { ok: false, error: "The name cannot contain control characters." };
  if (!isScope(input.scope)) return { ok: false, error: "Choose read, deploy or config." };
  if (!Number.isInteger(input.days) || input.days < 1 || input.days > MAX_EXPIRY_DAYS) {
    return { ok: false, error: `The expiry must be a whole number of days between 1 and ${MAX_EXPIRY_DAYS}.` };
  }
  const servers = input.servers === null || input.servers.length === 0 ? null : [...new Set(input.servers)];
  const projects = input.projects === null || input.projects.length === 0 ? null : [...new Set(input.projects)];
  if (projects?.some((p) => !PROJECT.test(p))) return { ok: false, error: "One of the projects is not the name of a project." };
  // What a project's file may say reaches further than the project: volumes, networks, the connections of the server.
  if (projects && input.scope === "config") return { ok: false, error: "A token limited to some projects can read or deploy: editing configuration needs every project." };
  return { ok: true, values: { name, scope: input.scope, servers, projects, days: input.days } };
}
