import { createHmac } from "node:crypto";
import type { ConnectionTestResult, ConnectionType, ConnectionView, Issue, Op, ProbeFailure } from "@/contract/types";
import { all, type AgentClient } from "@/lib/agent";
import { AgentError, isNotFound } from "@/lib/agent-core";
import {
  TESTABLE_TYPES,
  connectionRef,
  nameIssues,
  refOf,
  serverBlock,
  userOf,
  usersSentence,
  validateFields,
  validateSecrets,
  type ConnectionUser,
  type FieldIssue,
  type LastTest,
  type StoredConnection,
} from "@/lib/connections-core";
import { DuplicateConnectionError, type ConnectionStore } from "@/lib/connections-store";
import { requireScope, type OpAuditEntry, type OpScope } from "@/lib/ops/context";
import { failure, invalid, ok, type OpResult } from "@/lib/ops/result";
import { callTelegram, TELEGRAM_API } from "@/lib/telegram";

// The operations on the library of connections, written once for the page's actions, the operator API and the MCP. A connection
// lives in the dashboard (its secrets encrypted); assigning it to a server writes its non-secret block into that server's
// file and pushes its secrets to that agent, write-only. These operations keep the two in step and tell, server by server,
// what worked: the library is the source of truth, a server that could not be reached is "out of date" until it is pushed again.

/** A registered server, as an operation reaches it. */
export interface ServerTarget {
  id: string;
  name: string;
  agent: AgentClient;
}

/**
 * Everything these operations need and nothing they reach for: the library, the registry of connection types (from an
 * agent's capabilities), the servers, who is asking and with what scope, where to write the audit line, and the HTTP client the
 * tests of a connection use. The caller builds it; a test brings a database and a fake agent.
 */
export interface LibraryContext {
  store: ConnectionStore;
  types: readonly ConnectionType[];
  servers: readonly ServerTarget[];
  actor: string;
  scope: OpScope;
  audit: (entry: OpAuditEntry) => void;
  fetch?: typeof fetch;
}

/** What happened on one server when a connection was pushed to it or taken off it. */
export interface ServerOutcome {
  serverId: string;
  serverName: string;
  action: "push" | "remove";
  ok: boolean;
  /** Why it did not work; never carries a secret. */
  message?: string;
}

export interface ConnectionOutcome {
  connection: StoredConnection;
  servers: ServerOutcome[];
}

const SERVER_FIELDS = "server";

/** The problems of an input as the refusal of an operation: the first one as the message, all of them as issues. */
function refuse(issues: readonly FieldIssue[]): OpResult<never> {
  const list: Issue[] = issues.map((i) => ({ severity: "error", path: i.field, message: i.message }));
  return failure("invalid", issues[0]?.message ?? "invalid", 400, { issues: list });
}

/**
 * Runs an operation and writes its audit line: `<event>` when it worked, `<event>_failed` with the reason when it did not.
 * The subject is the connection ("telegram/ops"); a push that failed on some servers is named in the detail of a success.
 */
async function recorded<T>(ctx: LibraryContext, event: string, subject: string, run: () => Promise<OpResult<T>>, detailOf?: (value: T) => string): Promise<OpResult<T>> {
  const result = await run();
  ctx.audit(
    result.ok
      ? { event, detail: detailOf ? `${subject} ${detailOf(result.value)}`.trimEnd() : subject, actor: ctx.actor }
      : { event: `${event}_failed`, detail: `${subject} (${result.error.code}: ${result.error.message})`, actor: ctx.actor },
  );
  return result;
}

function summarize(outcomes: readonly ServerOutcome[]): string {
  const bad = outcomes.filter((o) => !o.ok);
  const good = outcomes.filter((o) => o.ok);
  const parts: string[] = [];
  if (good.length > 0) parts.push(`${good[0].action === "push" ? "pushed to" : "removed from"} ${good.map((o) => o.serverName).join(", ")}`);
  if (bad.length > 0) parts.push(`failed on ${bad.map((o) => o.serverName).join(", ")}`);
  return parts.length > 0 ? `(${parts.join("; ")})` : "";
}

function typeOf(ctx: LibraryContext, type: string): OpResult<ConnectionType> {
  const found = ctx.types.find((t) => t.name === type);
  return found ? ok(found) : invalid("type", `${type} is not a connection type this dashboard knows. Known: ${ctx.types.map((t) => t.name).join(", ") || "none"}.`);
}

function known(ctx: LibraryContext, type: string, name: string): OpResult<{ stored: StoredConnection; type: ConnectionType }> {
  const t = typeOf(ctx, type);
  if (!t.ok) return t;
  const stored = ctx.store.get(type, name);
  return stored ? ok({ stored, type: t.value }) : failure("not_found", `There is no connection ${connectionRef(type, name)}.`, 404);
}

function targets(ctx: LibraryContext, ids: readonly string[]): OpResult<ServerTarget[]> {
  const out: ServerTarget[] = [];
  for (const id of new Set(ids)) {
    const s = ctx.servers.find((x) => x.id === id);
    if (!s) return invalid(SERVER_FIELDS, "That server is not registered.");
    out.push(s);
  }
  return ok(out);
}

// ---- One server ---------------------------------------------------------------------------------------------------------

/** Edits a server's file. A file that changed since it was read is read again once: two edits to different keys do not conflict. */
async function patchServerFile(agent: AgentClient, ops: Op[], comment: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    const doc = await agent.get("GET /v2/server/config", { fresh: true });
    try {
      await agent.send("PATCH /v2/server/config", { body: { ops, base_hash: doc.hash, comment } });
      return;
    } catch (err) {
      if (attempt === 0 && err instanceof AgentError && err.code === "changed") continue;
      throw err;
    }
  }
}

const describe = (err: AgentError): string => (err.issues.length > 0 ? `${err.message}: ${err.issues[0].message}` : err.message);

/** The block, then the secrets: a definition without secrets reads as "missing", which says what is left to do. */
async function pushTo(server: ServerTarget, type: ConnectionType, stored: StoredConnection, secrets: Record<string, string>): Promise<ServerOutcome> {
  const base = { serverId: server.id, serverName: server.name, action: "push" as const };
  const ref = refOf(stored);
  try {
    await patchServerFile(server.agent, [{ op: "set", path: ["connections", ref], value: serverBlock(type, stored.fields, stored.secretNames) }], `Keelson dashboard: ${ref}`);
    if (Object.keys(secrets).length > 0) {
      await server.agent.send("PUT /v2/connections/{type}/{name}", { params: { type: stored.type, name: stored.name }, body: { secrets }, redact: Object.values(secrets) });
    }
    return { ...base, ok: true };
  } catch (err) {
    if (!(err instanceof AgentError)) throw err;
    return { ...base, ok: false, message: describe(err) };
  }
}

/** Deletes the secrets, then the block. The agent refuses to delete the secrets of a connection a service uses. */
async function removeFrom(server: ServerTarget, stored: StoredConnection): Promise<ServerOutcome> {
  const base = { serverId: server.id, serverName: server.name, action: "remove" as const };
  const ref = refOf(stored);
  try {
    try {
      await server.agent.send("DELETE /v2/connections/{type}/{name}", { params: { type: stored.type, name: stored.name } });
    } catch (err) {
      if (!isNotFound(err)) throw err;
    }
    const views = await all(server.agent, "GET /v2/connections", {});
    if (views.some((v) => v.name === ref && v.defined)) {
      await patchServerFile(server.agent, [{ op: "delete", path: ["connections", ref] }], `Keelson dashboard: remove ${ref}`);
    }
    return { ...base, ok: true };
  } catch (err) {
    if (!(err instanceof AgentError)) throw err;
    return { ...base, ok: false, message: describe(err) };
  }
}

/** The users of a connection on the servers that hold it, read from the agents now. A server that does not answer is `unreachable`. */
async function usersOn(servers: readonly ServerTarget[], ref: string): Promise<{ users: ConnectionUser[]; unreachable: ServerTarget[] }> {
  const users: ConnectionUser[] = [];
  const unreachable: ServerTarget[] = [];
  for (const s of servers) {
    let views: ConnectionView[];
    try {
      views = await all(s.agent, "GET /v2/connections", {});
    } catch (err) {
      if (!(err instanceof AgentError)) throw err;
      unreachable.push(s);
      continue;
    }
    for (const v of views) if (v.name === ref) users.push(...v.used_by.map((r) => userOf(s, r)));
  }
  return { users, unreachable };
}

/** Pushes the whole connection, block and every secret, to these servers: the same call whether it is new, changed or rotated. */
async function pushAll(ctx: LibraryContext, type: ConnectionType, stored: StoredConnection, to: readonly ServerTarget[]): Promise<ServerOutcome[]> {
  if (to.length === 0) return [];
  const secrets = ctx.store.secrets(stored.type, stored.name);
  const out: ServerOutcome[] = [];
  for (const s of to) out.push(await pushTo(s, type, stored, secrets));
  return out;
}

// ---- Create, change, rotate -----------------------------------------------------------------------------------------------

export interface CreateInput {
  type: string;
  name: string;
  /** The non-secret half. */
  fields?: Record<string, string>;
  /** The secret half: every required secret field. */
  secrets?: Record<string, string>;
  /** The servers it is assigned to at once. */
  servers?: string[];
}

export async function createConnection(ctx: LibraryContext, input: CreateInput): Promise<OpResult<ConnectionOutcome>> {
  const subject = connectionRef(input.type, input.name);
  return recorded(
    ctx,
    "connection_create",
    subject,
    async () => {
      const refused = requireScope(ctx, "config");
      if (refused) return refused;
      const t = typeOf(ctx, input.type);
      if (!t.ok) return t;
      const fields = input.fields ?? {};
      const secrets = input.secrets ?? {};
      const issues = [...nameIssues(input.name), ...validateFields(t.value, fields), ...validateSecrets(t.value, secrets, true)];
      if (issues.length > 0) return refuse(issues);
      const servers = input.servers ?? [];
      if (t.value.scope === "dashboard" && servers.length > 0) return invalid(SERVER_FIELDS, `A ${t.value.name} connection is used by the dashboard itself and is never sent to a server.`);
      const to = targets(ctx, servers);
      if (!to.ok) return to;
      let stored: StoredConnection;
      try {
        stored = ctx.store.create({ type: t.value.name, name: input.name, scope: t.value.scope, fields, secrets });
      } catch (err) {
        if (err instanceof DuplicateConnectionError) return failure("conflict", err.message, 409);
        throw err;
      }
      if (to.value.length === 0) return ok({ connection: stored, servers: [] });
      const outcomes = await pushAll(ctx, t.value, stored, to.value);
      const assigned = ctx.store.update(stored.type, stored.name, { assigned: to.value.map((s) => s.id) });
      return ok({ connection: assigned ?? stored, servers: outcomes });
    },
    (v) => summarize(v.servers),
  );
}

export interface UpdateInput {
  type: string;
  name: string;
  /** The whole non-secret half, as it should be. */
  fields: Record<string, string>;
}

/** Changes the non-secret half and writes it into the file of every server the connection is assigned to. */
export async function updateConnection(ctx: LibraryContext, input: UpdateInput): Promise<OpResult<ConnectionOutcome>> {
  return recorded(
    ctx,
    "connection_update",
    connectionRef(input.type, input.name),
    async () => {
      const refused = requireScope(ctx, "config");
      if (refused) return refused;
      const c = known(ctx, input.type, input.name);
      if (!c.ok) return c;
      const issues = validateFields(c.value.type, input.fields);
      if (issues.length > 0) return refuse(issues);
      const stored = ctx.store.update(input.type, input.name, { fields: input.fields }) as StoredConnection;
      const to = ctx.servers.filter((s) => stored.assigned.includes(s.id));
      return ok({ connection: stored, servers: await pushAll(ctx, c.value.type, stored, to) });
    },
    (v) => summarize(v.servers),
  );
}

export interface RotateInput {
  type: string;
  name: string;
  /** The secret fields to replace; the others keep their value. */
  secrets: Record<string, string>;
}

/** Replaces secret fields and pushes the connection to every server it is assigned to. The audit line names the fields, never the values. */
export async function rotateConnection(ctx: LibraryContext, input: RotateInput): Promise<OpResult<ConnectionOutcome>> {
  return recorded(
    ctx,
    "connection_rotate",
    connectionRef(input.type, input.name),
    async () => {
      const refused = requireScope(ctx, "config");
      if (refused) return refused;
      const c = known(ctx, input.type, input.name);
      if (!c.ok) return c;
      if (Object.keys(input.secrets).length === 0) return invalid("secrets", "Give the new value of at least one secret.");
      const issues = validateSecrets(c.value.type, input.secrets, false);
      if (issues.length > 0) return refuse(issues);
      const stored = ctx.store.update(input.type, input.name, { secrets: input.secrets }) as StoredConnection;
      const to = ctx.servers.filter((s) => stored.assigned.includes(s.id));
      return ok({ connection: stored, servers: await pushAll(ctx, c.value.type, stored, to) });
    },
    (v) => `${Object.keys(input.secrets).sort().join(", ")} ${summarize(v.servers)}`,
  );
}

// ---- Servers ------------------------------------------------------------------------------------------------------------

export interface ServersInput {
  type: string;
  name: string;
  servers: string[];
}

/** Assigns the connection to more servers: its block is written into their files and its secrets pushed. */
export async function assignConnection(ctx: LibraryContext, input: ServersInput): Promise<OpResult<ConnectionOutcome>> {
  return recorded(
    ctx,
    "connection_assign",
    connectionRef(input.type, input.name),
    async () => {
      const refused = requireScope(ctx, "config");
      if (refused) return refused;
      const c = known(ctx, input.type, input.name);
      if (!c.ok) return c;
      if (c.value.type.scope === "dashboard") return invalid(SERVER_FIELDS, `A ${c.value.type.name} connection is used by the dashboard itself and is never sent to a server.`);
      const to = targets(ctx, input.servers);
      if (!to.ok) return to;
      if (to.value.length === 0) return invalid(SERVER_FIELDS, "Choose at least one server.");
      const outcomes = await pushAll(ctx, c.value.type, c.value.stored, to.value);
      const stored = ctx.store.update(input.type, input.name, { assigned: [...c.value.stored.assigned, ...to.value.map((s) => s.id)] }) as StoredConnection;
      return ok({ connection: stored, servers: outcomes });
    },
    (v) => summarize(v.servers),
  );
}

/** Pushes the connection again to every server it is assigned to: what to do about a server that was out of date. */
export async function pushConnection(ctx: LibraryContext, input: { type: string; name: string }): Promise<OpResult<ConnectionOutcome>> {
  return recorded(
    ctx,
    "connection_push",
    connectionRef(input.type, input.name),
    async () => {
      const refused = requireScope(ctx, "config");
      if (refused) return refused;
      const c = known(ctx, input.type, input.name);
      if (!c.ok) return c;
      const to = ctx.servers.filter((s) => c.value.stored.assigned.includes(s.id));
      return ok({ connection: c.value.stored, servers: await pushAll(ctx, c.value.type, c.value.stored, to) });
    },
    (v) => summarize(v.servers),
  );
}

/** What a refusal to remove a connection says: who still uses it, as the issues of the refusal too. */
function inUse(users: readonly ConnectionUser[]): OpResult<never> {
  return failure("conflict", `It is still used by ${usersSentence(users)}. Stop using it there first.`, 409, {
    issues: users.map((u) => ({ severity: "error", path: u.label, message: `used on ${u.serverName}` })),
  });
}

/** Takes a connection off servers. Refused, touching nothing, while a service, a channel or a destination on one of them uses it. */
async function takeOff(ctx: LibraryContext, stored: StoredConnection, from: readonly ServerTarget[], forgetUnreachable: boolean): Promise<OpResult<ServerOutcome[]>> {
  const { users, unreachable } = await usersOn(from, refOf(stored));
  if (users.length > 0) return inUse(users);
  if (unreachable.length > 0 && !forgetUnreachable) {
    return failure("unreachable", `${unreachable.map((s) => s.name).join(", ")} cannot be reached, so what uses the connection there cannot be checked. Try again when it answers, or remove the connection while ignoring unreachable servers.`, 502);
  }
  const out: ServerOutcome[] = [];
  for (const s of from) {
    if (unreachable.includes(s)) out.push({ serverId: s.id, serverName: s.name, action: "remove", ok: true, message: "not reached: nothing was removed there" });
    else out.push(await removeFrom(s, stored));
  }
  return ok(out);
}

export interface UnassignInput extends ServersInput {
  /** Drop the assignment of a server that does not answer, leaving whatever it holds. */
  forgetUnreachable?: boolean;
}

export async function unassignConnection(ctx: LibraryContext, input: UnassignInput): Promise<OpResult<ConnectionOutcome>> {
  return recorded(
    ctx,
    "connection_unassign",
    connectionRef(input.type, input.name),
    async () => {
      const refused = requireScope(ctx, "config");
      if (refused) return refused;
      const c = known(ctx, input.type, input.name);
      if (!c.ok) return c;
      const from = targets(ctx, input.servers);
      if (!from.ok) return from;
      if (from.value.length === 0) return invalid(SERVER_FIELDS, "Choose at least one server.");
      const outcomes = await takeOff(ctx, c.value.stored, from.value, input.forgetUnreachable ?? false);
      if (!outcomes.ok) return outcomes;
      const gone = new Set(outcomes.value.filter((o) => o.ok).map((o) => o.serverId));
      const stored = ctx.store.update(input.type, input.name, { assigned: c.value.stored.assigned.filter((id) => !gone.has(id)) }) as StoredConnection;
      return ok({ connection: stored, servers: outcomes.value });
    },
    (v) => summarize(v.servers),
  );
}

/**
 * Deletes a connection from the library and from every server it is assigned to. Refused while something uses it anywhere,
 * and kept (with the servers it is still on) when a server could not take it off.
 */
export async function deleteConnection(ctx: LibraryContext, input: { type: string; name: string; forgetUnreachable?: boolean }): Promise<OpResult<ConnectionOutcome>> {
  return recorded(
    ctx,
    "connection_delete",
    connectionRef(input.type, input.name),
    async () => {
      const refused = requireScope(ctx, "config");
      if (refused) return refused;
      const c = known(ctx, input.type, input.name);
      if (!c.ok) return c;
      const from = ctx.servers.filter((s) => c.value.stored.assigned.includes(s.id));
      const outcomes = await takeOff(ctx, c.value.stored, from, input.forgetUnreachable ?? false);
      if (!outcomes.ok) return outcomes;
      const failed = outcomes.value.filter((o) => !o.ok);
      if (failed.length > 0) {
        const gone = new Set(outcomes.value.filter((o) => o.ok).map((o) => o.serverId));
        ctx.store.update(input.type, input.name, { assigned: c.value.stored.assigned.filter((id) => !gone.has(id)) });
        return failure("internal", `It could not be removed from ${failed.map((o) => `${o.serverName} (${o.message})`).join(", ")}, so it was kept. Try again.`, 502);
      }
      ctx.store.delete(input.type, input.name);
      return ok({ connection: c.value.stored, servers: outcomes.value });
    },
    (v) => summarize(v.servers),
  );
}

// ---- Test -------------------------------------------------------------------------------------------------------------

export interface TestOutcome extends ConnectionTestResult {
  /** A sentence for the person: what was tried and how it ended. Never carries the token or the address's path. */
  detail: string;
}

const TEST_TIMEOUT_MS = 8000;
const TEST_MESSAGE = "✅ Test from the Keelson dashboard: this channel works.";

function classify(err: unknown): ProbeFailure {
  return err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError") ? "timeout" : "refused";
}

async function probeTelegram(doFetch: typeof fetch, stored: StoredConnection, secrets: Record<string, string>): Promise<ConnectionTestResult> {
  const thread = stored.fields.thread_id ? { message_thread_id: Number(stored.fields.thread_id) } : {};
  const answer = await callTelegram(doFetch, stored.fields.api_url || TELEGRAM_API, secrets.token ?? "", "sendMessage", { chat_id: stored.fields.chat_id, text: TEST_MESSAGE, ...thread });
  if (answer.ok) return { ok: true };
  if (answer.status === 0) return { ok: false, reason: answer.timedOut ? "timeout" : "refused" };
  return { ok: false, reason: answer.status >= 400 && answer.status < 500 && answer.status !== 429 ? "rejected" : "other" };
}

/** Posts a test to an address that receives events, and reads the status: a redirect is never followed. */
async function post(doFetch: typeof fetch, url: string, headers: Record<string, string>, body: string, rejected: readonly number[]): Promise<ConnectionTestResult> {
  let res: Response;
  try {
    res = await doFetch(url, { method: "POST", headers, body, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(TEST_TIMEOUT_MS) });
  } catch (err) {
    return { ok: false, reason: classify(err) };
  }
  await res.body?.cancel();
  if (rejected.includes(res.status)) return { ok: false, reason: "rejected" };
  return res.ok ? { ok: true } : { ok: false, reason: "other" };
}

/** A test event, signed as the agent signs the real ones (X-Keelson-Signature: sha256=<hmac of the body>). */
function probeWebhook(doFetch: typeof fetch, stored: StoredConnection, secrets: Record<string, string>): Promise<ConnectionTestResult> {
  const body = JSON.stringify({ type: "test", severity: "info", server: "keelson-dashboard", time: new Date().toISOString(), title: "Test from the Keelson dashboard" });
  const headers: Record<string, string> = { "Content-Type": "application/json", "User-Agent": "keelson-dashboard", "X-Keelson-Event": "test" };
  if (secrets.secret) headers["X-Keelson-Signature"] = `sha256=${createHmac("sha256", secrets.secret).update(body).digest("hex")}`;
  return post(doFetch, stored.fields.url, headers, body, [401, 403]);
}

/** A message on a Slack incoming webhook. Its refusals (no_service, channel_is_archived...) are 403, 404 or 410. */
function probeSlackWebhook(doFetch: typeof fetch, secrets: Record<string, string>): Promise<ConnectionTestResult> {
  const headers = { "Content-Type": "application/json; charset=utf-8", "User-Agent": "keelson-dashboard" };
  return post(doFetch, (secrets.url ?? "").trim(), headers, JSON.stringify({ text: TEST_MESSAGE }), [400, 403, 404, 410]);
}

/**
 * Mail and backups are sent by the agents, so their tests are theirs too: the first server holding the connection that can,
 * sends the test message or writes the test file with the code the real ones go out with, from where they will go out. A
 * sentence instead of a result says why no test could run.
 */
async function probeThroughServer(ctx: LibraryContext, stored: StoredConnection): Promise<{ result: ConnectionTestResult; from: string } | { why: string }> {
  if (stored.type === "smtp" && !stored.fields.to) return { why: "Add a recipient (`to`) to send a test message: without one this connection is only for services." };
  let why = "Assign it to a server first: the test runs from there.";
  for (const server of ctx.servers.filter((s) => stored.assigned.includes(s.id))) {
    try {
      const result = await server.agent.send("POST /v2/connections/{type}/{name}/test", { params: { type: stored.type, name: stored.name } });
      if (result.reason !== "unsupported") return { result, from: server.name };
      why = `${server.name} runs an agent too old for this test. Update it.`;
    } catch (err) {
      if (!(err instanceof AgentError)) throw err;
      why = `${server.name} could not run the test: ${describe(err)}`;
    }
  }
  return { why };
}

const WHY: Record<ProbeFailure, string> = {
  timeout: "it did not answer in time",
  refused: "it could not be reached",
  rejected: "it refused the message or the credentials",
  missing: "there is nothing at this address",
  unsupported: "this type has no test",
  other: "it answered something unexpected",
};

/** Why a bucket failed its test: which field to look at. */
const WHY_BUCKET: Partial<Record<ProbeFailure, string>> = {
  refused: "nothing answers at this endpoint",
  rejected: "the bucket refused the key. Check both halves, and that it may read, write and delete in this bucket",
  missing: "there is no bucket of this name at this endpoint",
  other: "the store answered something unexpected. Check the endpoint and the region; the agent's log says more",
};

/**
 * Sends a test message through a connection: a Telegram bot writes to its chat and a webhook (Slack's included) receives a
 * test, from the dashboard with the secrets it holds; mail is sent, and a bucket written, by a server that holds the connection. Any other type
 * answers that the test is not available: it is a result, not a failure. The result of a test that ran is kept with the
 * connection.
 */
export async function testConnection(ctx: LibraryContext, input: { type: string; name: string }): Promise<OpResult<TestOutcome>> {
  const subject = connectionRef(input.type, input.name);
  const result = await (async (): Promise<OpResult<TestOutcome>> => {
    const refused = requireScope(ctx, "config");
    if (refused) return refused;
    const c = known(ctx, input.type, input.name);
    if (!c.ok) return c;
    if (!TESTABLE_TYPES.includes(input.type)) return ok({ ok: false, reason: "unsupported", detail: `Test not available for ${input.type} connections.` });
    const secrets = ctx.store.secrets(input.type, input.name);
    const doFetch = ctx.fetch ?? fetch;
    let probe: ConnectionTestResult;
    let what: string;
    if (input.type === "smtp" || input.type === "s3") {
      const sent = await probeThroughServer(ctx, c.value.stored);
      if ("why" in sent) return ok({ ok: false, reason: "unsupported", detail: sent.why });
      probe = sent.result;
      what = input.type === "s3" ? `${sent.from} wrote, read and deleted a test file` : `${sent.from} sent the test message`;
    } else if (input.type === "telegram") {
      probe = await probeTelegram(doFetch, c.value.stored, secrets);
      what = "The bot sent the test message";
    } else if (input.type === "slack_webhook") {
      probe = await probeSlackWebhook(doFetch, secrets);
      what = "Slack took the test message";
    } else {
      probe = await probeWebhook(doFetch, c.value.stored, secrets);
      what = "The webhook accepted the test event";
    }
    const why = (input.type === "s3" ? WHY_BUCKET[probe.reason ?? "other"] : undefined) ?? WHY[probe.reason ?? "other"];
    const test: LastTest = { at: Date.now(), ok: probe.ok, ...(probe.reason ? { reason: probe.reason } : {}) };
    ctx.store.recordTest(input.type, input.name, test);
    return ok({ ...probe, detail: probe.ok ? `${what}.` : `The test failed: ${why}.` });
  })();
  ctx.audit(
    result.ok
      ? { event: result.value.ok || result.value.reason === "unsupported" ? "connection_test" : "connection_test_failed", detail: `${subject} ${result.value.ok ? "passed" : result.value.reason}`, actor: ctx.actor }
      : { event: "connection_test_failed", detail: `${subject} (${result.error.code}: ${result.error.message})`, actor: ctx.actor },
  );
  return result;
}

