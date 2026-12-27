import type { ConnectionType, ConnectionView, ConnField, FieldKind, ProbeFailure, Ref } from "@/contract/types";

// The rules of the library of connections, pure: how a form is derived from the registry the agent publishes
// (GET /v2/capabilities, `connection_types`), how the non-secret half is validated, the block a connection becomes in a
// server's file, what uses a connection, and whether each server holds what the dashboard pushed. lib/connections-store.ts keeps
// the rows, lib/ops/connections.ts acts, the components only render what is decided here. Adding a type on the agent's side
// adds its form here without a line of TypeScript: nothing below names a type except the two free ones, whose fields are not
// fixed by the registry.

/** A connection's name inside its type: the agent's name pattern (model.NamePattern). */
export const CONNECTION_NAME = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const TYPE_NAME = /^[a-z][a-z0-9_]*$/;
/** What a variable of a free connection is called (model.EnvNamePattern), with the agent's length limit. */
const VARIABLE_NAME = /^[A-Z_][A-Z0-9_]*$/;
const VARIABLE_NAME_MAX = 128;
/** The agent's limits on one stored value and on the number of values of a connection. */
const VALUE_MAX_BYTES = 32 << 10;
export const MAX_VALUES = 200;

/** The one secret field of a `token` connection (secrets.TokenField). */
export const TOKEN_FIELD = "value";

export const connectionRef = (type: string, name: string): string => `${type}/${name}`;

/** "telegram/ops" as its two parts; null for anything that is not one. */
export function splitConnectionRef(ref: string): { type: string; name: string } | null {
  const at = ref.indexOf("/");
  if (at < 0) return null;
  const type = ref.slice(0, at);
  const name = ref.slice(at + 1);
  return TYPE_NAME.test(type) && CONNECTION_NAME.test(name) ? { type, name } : null;
}

// ---- The form, from the registry --------------------------------------------------------------------------------------

export type InputKind = "text" | "url" | "number" | "duration" | "checkbox" | "secret";

export interface FormField {
  name: string;
  label: string;
  secret: boolean;
  required: boolean;
  kind: FieldKind;
  /** How the field is entered. A secret is always a masked input. */
  input: InputKind;
  pattern?: string;
  /** The variable the field becomes in a service that uses the connection, shown as help. */
  env?: string;
  /** Whether the value spans lines (a PEM key): entered in a text area, never a single-line input that would drop the newlines. */
  multiline?: boolean;
  /** A line under the field, for what its name does not say. */
  hint?: string;
}

/** What a form for one type is made of. `free` types take the operator's own variables: their fields are not in the registry. */
export interface FormModel {
  type: string;
  summary: string;
  scope: ConnectionType["scope"];
  /** "variables": any number of named values, each secret or not. "token": one secret value. null: the fields below. */
  free: "variables" | "token" | null;
  fields: FormField[];
}

/** A field's label: its name as words ("chat_id" is "Chat id"). */
export function labelOf(name: string): string {
  const words = name.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const INPUT: Record<FieldKind, InputKind> = { string: "text", url: "url", int: "number", duration: "duration", bool: "checkbox" };

/** The fields whose value is a PEM document. */
const MULTILINE_FIELDS: Record<string, true> = { private_key: true };

/** What a field's name does not say, by "<type>.<field>". A type not listed here has its form all the same. */
const FIELD_HINTS: Record<string, string> = {
  "telegram.thread_id": "The number of a topic of a forum group; empty writes to the group itself.",
  "slack_webhook.url": "The incoming webhook's address, from your Slack app's Incoming Webhooks page. Anyone who has it can write to the channel.",
  "s3.endpoint": "Paste the address your provider shows for the bucket. The region and the bucket are read from it.",
  "s3.region": "R2: auto. A store without regions: leave it empty.",
  "s3.prefix": "A folder of the bucket. Give each server its own if two of them run a project of the same name.",
  "smtp.port": "587 by default. 465 is encrypted from the start; the others use STARTTLS.",
  "smtp.from": "The sender's address. The username when it is one.",
  "smtp.to": "Who receives the alerts, separated by commas. Needed to use it as a notification channel.",
};

function formField(type: string, f: ConnField): FormField {
  const hint = FIELD_HINTS[`${type}.${f.name}`];
  return {
    name: f.name,
    label: labelOf(f.name),
    secret: f.secret,
    required: f.required,
    kind: f.kind,
    input: f.secret ? "secret" : INPUT[f.kind],
    ...(f.pattern ? { pattern: f.pattern } : {}),
    ...(f.env ? { env: f.env } : {}),
    ...(Object.hasOwn(MULTILINE_FIELDS, f.name) ? { multiline: true } : {}),
    ...(hint ? { hint } : {}),
  };
}

// ---- The types the dashboard itself owns --------------------------------------------------------------------------------

const optional = (name: string, secret: boolean, pattern?: string): ConnField => ({ name, secret, required: false, kind: "string", ...(pattern ? { pattern } : {}) });

/**
 * GitHub and Cloudflare are connections of the dashboard's scope: only this dashboard uses them and no agent ever receives
 * one, so what they hold is decided here, not by the registry an agent publishes (which must also be reachable for the
 * operator to be able to add them). A GitHub connection is a personal token, a GitHub App (its id, slug and private key) or
 * the secret a repository's webhook signs with, or any of these together: every field is optional and the code that uses
 * the connection says which it needs. The agent's own registry still wins for any other type.
 */
const DASHBOARD_TYPES: readonly ConnectionType[] = [
  {
    name: "github",
    summary: "a GitHub account or App, for sources and webhooks",
    scope: "dashboard",
    probe: false,
    slots: ["source"],
    fields: [
      optional("account", false),
      optional("account_type", false),
      optional("app_id", false, "^[0-9]{1,20}$"),
      optional("app_slug", false, "^[a-z0-9][a-z0-9-]{0,38}$"),
      optional("app_name", false),
      optional("token", true),
      optional("private_key", true),
      optional("webhook_secret", true),
    ],
  },
  {
    name: "cloudflare",
    summary: "a Cloudflare API token, for DNS and caches",
    scope: "dashboard",
    probe: false,
    slots: ["route_dns"],
    fields: [optional("account_id", false), optional("token_id", false), optional("expires_on", false), { name: "token", secret: true, required: true, kind: "string" }],
  },
];

/** The registry the forms and the operations use: the agent's types, with the dashboard-owned ones as the dashboard defines them. */
export function withDashboardTypes(agentTypes: readonly ConnectionType[]): ConnectionType[] {
  const owned = new Set(DASHBOARD_TYPES.map((t) => t.name));
  return [...agentTypes.filter((t) => !owned.has(t.name)), ...DASHBOARD_TYPES];
}

/** The form of a type: secret fields last, so the visible ones come first; otherwise in the registry's order. */
export function formModel(type: ConnectionType): FormModel {
  const base = { type: type.name, summary: type.summary, scope: type.scope };
  if (type.free && type.name === "token") return { ...base, free: "token", fields: [{ name: TOKEN_FIELD, label: "Value", secret: true, required: true, kind: "string", input: "secret" }] };
  if (type.free) return { ...base, free: "variables", fields: [] };
  const fields = type.fields.map((f) => formField(type.name, f));
  return { ...base, free: null, fields: [...fields.filter((f) => !f.secret), ...fields.filter((f) => f.secret)] };
}

// ---- Validation of what the form sends ----------------------------------------------------------------------------------

export interface FieldIssue {
  /** The field, or "name", or "" for the whole input. */
  field: string;
  message: string;
}

const DURATION = /^(?:\d+(?:\.\d+)?(?:ns|us|µs|ms|s|m|h|d))+$/;

function urlOk(text: string): boolean {
  try {
    const u = new URL(text);
    return (u.protocol === "http:" || u.protocol === "https:") && u.host !== "";
  } catch {
    return false;
  }
}

/** The problem with one non-secret value of a field of this kind, or undefined. Mirrors the agent's check of server.yaml. */
function valueProblem(f: ConnField, value: string): string | undefined {
  if (value === "") return `${labelOf(f.name)} must not be empty.`;
  switch (f.kind) {
    case "url":
      if (!urlOk(value)) return `${labelOf(f.name)} must be an http(s) address.`;
      break;
    case "int":
      if (!/^\d+$/.test(value)) return `${labelOf(f.name)} must be a whole number.`;
      break;
    case "duration":
      if (!DURATION.test(value) || /^0+(?:\.0+)?[a-zµ]+$/.test(value)) return `${labelOf(f.name)} must be a duration such as 5m.`;
      break;
    case "bool":
      if (value !== "true" && value !== "false") return `${labelOf(f.name)} must be true or false.`;
      break;
    default:
      break;
  }
  if (f.pattern) {
    try {
      if (!new RegExp(f.pattern).test(value)) return `${labelOf(f.name)} does not have the expected format.`;
    } catch {
      // A pattern this engine cannot read is the agent's to apply: it will answer if the value is wrong.
    }
  }
  return undefined;
}

/** The problems of a connection's name. */
export function nameIssues(name: string): FieldIssue[] {
  if (CONNECTION_NAME.test(name)) return [];
  return [{ field: "name", message: "A name is lower case letters, digits, dashes and underscores, and starts with a letter or a digit (63 characters at most)." }];
}

function variableIssues(entries: Readonly<Record<string, string>>, secret: boolean): FieldIssue[] {
  const out: FieldIssue[] = [];
  for (const [name, value] of Object.entries(entries)) {
    if (!VARIABLE_NAME.test(name) || name.length > VARIABLE_NAME_MAX) out.push({ field: name, message: `${name} is not a variable name: upper case letters, digits and underscores, not starting with a digit.` });
    else if (value === "") out.push({ field: name, message: `${name} must not be empty.` });
    else if (secret && (Buffer.byteLength(value) > VALUE_MAX_BYTES || value.includes("\0"))) out.push({ field: name, message: `${name} is too long or contains a NUL character.` });
  }
  return out;
}

/**
 * Validates the non-secret half of a connection (`fields`) against its type: no unknown field, the required ones present, each
 * value of the kind it declares. For a free type `fields` are the non-secret variables.
 */
export function validateFields(type: ConnectionType, fields: Readonly<Record<string, string>>): FieldIssue[] {
  if (type.free) return type.name === "token" ? (Object.keys(fields).length > 0 ? [{ field: "", message: "A token connection holds one secret value and nothing else." }] : []) : variableIssues(fields, false);
  const out: FieldIssue[] = [];
  for (const name of Object.keys(fields)) {
    const f = type.fields.find((x) => x.name === name);
    if (!f) out.push({ field: name, message: `${labelOf(name)} is not a field of a ${type.name} connection.` });
    else if (f.secret) out.push({ field: name, message: `${labelOf(name)} is a secret: it is kept encrypted, not as a plain field.` });
    else {
      const problem = valueProblem(f, fields[name]);
      if (problem) out.push({ field: name, message: problem });
    }
  }
  for (const f of type.fields) {
    if (!f.secret && f.required && (fields[f.name] ?? "") === "") out.push({ field: f.name, message: `${labelOf(f.name)} is required.` });
  }
  return out;
}

/**
 * Validates secret values being written. `required` says whether every required secret field must be given (the first write);
 * a later write may replace one field alone. A value the form left empty is not a value: the caller drops it before.
 */
export function validateSecrets(type: ConnectionType, secrets: Readonly<Record<string, string>>, required: boolean): FieldIssue[] {
  const out: FieldIssue[] = [];
  if (type.name === "token") {
    for (const name of Object.keys(secrets)) if (name !== TOKEN_FIELD) out.push({ field: name, message: "A token connection holds one value." });
    if (required && (secrets[TOKEN_FIELD] ?? "") === "") out.push({ field: TOKEN_FIELD, message: "The value is required." });
  } else if (type.free) {
    out.push(...variableIssues(secrets, true));
  }
  if (!type.free) {
    for (const [name, value] of Object.entries(secrets)) {
      const f = type.fields.find((x) => x.name === name);
      if (!f || !f.secret) out.push({ field: name, message: `${labelOf(name)} is not a secret field of a ${type.name} connection.` });
      else if (value === "") out.push({ field: name, message: `${labelOf(name)} must not be empty.` });
      else if (Buffer.byteLength(value) > VALUE_MAX_BYTES || value.includes("\0")) out.push({ field: name, message: `${labelOf(name)} is too long or contains a NUL character.` });
      else if (f.pattern) {
        try {
          if (!new RegExp(f.pattern).test(value)) out.push({ field: name, message: `${labelOf(name)} does not have the expected format.` });
        } catch {
          // see valueProblem
        }
      }
    }
    if (required) {
      for (const f of type.fields) if (f.secret && f.required && (secrets[f.name] ?? "") === "") out.push({ field: f.name, message: `${labelOf(f.name)} is required.` });
    }
  }
  return out;
}

/** The secret fields a type requires, by name. */
export function requiredSecrets(type: ConnectionType): string[] {
  if (type.name === "token") return [TOKEN_FIELD];
  return type.free ? [] : type.fields.filter((f) => f.secret && f.required).map((f) => f.name);
}

/** The names of the fields that are required and not there: what a connection still lacks before it can be used. */
export function missingOf(type: ConnectionType, fields: Readonly<Record<string, string>>, secretNames: readonly string[]): string[] {
  const out = requiredSecrets(type).filter((n) => !secretNames.includes(n));
  if (!type.free) for (const f of type.fields) if (!f.secret && f.required && (fields[f.name] ?? "") === "") out.push(f.name);
  return out.sort();
}

// ---- What a server's file gets -----------------------------------------------------------------------------------------

/**
 * The block under `connections.<type>/<name>` of server.yaml: the type and the non-secret half, never a secret. A variables
 * connection lists the names of its secret values (`keys`) and holds its plain ones under `values`; a token connection is
 * its type alone.
 */
export function serverBlock(type: ConnectionType, fields: Readonly<Record<string, string>>, secretNames: readonly string[]): Record<string, unknown> {
  if (type.free) {
    if (type.name === "token") return { type: type.name };
    const values = Object.fromEntries(Object.entries(fields).sort(([a], [b]) => a.localeCompare(b)));
    return { type: type.name, ...(secretNames.length > 0 ? { keys: [...secretNames].sort() } : {}), ...(Object.keys(values).length > 0 ? { values } : {}) };
  }
  const plain: Record<string, string> = {};
  for (const f of type.fields) if (!f.secret && (fields[f.name] ?? "") !== "") plain[f.name] = fields[f.name];
  return { type: type.name, ...plain };
}

// ---- What the library holds --------------------------------------------------------------------------------------------

/** The outcome of the last test of a connection, as it was recorded. */
export interface LastTest {
  at: number;
  ok: boolean;
  reason?: ProbeFailure;
}

/** A connection of the library, without its secrets: their names only. */
export interface StoredConnection {
  id: string;
  type: string;
  name: string;
  scope: ConnectionType["scope"];
  /** The non-secret half. For a free type, the plain variables. */
  fields: Record<string, string>;
  /** The names of the secret fields that have a value, sorted. */
  secretNames: string[];
  /** The servers it is pushed to (ids), for an agent-scope connection. */
  assigned: string[];
  createdAt: number;
  updatedAt: number;
  lastTest?: LastTest;
}

export const refOf = (c: Pick<StoredConnection, "type" | "name">): string => connectionRef(c.type, c.name);

// ---- Who uses a connection ---------------------------------------------------------------------------------------------

export interface ConnectionUser {
  serverId: string;
  serverName: string;
  ref: Ref;
  /** A service (or a publication or backup destination of one), a whole project (its notification channels), or the server itself. */
  kind: "service" | "project" | "server";
  /** A sentence's subject: "shop/web@production", "project shop", "server server-a". */
  label: string;
}

/** One entry of ConnectionView.used_by as a user. The empty parts of the reference say what kind of user it is. */
export function userOf(server: { id: string; name: string }, ref: Ref): ConnectionUser {
  const base = { serverId: server.id, serverName: server.name, ref };
  if (ref.project === "") return { ...base, kind: "server", label: `server ${server.name}` };
  if (ref.service === "") return { ...base, kind: "project", label: `project ${ref.project}` };
  return { ...base, kind: "service", label: `${ref.project}/${ref.service}@${ref.env}` };
}

// ---- Per-server state --------------------------------------------------------------------------------------------------

/**
 * Whether a server holds what the dashboard pushed to it:
 * - `current`: its fingerprint is the one the dashboard computes from the secrets it pushed;
 * - `stale`: it holds secrets and they differ (rotated since, or pushed by someone else);
 * - `absent`: it holds none;
 * - `unknown`: the server does not answer, so nothing can be said.
 */
export type ServerState = "current" | "stale" | "absent" | "unknown";

export function serverState(input: { reachable: boolean; view: Pick<ConnectionView, "fingerprint" | "secrets_set" | "defined"> | undefined; expected: string | undefined }): ServerState {
  if (!input.reachable) return "unknown";
  const { view } = input;
  // A connection with no secret to push (a webhook without a secret) has nothing to fingerprint: the server holds it once its file defines it.
  if (input.expected === undefined) return view?.defined ? "current" : "absent";
  const held = view !== undefined && (view.fingerprint ?? "") !== "" && view.secrets_set.length > 0;
  if (!held) return "absent";
  return view.fingerprint === input.expected ? "current" : "stale";
}

export const STATE_LABEL: Record<ServerState, string> = { current: "Up to date", stale: "Out of date", absent: "Absent", unknown: "Unknown" };

export interface ServerPresence {
  id: string;
  name: string;
  reachable: boolean;
  /** What the server reports for this connection, if anything. */
  view?: ConnectionView;
  /** What the dashboard computes the server should hold; undefined for a connection that has no secret. */
  expected?: string;
}

export interface RowServer {
  id: string;
  name: string;
  state: ServerState;
  /** The block is in the server's file. */
  defined: boolean;
}

export interface ConnectionRow {
  ref: string;
  id: string;
  type: string;
  name: string;
  scope: ConnectionType["scope"];
  summary: string;
  fields: Record<string, string>;
  secretNames: string[];
  missing: string[];
  assigned: string[];
  servers: RowServer[];
  usedBy: ConnectionUser[];
  lastTest?: LastTest;
  /** This type can be tested from the dashboard. */
  testable: boolean;
  updatedAt: number;
}

/** The types the dashboard can test: the registry's `probe` flag says what the agent probes, which is not the same question. */
export const TESTABLE_TYPES: readonly string[] = ["telegram", "slack_webhook", "webhook", "smtp", "s3"];

/**
 * The rows of the Connections page: one per connection of the library, with its state on each server it is assigned to and
 * who uses it there. `presences` lists, per connection, what each assigned server reports.
 */
export function connectionRows(stored: readonly StoredConnection[], types: readonly ConnectionType[], presences: (c: StoredConnection) => ServerPresence[]): ConnectionRow[] {
  const byName = new Map(types.map((t) => [t.name, t]));
  return stored
    .map((c): ConnectionRow => {
      const type = byName.get(c.type);
      const here = presences(c);
      return {
        ref: refOf(c),
        id: c.id,
        type: c.type,
        name: c.name,
        scope: c.scope,
        summary: type?.summary ?? "",
        fields: c.fields,
        secretNames: c.secretNames,
        missing: type ? missingOf(type, c.fields, c.secretNames) : [],
        assigned: c.assigned,
        servers: here.map((p) => ({ id: p.id, name: p.name, state: serverState({ reachable: p.reachable, view: p.view, expected: p.expected }), defined: p.view?.defined ?? false })),
        usedBy: here.flatMap((p) => (p.view?.used_by ?? []).map((r) => userOf(p, r))),
        ...(c.lastTest ? { lastTest: c.lastTest } : {}),
        testable: TESTABLE_TYPES.includes(c.type),
        updatedAt: c.updatedAt,
      };
    })
    .sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name));
}

/** A connection a server holds that the library does not know (written by the command line, or before this dashboard): it is shown, never edited, since its secrets cannot be read back. */
export interface ForeignConnection {
  ref: string;
  type: string;
  servers: { id: string; name: string }[];
  usedBy: ConnectionUser[];
}

export function foreignConnections(stored: readonly StoredConnection[], servers: readonly { id: string; name: string; views: readonly ConnectionView[] }[]): ForeignConnection[] {
  const known = new Set(stored.map(refOf));
  const out = new Map<string, ForeignConnection>();
  for (const s of servers) {
    for (const v of s.views) {
      if (known.has(v.name)) continue;
      const entry = out.get(v.name) ?? { ref: v.name, type: v.type, servers: [], usedBy: [] };
      entry.servers.push({ id: s.id, name: s.name });
      entry.usedBy.push(...v.used_by.map((r) => userOf(s, r)));
      out.set(v.name, entry);
    }
  }
  return [...out.values()].sort((a, b) => a.ref.localeCompare(b.ref));
}

/** The text of the last test. */
export function describeTest(t: LastTest | undefined): string {
  if (!t) return "Never tested";
  if (t.ok) return "Passed";
  const why: Record<ProbeFailure, string> = { timeout: "timed out", refused: "could not connect", rejected: "was rejected", missing: "found no such bucket", unsupported: "is not available for this type", other: "failed" };
  return `Test ${why[t.reason ?? "other"]}`;
}

/** A sentence for the users of a connection, as a refusal to delete it. */
export function usersSentence(users: readonly ConnectionUser[]): string {
  const shown = users.slice(0, 5).map((u) => `${u.label} (${u.serverName})`);
  const more = users.length - shown.length;
  return `${shown.join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
}

/** The users that would be cut by taking a connection off one server. */
export const usersOn = (users: readonly ConnectionUser[], serverId: string): ConnectionUser[] => users.filter((u) => u.serverId === serverId);

// ---- Pickers: which connections fit a slot -------------------------------------------------------------------------------

/** The types that a slot of a file accepts ("notifications", "backup_destination", "registry", "service", "route_dns", "source"). */
export function typesForSlot(types: readonly ConnectionType[], slot: string): ConnectionType[] {
  return types.filter((t) => t.slots.includes(slot));
}

/** The connections of the library a slot accepts, assigned to the server the file belongs to when there is one. */
export function connectionsForSlot(stored: readonly StoredConnection[], types: readonly ConnectionType[], slot: string, serverId?: string): StoredConnection[] {
  const accepted = new Set(typesForSlot(types, slot).map((t) => t.name));
  return stored.filter((c) => accepted.has(c.type) && (serverId === undefined || c.scope === "dashboard" || c.assigned.includes(serverId))).sort((a, b) => refOf(a).localeCompare(refOf(b)));
}

/** A server a connection can be assigned to: one that runs services (a build-only machine has nothing to use a bot or a bucket for). */
export interface AssignableServer {
  id: string;
  name: string;
  reachable: boolean;
}

/** What the creation dialog needs to start "Connect GitHub" in place of the manual form: why it cannot start, and whether it replaces an App. */
export interface GithubStart {
  replacing: boolean;
  disabledReason: string | null;
}

/** What the page of connections shows. */
export interface ConnectionsPage {
  /** The registry's types; empty when no server answers, which the page says. */
  types: ConnectionType[];
  rows: ConnectionRow[];
  foreign: ForeignConnection[];
  servers: AssignableServer[];
  github: GithubStart;
}

/** What a picker needs, as plain data a client component can hold: the accepted types (the forms to add a connection are derived from them) and the existing connections to choose from. */
export interface PickerData {
  slot: string;
  /** The server the file belongs to; a connection added from the picker is assigned to it. */
  serverId?: string;
  types: ConnectionType[];
  options: { ref: string; type: string; summary: string; assigned: boolean }[];
  /** Present when a GitHub connection can be added from this slot: the dialog connects through GitHub's own flow. */
  github?: GithubStart;
}

export function pickerData(stored: readonly StoredConnection[], types: readonly ConnectionType[], slot: string, serverId?: string): PickerData {
  const accepted = typesForSlot(types, slot);
  const summaries = new Map(accepted.map((t) => [t.name, t.summary]));
  const fits = connectionsForSlot(stored, types, slot);
  return {
    slot,
    ...(serverId === undefined ? {} : { serverId }),
    types: accepted,
    options: fits.map((c) => ({ ref: refOf(c), type: c.type, summary: summaries.get(c.type) ?? "", assigned: c.scope === "dashboard" || serverId === undefined || c.assigned.includes(serverId) })),
  };
}
