import type { ConfigOutcome, Op, TestResult } from "@/contract/types";
import { splitConnectionRef, typesForSlot } from "@/lib/connections-core";
import { channelsOps, CERT_DAYS_RANGE, durationSeconds, linksOps, NOTIFICATIONS_SLOT, PERCENT_RANGE, rulesOps, type ChannelsChange, type NotificationsBlock, type RulesChange } from "@/lib/notifications-core";
import { readNotifications } from "@/lib/notifications-read";
import { audited } from "@/lib/ops/audit";
import { requireScope, type OpsContext } from "@/lib/ops/context";
import { patchConfig } from "@/lib/ops/config";
import { failure, fromError, invalid, ok, type OpResult } from "@/lib/ops/result";

// Where a server's alerts go and which ones: the `notifications:` section of server.yaml, and the override a project's file may
// carry. Each operation reads the file it edits, checks that it is the one the caller saw (`baseHash`), and sends only the edits
// that change something, so a form that saves what the file already says writes nothing. Sending a test needs the `deploy`
// scope: it reads nothing and changes no file, it only makes the agent write on the channels already configured.

const PROJECT = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const COMMENT_MAX = 500;

/** What a write of the section answers: the new hash of the file and its warnings. `unchanged` is true when nothing had to be written. */
export type NotificationsOutcome = Pick<ConfigOutcome, "hash" | "unchanged" | "issues">;

type Scope = "server" | "project";

interface Target {
  scope: Scope;
  project?: string;
  baseHash: string;
  comment?: string;
}

const badTarget = (t: Target): OpResult<never> | undefined => {
  if (t.scope !== "server" && t.scope !== "project") return invalid("scope", "Say whether it is the server's or a project's.");
  if (t.scope === "project" && !PROJECT.test(t.project ?? "")) return invalid("project", "That is not a project's name.");
  if (t.scope === "server" && t.project !== undefined) return invalid("project", "The server's section has no project.");
  if (t.baseHash === "") return invalid("baseHash", "Name the hash of the file this change was made on.");
  if (t.comment !== undefined && t.comment.length > COMMENT_MAX) return invalid("comment", `A comment is at most ${COMMENT_MAX} characters.`);
  return undefined;
};

/** The file as it is now: its hash and its `notifications:` section. A file changed since the caller read it is refused, with the hash it has now. */
async function current(ctx: OpsContext, t: Target): Promise<OpResult<{ hash: string; block: NotificationsBlock }>> {
  try {
    const doc = t.scope === "server" ? await ctx.agent.get("GET /v2/server/config", { fresh: true }) : await ctx.agent.get("GET /v2/projects/{project}/config", { params: { project: t.project as string }, fresh: true });
    if (doc.hash !== t.baseHash) return failure("changed", "The file was changed since this page was read. Reload it and make the change again.", 409, { hash: doc.hash });
    const block = readNotifications(doc.content);
    return block.ok ? ok({ hash: doc.hash, block: block.value }) : invalid("notifications", block.error);
  } catch (err) {
    return fromError(err);
  }
}

async function write(ctx: OpsContext, t: Target, hash: string, ops: Op[]): Promise<OpResult<NotificationsOutcome>> {
  if (ops.length === 0) return ok({ hash, unchanged: true, issues: [] });
  let result: OpResult<ConfigOutcome>;
  if (t.scope === "project") result = await patchConfig(ctx, { project: t.project as string, ops, baseHash: hash, comment: t.comment });
  else {
    try {
      result = ok(await ctx.agent.send("PATCH /v2/server/config", { body: { ops, base_hash: hash, ...(t.comment ? { comment: t.comment } : {}) } }));
    } catch (err) {
      result = fromError(err);
    }
  }
  return result.ok ? ok({ hash: result.value.hash, unchanged: result.value.unchanged, issues: result.value.issues }) : result;
}

/** Edits one section: read it, build the edits with `build`, write them. */
async function edit(ctx: OpsContext, t: Target, build: (block: NotificationsBlock) => Op[]): Promise<OpResult<NotificationsOutcome>> {
  const now = await current(ctx, t);
  if (!now.ok) return now;
  return write(ctx, t, now.value.hash, build(now.value.block));
}

/** Refuses what is not "<type>/<name>" of a type the registry lets be a notification channel. Answers the list without repeats. */
async function checkChannels(ctx: OpsContext, channels: readonly string[]): Promise<OpResult<string[]>> {
  const unique = [...new Set(channels)];
  if (unique.length === 0) return ok([]);
  let accepted: Set<string>;
  try {
    accepted = new Set(typesForSlot((await ctx.agent.get("GET /v2/capabilities", {})).connection_types, NOTIFICATIONS_SLOT).map((t) => t.name));
  } catch (err) {
    return fromError(err);
  }
  for (const [i, ref] of unique.entries()) {
    const parts = splitConnectionRef(ref);
    if (!parts) return invalid(`channels.${i}`, `"${ref}" is not a connection: a channel is written "type/name".`);
    if (!accepted.has(parts.type)) return invalid(`channels.${i}`, `A ${parts.type} connection cannot be a notification channel.`);
  }
  return ok(unique);
}

/**
 * The events the agent of this server can send. One from before an event exists refuses a file that names it, and the forms start
 * from the list of the latest: what it does not know is left out.
 */
async function knownEvents<T extends string[] | null | undefined>(ctx: OpsContext, events: T): Promise<OpResult<T>> {
  if (!events || events.length === 0) return ok(events);
  try {
    const known = new Set((await ctx.agent.get("GET /v2/capabilities", {})).events);
    const sent = events.filter((e) => known.has(e));
    return sent.length > 0 ? ok(sent as T) : invalid("events", "The agent of this server sends none of these events yet. Update it first.");
  } catch (err) {
    return fromError(err);
  }
}

export interface SetChannelsInput extends Target {
  /** The connections ("telegram/ops") that get the events. Empty: a server has none, a project follows the server's. */
  channels: string[];
  /** The events of the same file; absent leaves them. null removes the key. */
  events?: string[] | null;
}

/** Sets which connections a server's, or a project's, notifications go to (and, when given, which events). */
export async function setChannels(ctx: OpsContext, input: SetChannelsInput): Promise<OpResult<NotificationsOutcome>> {
  const subject = input.scope === "project" ? `project ${input.project} channels` : "server channels";
  return audited(
    ctx,
    "notifications_channels",
    subject,
    async () => {
      const refused = requireScope(ctx, "config");
      if (refused) return refused;
      const bad = badTarget(input);
      if (bad) return bad;
      const channels = await checkChannels(ctx, input.channels);
      if (!channels.ok) return channels;
      const events = await knownEvents(ctx, input.events);
      if (!events.ok) return events;
      const change: ChannelsChange = { channels: channels.value, ...(events.value === undefined ? {} : { events: events.value }) };
      return edit(ctx, input, (block) => channelsOps(input.scope, block, change));
    },
    (o) => (o.unchanged ? "(unchanged)" : `(${input.channels.length === 0 ? "none" : input.channels.join(", ")})`),
  );
}

export interface SetThresholdsInput extends Omit<Target, "scope" | "project"> {
  /** Each key: absent leaves it, null removes it (the agent's default). */
  events?: string[] | null;
  diskPercent?: number | null;
  memoryPercent?: number | null;
  certWarnDays?: number | null;
  cooldown?: string | null;
}

const outOfRange = (value: number | null | undefined, range: { min: number; max: number }): boolean => value !== undefined && value !== null && (!Number.isInteger(value) || value < range.min || value > range.max);

/** Sets the server's alert rules: the events it sends, the disk and memory thresholds, the certificate warning and the cooldown. Server only: a project's override has no thresholds. */
export async function setThresholds(ctx: OpsContext, input: SetThresholdsInput): Promise<OpResult<NotificationsOutcome>> {
  return audited(
    ctx,
    "notifications_thresholds",
    "server alert rules",
    async () => {
      const refused = requireScope(ctx, "config");
      if (refused) return refused;
      const target: Target = { scope: "server", baseHash: input.baseHash, comment: input.comment };
      const bad = badTarget(target);
      if (bad) return bad;
      if (outOfRange(input.diskPercent, PERCENT_RANGE)) return invalid("diskPercent", `The disk threshold is a whole number between ${PERCENT_RANGE.min} and ${PERCENT_RANGE.max}.`);
      if (outOfRange(input.memoryPercent, PERCENT_RANGE)) return invalid("memoryPercent", `The memory threshold is a whole number between ${PERCENT_RANGE.min} and ${PERCENT_RANGE.max}.`);
      if (outOfRange(input.certWarnDays, CERT_DAYS_RANGE)) return invalid("certWarnDays", `The certificate warning is a whole number of days between ${CERT_DAYS_RANGE.min} and ${CERT_DAYS_RANGE.max}.`);
      if (typeof input.cooldown === "string" && durationSeconds(input.cooldown) === null) return invalid("cooldown", "Not a duration. A number and a unit, for example 90s, 5m, 1h30m or 7d.");
      const events = await knownEvents(ctx, input.events);
      if (!events.ok) return events;
      const change: RulesChange = { events: events.value, diskPercent: input.diskPercent, memoryPercent: input.memoryPercent, certWarnDays: input.certWarnDays, cooldown: input.cooldown };
      return edit(ctx, target, (block) => rulesOps(block, change));
    },
    (o) => (o.unchanged ? "(unchanged)" : ""),
  );
}

export interface SetLinksInput extends Omit<Target, "scope" | "project"> {
  /** Where the dashboard answers; null: messages link nowhere. */
  url: string | null;
}

/** Says where the dashboard is, so that each message a server sends links to the page of what it is about. */
export async function setLinks(ctx: OpsContext, input: SetLinksInput): Promise<OpResult<NotificationsOutcome>> {
  return audited(
    ctx,
    "notifications_links",
    "server alert links",
    async () => {
      const refused = requireScope(ctx, "config");
      if (refused) return refused;
      const target: Target = { scope: "server", baseHash: input.baseHash, comment: input.comment };
      const bad = badTarget(target);
      if (bad) return bad;
      const result = await edit(ctx, target, (block) => linksOps(block, input.url));
      // An agent from before the key refuses a file that has it.
      if (!result.ok && input.url !== null && /dashboard_url/.test(JSON.stringify(result.error)) && /unknown/i.test(JSON.stringify(result.error))) return failure("conflict", "The agent of this server is too old to link its messages. Update it first.", 409);
      return result;
    },
    (o) => (o.unchanged ? "(unchanged)" : input.url === null ? "(none)" : `(${input.url})`),
  );
}

/** Sends a test message on every channel of the server and says, channel by channel, whether it arrived. */
export async function testNotifications(ctx: OpsContext): Promise<OpResult<TestResult>> {
  return audited(
    ctx,
    "notifications_test",
    "test message",
    async () => {
      const refused = requireScope(ctx, "deploy");
      if (refused) return refused;
      try {
        return ok(await ctx.agent.send("POST /v2/notifications/test", {}));
      } catch (err) {
        return fromError(err);
      }
    },
    (r) => `(${r.channels.filter((c) => c.ok).length} of ${r.channels.length} delivered)`,
  );
}
