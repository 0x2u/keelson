import type { OpScope } from "@/lib/ops/context";
import { passwordProblem } from "@/lib/password-rules";

// Who may do what. Pure: the database is in lib/accounts.ts, the request in lib/session.ts.

/** The account the dashboard starts with: its password is the one of the first run (or of the environment), and it can never be removed, disabled or lowered. */
export const OWNER = "owner";

/** read: sees; deploy: also deploys, rolls back, restarts, runs jobs; admin: everything, accounts included. */
export type Role = "read" | "deploy" | "admin";

export const ROLES: readonly Role[] = ["read", "deploy", "admin"];

const RANK: Record<Role, number> = { read: 0, deploy: 1, admin: 2 };

export const ROLE_LABELS: Record<Role, string> = { read: "Viewer", deploy: "Deployer", admin: "Admin" };

export const ROLE_DETAILS: Record<Role, string> = {
  read: "Sees projects, deployments and logs. Changes nothing.",
  deploy: "Also deploys, rolls back, restarts services and runs jobs.",
  admin: "Everything: configuration, secrets, servers, settings and accounts.",
};

/** What a role is worth for an operation (lib/ops): the scopes an API token has. */
export const ROLE_SCOPE: Record<Role, OpScope> = { read: "read", deploy: "deploy", admin: "config" };

export interface Account {
  id: string;
  /** What is typed to sign in, and what the audit log and the servers are told. */
  login: string;
  name: string;
  email: string | null;
  role: Role;
  /** The projects the account is held to; null = all of them. An admin is never limited. */
  projects: string[] | null;
  createdAt: number;
  disabledAt: number | null;
  lastLoginAt: number | null;
  hasPassword: boolean;
  /** Signs in through the identity provider. */
  sso: boolean;
}

/** What a page or an action asks of the account. Nothing said means an admin: what is not opened on purpose stays closed. */
export interface Need {
  role?: Role;
  /** The project it is about; "any" for something that shows each account its own projects. Not said: about the server or the dashboard, closed to an account held to some projects. */
  project?: string;
}

export const ANY_PROJECT = "any";

export type Access = "ok" | "role" | "project";

type Who = Pick<Account, "role" | "projects">;

export function accessOf(account: Who, need: Need): Access {
  if (RANK[account.role] < RANK[need.role ?? "admin"]) return "role";
  if (account.projects === null || need.project === ANY_PROJECT) return "ok";
  return need.project !== undefined && account.projects.includes(need.project) ? "ok" : "project";
}

export const mayRole = (account: Pick<Who, "role">, role: Role): boolean => RANK[account.role] >= RANK[role];
export const maySee = (account: Pick<Who, "projects">, project: string): boolean => account.projects === null || account.projects.includes(project);

/** What the audit log and a server's own log call an account; undefined for the owner, who is "the operator" there. */
export const actorOfAccount = (account: Pick<Account, "id" | "login">): string | undefined => (account.id === OWNER ? undefined : account.login);

const LOGIN = /^[a-z0-9](?:[a-z0-9._-]{0,38}[a-z0-9])?$/;
/** Names the logs already give a meaning to. */
const RESERVED = new Set([OWNER, "dashboard", "operator", "system", "keelson", "agent", "schedule", "push", "webhook", ANY_PROJECT]);
const EMAIL = /^[^\s@<>"]{1,64}@[a-z0-9.-]{1,190}\.[a-z]{2,24}$/i;

export interface AccountInput {
  login: string;
  name: string;
  email: string;
  role: string;
  /** Null = all projects. */
  projects: string[] | null;
}

export type AccountErrors = Partial<Record<keyof AccountInput, string>>;

export interface AccountValues {
  login: string;
  name: string;
  email: string | null;
  role: Role;
  projects: string[] | null;
}

/** Checks what the form sent and gives it back clean. */
export function checkAccount(input: AccountInput): { ok: true; value: AccountValues } | { ok: false; errors: AccountErrors } {
  const errors: AccountErrors = {};
  const login = input.login.trim().toLowerCase();
  if (login === "") errors.login = "Enter a username";
  else if (!LOGIN.test(login)) errors.login = "Lowercase letters, digits, dots, dashes and underscores, 40 at most";
  else if (RESERVED.has(login)) errors.login = "That name is reserved: choose another";
  const name = input.name.trim();
  if (name.length > 80 || /[\u0000-\u001f\u007f]/.test(name)) errors.name = "80 characters at most, on one line";
  const email = input.email.trim().toLowerCase();
  if (email !== "" && !EMAIL.test(email)) errors.email = "That is not an email address";
  const role = ROLES.find((r) => r === input.role);
  if (!role) errors.role = "Choose a role";
  const projects = input.projects === null ? null : [...new Set(input.projects.map((p) => p.trim()).filter((p) => p !== ""))].sort();
  if (projects !== null) {
    if (role === "admin") errors.projects = "An admin sees every project: choose another role to limit the account";
    else if (projects.length === 0) errors.projects = "Choose at least one project";
    else if (projects.length > 200 || projects.some((p) => p.length > 100)) errors.projects = "Too many projects";
  }
  if (Object.keys(errors).length > 0 || !role) return { ok: false, errors };
  return { ok: true, value: { login, name: name || login, email: email || null, role, projects } };
}

/** How long the link that sets an account's password works. */
export const LINK_TTL_MS = 3 * 24 * 60 * 60 * 1000;
/** Longer than anyone types: hashing is not for a megabyte of it. */
const MAX_PASSWORD = 256;

export interface NewPasswordErrors {
  password?: string;
  confirm?: string;
}

/** What is wrong with a new password typed twice, by field; null when it can be stored. */
export function passwordError(password: string, confirm: string): NewPasswordErrors | null {
  const problem = passwordProblem(password);
  if (problem) return { password: problem };
  if (password.length > MAX_PASSWORD) return { password: `Use at most ${MAX_PASSWORD} characters` };
  if (password !== confirm) return { confirm: "The two passwords are not the same" };
  return null;
}

/** What the agents are told of who asks: the username, "dashboard" for the owner. */
export const agentActorOf = (account: Pick<Account, "id" | "login">): string => actorOfAccount(account) ?? "dashboard";
