import type { ChannelResult, ConnectionView, NotificationRecord, NotificationStatus, NotificationsView, Op, ProbeFailure, ProjectView, TestResult } from "@/contract/types";
import { splitConnectionRef, type PickerData } from "@/lib/connections-core";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import type { Reach } from "@/lib/status-core";

// Where a server's alerts go, as pure functions. The truth is two files on the agent: `notifications:` of server.yaml (channels,
// events, thresholds, cooldown) and `notifications:` of a project's file (channels and events that replace the server's for that
// project). A channel is a connection "<type>/<name>" of a type whose slots include "notifications"; the connection library puts it
// on the server and the file names it. Nothing here is desired state kept by the dashboard.

/** The slot name of the registry: the connection types that may be a notification channel. */
export const NOTIFICATIONS_SLOT = "notifications";

/** The events an agent can send (model.KnownEvents), in the order the forms list them. */
export const KNOWN_EVENTS: { value: string; label: string }[] = [
  { value: "deployment.succeeded", label: "A deployment succeeded" },
  { value: "deployment.failed", label: "A deployment failed" },
  { value: "deployment.rolled_back", label: "A deployment failed and was rolled back" },
  { value: "deployment.rollback_failed", label: "A deployment failed and the previous version could not be restored" },
  { value: "deployment.pending_approval", label: "A deployment waits for approval" },
  { value: "service.down", label: "A service went down" },
  { value: "service.degraded", label: "A service lost some of its replicas" },
  { value: "service.recovered", label: "A service recovered" },
  { value: "job.failed", label: "A job failed" },
  { value: "job.recovered", label: "A job recovered" },
  { value: "job.missed", label: "Scheduled runs were missed (the agent was not running)" },
  { value: "certificate.expiring", label: "A certificate is about to expire" },
  { value: "certificate.renewed", label: "A certificate was renewed" },
  { value: "proxy.drifted", label: "The proxy no longer serves what the agent applied" },
  { value: "engine.down", label: "The Docker engine stopped answering" },
  { value: "engine.recovered", label: "The Docker engine answers again" },
  { value: "disk.high", label: "A disk is nearly full" },
  { value: "disk.recovered", label: "A disk is back under its threshold" },
  { value: "disk.filling", label: "A disk will be full within a week" },
  { value: "memory.low", label: "Memory is low" },
  { value: "agent.started", label: "The agent started (a reboot or a crash loop shows)" },
  { value: "dashboard.unreachable", label: "The server cannot reach the dashboard" },
  { value: "dashboard.recovered", label: "The server reaches the dashboard again" },
  { value: "traffic.errors", label: "A site answers too many requests with an error" },
  { value: "traffic.recovered", label: "A site answers normally again" },
  { value: "image.outdated", label: "An image that runs has an update" },
  { value: "image.vulnerable", label: "An image that runs has a new critical vulnerability to fix" },
  { value: "server.unreachable", label: "Another server stopped answering the dashboard" },
  { value: "server.recovered", label: "Another server answers again" },
];

/** What a server sends when its file names no events (model.DefaultEvents): what needs attention, not every routine success. */
export const DEFAULT_EVENTS: readonly string[] = [
  "deployment.failed",
  "deployment.rolled_back",
  "deployment.rollback_failed",
  "deployment.pending_approval",
  "service.down",
  "service.degraded",
  "service.recovered",
  "job.failed",
  "job.recovered",
  "certificate.expiring",
  "certificate.renewed",
  "proxy.drifted",
  "traffic.errors",
  "traffic.recovered",
  "image.outdated",
  "image.vulnerable",
  "disk.filling",
  "server.unreachable",
  "server.recovered",
];

export const DEFAULT_DISK_PERCENT = 85;
export const DEFAULT_MEMORY_PERCENT = 90;
export const DEFAULT_CERT_WARN_DAYS = 14;
export const DEFAULT_COOLDOWN = "5m";
/** The bounds the agent enforces (model/validate_server.go): percentages 1..100, certificate warning 1..365 days. */
export const PERCENT_RANGE = { min: 1, max: 100 } as const;
export const CERT_DAYS_RANGE = { min: 1, max: 365 } as const;

const DURATION = /^(\d+(\.\d+)?(ns|us|µs|ms|s|m|h|d))+$/;
const UNIT_SECONDS: Record<string, number> = { ns: 1e-9, us: 1e-6, µs: 1e-6, ms: 1e-3, s: 1, m: 60, h: 3600, d: 86_400 };

/** A duration of the file ("90s", "1h30m", "7d") in seconds, or null when it is not one. */
export function durationSeconds(text: string): number | null {
  const t = text.trim();
  if (!DURATION.test(t)) return null;
  let total = 0;
  for (const [, n, , unit] of t.matchAll(/(\d+(\.\d+)?)(ns|us|µs|ms|s|m|h|d)/g)) total += Number(n) * UNIT_SECONDS[unit];
  return total;
}

export const eventLabel = (value: string): string => KNOWN_EVENTS.find((e) => e.value === value)?.label ?? value;

/** The events a selection holds, in the order of KNOWN_EVENTS, then any the agent names that this list does not know. */
export function toggleEvent(selected: readonly string[], value: string, on: boolean): string[] {
  const next = new Set(selected);
  if (on) next.add(value);
  else next.delete(value);
  const known = KNOWN_EVENTS.map((e) => e.value).filter((e) => next.has(e));
  return [...known, ...[...next].filter((e) => !KNOWN_EVENTS.some((k) => k.value === e))];
}

// ---- Slots: where channels are written -------------------------------------------------------------------------------------

/** The file a list of channels is written into: the server's, or one project's on that server. */
export type NotificationSlot = { kind: "server"; serverId: string } | { kind: "project"; serverId: string; project: string };

export const serverSlot = (serverId: string): NotificationSlot => ({ kind: "server", serverId });
export const projectSlot = (serverId: string, project: string): NotificationSlot => ({ kind: "project", serverId, project });

export const slotKey = (slot: NotificationSlot): string => (slot.kind === "server" ? `server:${slot.serverId}` : `project:${slot.serverId}:${slot.project}`);

// ---- Reading the `notifications:` section of a file --------------------------------------------------------------------------

/** What a file says under `notifications:`. Absent keys are null or empty: the agent's defaults (server) or the server's (project). */
export interface NotificationsBlock {
  /** The file has a `notifications:` key. */
  present: boolean;
  /** The keys under it, dotted ("channels", "thresholds.disk_percent"): the agent refuses to delete a key that is not there. */
  has: ReadonlySet<string>;
  name: string | null;
  channels: string[];
  /** null: the key is absent. For a server that means the default events; an empty list means none. */
  events: string[] | null;
  diskPercent: number | null;
  memoryPercent: number | null;
  certWarnDays: number | null;
  cooldown: string | null;
  /** Where the dashboard answers, for the link of each message; null when messages link nowhere. */
  dashboardUrl: string | null;
}

export type Read<T> = { ok: true; value: T } | { ok: false; error: string };

const EMPTY_BLOCK: NotificationsBlock = { present: false, has: new Set(), name: null, channels: [], events: null, diskPercent: null, memoryPercent: null, certWarnDays: null, cooldown: null, dashboardUrl: null };

class Unreadable extends Error {}

interface Line {
  indent: number;
  text: string;
}

/** `text` without its trailing comment: a `#` starts one at the start of a value or after a space, outside quotes. */
function withoutComment(text: string): string {
  let quote = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === "\\" && quote === '"') i++;
      else if (c === quote) quote = "";
    } else if ((c === '"' || c === "'") && (i === 0 || /[\s[,]/.test(text[i - 1]))) quote = c;
    else if (c === "#" && (i === 0 || /\s/.test(text[i - 1]))) return text.slice(0, i);
  }
  return text;
}

function scalar(raw: string): string | null {
  const t = raw.trim();
  if (t === "" || t === "~" || t === "null") return null;
  if (t.startsWith('"')) {
    try {
      const v: unknown = JSON.parse(t);
      if (typeof v === "string") return v;
    } catch {
      // falls through to the refusal
    }
    throw new Unreadable(`${t} is not a quoted string it reads`);
  }
  if (t.startsWith("'")) {
    if (t.length < 2 || !t.endsWith("'")) throw new Unreadable(`${t} is not a quoted string it reads`);
    return t.slice(1, -1).replaceAll("''", "'");
  }
  if (/^[&*!|>{[]/.test(t)) throw new Unreadable(`${t} uses an anchor, a tag, a block scalar or a nested flow collection`);
  return t;
}

function flowList(raw: string): string[] {
  const t = raw.trim();
  if (!t.endsWith("]")) throw new Unreadable(`${t} is not a closed list`);
  const items: string[] = [];
  let quote = "";
  let start = 1;
  const inner = t.slice(0, -1);
  for (let i = 1; i <= inner.length; i++) {
    const c = inner[i];
    if (quote) {
      if (c === "\\" && quote === '"') i++;
      else if (c === quote) quote = "";
    } else if (c === '"' || c === "'") quote = c;
    else if (c === "," || i === inner.length) {
      const item = inner.slice(start, i);
      if (item.trim() !== "") items.push(item);
      start = i + 1;
    }
  }
  if (quote) throw new Unreadable(`${t} has an unclosed quote`);
  return items.map((i) => {
    const v = scalar(i);
    if (v === null) throw new Unreadable("a list holds an empty item");
    return v;
  });
}

type Value = string | null | string[] | { [key: string]: Value };

function sequence(lines: readonly Line[], from: number, indent: number): { items: string[]; next: number } {
  const items: string[] = [];
  let i = from;
  while (i < lines.length && lines[i].indent === indent && /^-(\s|$)/.test(lines[i].text)) {
    const v = scalar(lines[i].text.slice(1));
    if (v === null || /^[^\s"']+:(\s|$)/.test(v)) throw new Unreadable("a list holds something other than plain values");
    items.push(v);
    i++;
  }
  return { items, next: i };
}

function mapping(lines: readonly Line[], from: number, indent: number): { map: Record<string, Value>; next: number } {
  const map: Record<string, Value> = {};
  let i = from;
  while (i < lines.length && lines[i].indent === indent) {
    const m = /^("[^"]*"|'[^']*'|[^\s:#"'][^:]*?)\s*:(?:\s+(.*))?$/.exec(lines[i].text);
    if (!m) throw new Unreadable(`"${lines[i].text}" is not a key`);
    const key = scalar(m[1]);
    if (key === null) throw new Unreadable("a key is empty");
    const rest = (m[2] ?? "").trim();
    i++;
    if (rest !== "") {
      map[key] = rest.startsWith("[") ? flowList(rest) : scalar(rest);
      continue;
    }
    const n = lines[i];
    if (n && (n.indent > indent || (n.indent === indent && /^-(\s|$)/.test(n.text)))) {
      if (/^-(\s|$)/.test(n.text)) {
        const s = sequence(lines, i, n.indent);
        map[key] = s.items;
        i = s.next;
      } else {
        const sub = mapping(lines, i, n.indent);
        map[key] = sub.map;
        i = sub.next;
      }
    } else map[key] = null;
  }
  if (i < lines.length && lines[i].indent > indent) throw new Unreadable("an entry is indented unexpectedly");
  return { map, next: i };
}

const asList = (v: Value | undefined, what: string): string[] | null => {
  if (v === undefined || v === null) return null;
  if (!Array.isArray(v)) throw new Unreadable(`${what} is not a list`);
  return v;
};

const asInt = (v: Value | undefined, what: string): number | null => {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string" || !/^\d+$/.test(v)) throw new Unreadable(`${what} is not a whole number`);
  return Number(v);
};

/**
 * The `notifications:` section of a server or project file. Only what the agent's own edits and a hand-written section use is
 * read (block or flow lists, plain or quoted scalars, one level of nesting); anything else is refused with the reason, and the
 * page then says to edit the file, since a guess about a section it cannot read could lose a channel.
 */
export function readNotifications(content: string): Read<NotificationsBlock> {
  try {
    const rows = content.split(/\r?\n/);
    const at = rows.findIndex((r) => /^notifications\s*:/.test(r));
    if (at < 0) return { ok: true, value: EMPTY_BLOCK };
    const inline = withoutComment(rows[at].replace(/^notifications\s*:/, "")).trim();
    if (inline !== "") {
      if (inline === "{}" || inline === "~" || inline === "null") return { ok: true, value: { ...EMPTY_BLOCK, present: true } };
      throw new Unreadable("`notifications:` is written inline");
    }
    const lines: Line[] = [];
    for (const row of rows.slice(at + 1)) {
      const text = withoutComment(row).trimEnd();
      if (text.trim() === "") continue;
      const indent = text.length - text.trimStart().length;
      if (indent === 0) break;
      if (text.slice(0, indent).includes("\t")) throw new Unreadable("a line is indented with a tab");
      lines.push({ indent, text: text.trimStart() });
    }
    const { map } = lines.length === 0 ? { map: {} as Record<string, Value> } : mapping(lines, 0, lines[0].indent);
    const t = map.thresholds;
    if (t !== undefined && t !== null && (typeof t !== "object" || Array.isArray(t))) throw new Unreadable("thresholds is not a mapping");
    const thresholds = (t ?? {}) as Record<string, Value>;
    const name = map.name ?? null;
    const cooldown = map.cooldown ?? null;
    if (typeof name !== "string" && name !== null) throw new Unreadable("name is not text");
    const dashboardUrl = map.dashboard_url ?? null;
    if (typeof dashboardUrl !== "string" && dashboardUrl !== null) throw new Unreadable("dashboard_url is not text");
    if (typeof cooldown !== "string" && cooldown !== null) throw new Unreadable("cooldown is not a duration");
    const has = new Set<string>(Object.keys(map));
    for (const k of Object.keys(thresholds)) has.add(`thresholds.${k}`);
    return {
      ok: true,
      value: {
        present: true,
        has,
        name,
        channels: asList(map.channels, "channels") ?? [],
        events: asList(map.events, "events"),
        diskPercent: asInt(thresholds.disk_percent, "disk_percent"),
        memoryPercent: asInt(thresholds.memory_percent, "memory_percent"),
        certWarnDays: asInt(thresholds.cert_warn_days, "cert_warn_days"),
        cooldown,
        dashboardUrl,
      },
    };
  } catch (err) {
    if (!(err instanceof Unreadable)) throw err;
    return { ok: false, error: `The notifications section is written in a way this page does not read (${err.message}). Edit the file in the configuration editor.` };
  }
}

// ---- Writing it: the edits ------------------------------------------------------------------------------------------------

const sameList = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/** Builds the edits one section needs: sets what changed, deletes what is now empty and is in the file (the agent refuses to delete a key that is not there). */
class Edits {
  readonly ops: Op[] = [];
  private readonly has: Set<string>;
  constructor(private readonly current: NotificationsBlock) {
    this.has = new Set(current.has);
  }
  /** `value` undefined removes the key. `unchanged` says the file already holds it. */
  put(key: string, value: unknown, unchanged: boolean): void {
    const path = ["notifications", ...key.split(".")];
    if (value === undefined) {
      if (!this.has.delete(key)) return;
      this.ops.push({ op: "delete", path });
    } else if (!(unchanged && this.has.has(key))) {
      this.has.add(key);
      this.ops.push({ op: "set", path, value });
    }
  }
  /** The edits, with the empty parents gone: `thresholds` with no key left, and for a project the whole section. */
  finish(scope: "server" | "project"): Op[] {
    if (this.ops.length === 0) return [];
    if (this.has.has("thresholds") && ![...this.has].some((k) => k.startsWith("thresholds."))) this.ops.push({ op: "delete", path: ["notifications", "thresholds"] });
    if (scope === "project" && this.has.size === 0 && this.current.present) return [{ op: "delete", path: ["notifications"] }];
    return this.ops;
  }
}

export interface ChannelsChange {
  channels: readonly string[];
  /** Absent: untouched. null: the key goes (the server's default events, or the server's events for a project). */
  events?: readonly string[] | null;
}

/**
 * The edits that make a file's channels (and events) what `change` says. Empty channels remove the key (a project then follows
 * the server's); a project with nothing left loses its whole `notifications:` section. No edit when the file already says it.
 */
export function channelsOps(scope: "server" | "project", current: NotificationsBlock, change: ChannelsChange): Op[] {
  const edits = new Edits(current);
  edits.put("channels", change.channels.length === 0 ? undefined : [...change.channels], sameList(change.channels, current.channels));
  if (change.events !== undefined) {
    // A server's empty list means "nothing"; a project's means "the server's".
    const drop = change.events === null || (scope === "project" && change.events.length === 0);
    edits.put("events", drop ? undefined : [...(change.events as readonly string[])], !drop && current.events !== null && sameList(change.events as readonly string[], current.events));
  }
  return edits.finish(scope);
}

/** The edit that makes messages link to the dashboard at `url`, or to nothing (null). */
export function linksOps(current: NotificationsBlock, url: string | null): Op[] {
  const edits = new Edits(current);
  edits.put("dashboard_url", url ?? undefined, url === current.dashboardUrl);
  return edits.finish("server");
}

/** What the server's alert rules say: undefined leaves the key as it is, null removes it (the agent's default). */
export interface RulesChange {
  events?: readonly string[] | null;
  diskPercent?: number | null;
  memoryPercent?: number | null;
  certWarnDays?: number | null;
  cooldown?: string | null;
}

/** The edits for the server's events, thresholds and cooldown: only what `change` names. */
export function rulesOps(current: NotificationsBlock, change: RulesChange): Op[] {
  const edits = new Edits(current);
  if (change.events !== undefined) edits.put("events", change.events === null ? undefined : [...change.events], change.events !== null && current.events !== null && sameList(change.events, current.events));
  const number = (key: string, value: number | null | undefined, held: number | null) => {
    if (value !== undefined) edits.put(`thresholds.${key}`, value === null ? undefined : value, value === held);
  };
  number("disk_percent", change.diskPercent, current.diskPercent);
  number("memory_percent", change.memoryPercent, current.memoryPercent);
  number("cert_warn_days", change.certWarnDays, current.certWarnDays);
  if (change.cooldown !== undefined) edits.put("cooldown", change.cooldown === null ? undefined : change.cooldown, change.cooldown === current.cooldown);
  return edits.finish("server");
}

// ---- The rules form: thresholds and cooldown, as typed -------------------------------------------------------------------------

export interface RulesDraft {
  diskPercent: string;
  memoryPercent: string;
  certWarnDays: string;
  cooldown: string;
}

export type RulesErrors = Partial<Record<keyof RulesDraft, string>>;

export interface RulesValue {
  diskPercent: number | null;
  memoryPercent: number | null;
  certWarnDays: number | null;
  cooldown: string | null;
}

/** The form's fields for a server's section: empty means the agent's default. */
export function rulesDraft(block: NotificationsBlock | undefined): RulesDraft {
  return {
    diskPercent: block?.diskPercent?.toString() ?? "",
    memoryPercent: block?.memoryPercent?.toString() ?? "",
    certWarnDays: block?.certWarnDays?.toString() ?? "",
    cooldown: block?.cooldown ?? "",
  };
}

function wholeNumber(text: string, what: string, range: { min: number; max: number }): { value: number | null } | { error: string } {
  const t = text.trim();
  if (t === "") return { value: null };
  if (!/^\d+$/.test(t)) return { error: `${what} is a whole number.` };
  const n = Number(t);
  return n < range.min || n > range.max ? { error: `${what} is between ${range.min} and ${range.max}.` } : { value: n };
}

export function parseRules(draft: RulesDraft): { ok: true; value: RulesValue } | { ok: false; errors: RulesErrors } {
  const errors: RulesErrors = {};
  const disk = wholeNumber(draft.diskPercent, "The disk threshold", PERCENT_RANGE);
  const memory = wholeNumber(draft.memoryPercent, "The memory threshold", PERCENT_RANGE);
  const days = wholeNumber(draft.certWarnDays, "The certificate warning", CERT_DAYS_RANGE);
  if ("error" in disk) errors.diskPercent = disk.error;
  if ("error" in memory) errors.memoryPercent = memory.error;
  if ("error" in days) errors.certWarnDays = days.error;
  const cooldown = draft.cooldown.trim();
  if (cooldown !== "" && durationSeconds(cooldown) === null) errors.cooldown = "Not a duration. A number and a unit, for example 90s, 5m, 1h30m or 7d.";
  if ("error" in disk || "error" in memory || "error" in days || errors.cooldown) return { ok: false, errors };
  return { ok: true, value: { diskPercent: disk.value, memoryPercent: memory.value, certWarnDays: days.value, cooldown: cooldown === "" ? null : cooldown } };
}

// ---- Channels: what they are and whether the server holds them -------------------------------------------------------------

export type ChannelState = "ready" | "absent" | "incomplete" | "invalid" | "unknown";

export interface ChannelStatus {
  ref: string;
  type: string;
  name: string;
  state: ChannelState;
  /** A sentence for a person. */
  message: string;
}

/**
 * Whether each channel of a file is something the server can use: its connection is declared in the server's file and holds its
 * secrets. `known` is false when the server did not answer, and nothing is claimed then.
 */
export function channelStatuses(refs: readonly string[], connections: readonly ConnectionView[], known: boolean): ChannelStatus[] {
  return refs.map((ref): ChannelStatus => {
    const parts = splitConnectionRef(ref);
    if (!parts) return { ref, type: "", name: ref, state: "invalid", message: `"${ref}" is not a connection: a channel is written "type/name".` };
    const base = { ref, type: parts.type, name: parts.name };
    if (!known) return { ...base, state: "unknown", message: "The server does not answer: whether it holds this connection is not known." };
    const view = connections.find((c) => c.name === ref);
    if (!view?.defined) return { ...base, state: "absent", message: `${ref} is not on this server.` };
    if (view.missing.length > 0) return { ...base, state: "incomplete", message: `${ref} is on this server but has no value for ${view.missing.join(", ")}.` };
    return { ...base, state: "ready", message: `${ref} is on this server.` };
  });
}

/** The channels that need an action: those the library can put on the server. */
export const needsAssignment = (s: ChannelStatus): boolean => s.state === "absent" || s.state === "incomplete";

/** Which channels a project's events go to: its own when it lists any, else the server's. */
export function effectiveChannels(server: readonly string[], project: NotificationsView | undefined): { channels: string[]; from: "project" | "server" } {
  return project && project.channels.length > 0 ? { channels: [...project.channels], from: "project" } : { channels: [...server], from: "server" };
}

/** The events a project is told about: its own, else the server's, else the agent's default. */
export function effectiveEvents(server: readonly string[] | null, project: NotificationsView | undefined): string[] {
  if (project && project.events.length > 0) return [...project.events];
  return [...(server ?? DEFAULT_EVENTS)];
}

/** A short line for a list of events: how many, or that the default applies. */
export function eventsSummary(events: readonly string[] | null): string {
  if (events === null) return `Default events (${DEFAULT_EVENTS.length})`;
  if (events.length === 0) return "No events";
  return `${events.length} ${events.length === 1 ? "event" : "events"}`;
}

// ---- Tests and history ------------------------------------------------------------------------------------------------------

const FAILURE_TEXT: Record<ProbeFailure, string> = {
  timeout: "timed out",
  refused: "could not connect",
  rejected: "was rejected",
  unsupported: "cannot be tested",
  other: "failed",
};

export function describeChannelResult(r: ChannelResult): string {
  return r.ok ? `${r.channel}: delivered` : `${r.channel}: ${FAILURE_TEXT[r.reason ?? "other"]}`;
}

/** The sentence over the per-channel lines of a test, and how to colour it. */
export function testSummary(result: TestResult): { tone: "success" | "warning" | "danger"; text: string } {
  const sent = result.channels.length;
  if (sent === 0) return { tone: "warning", text: "No channel is configured: nothing was sent." };
  const failed = result.channels.filter((c) => !c.ok).length;
  if (failed === 0) return { tone: "success", text: sent === 1 ? "The test message was delivered." : `The test message was delivered on all ${sent} channels.` };
  if (failed === sent) return { tone: "danger", text: sent === 1 ? "The test message was not delivered." : `The test message reached none of the ${sent} channels.` };
  return { tone: "warning", text: `The test message reached ${sent - failed} of ${sent} channels.` };
}

export const STATUS_LABEL: Record<NotificationStatus, { text: string; tone: "success" | "warning" | "danger" | "muted" }> = {
  delivered: { text: "Delivered", tone: "success" },
  partial: { text: "Partly delivered", tone: "warning" },
  failed: { text: "Not delivered", tone: "danger" },
  dropped: { text: "Dropped", tone: "danger" },
  no_channel: { text: "No channel", tone: "warning" },
  suppressed: { text: "Suppressed", tone: "muted" },
};

// ---- The page ---------------------------------------------------------------------------------------------------------------------

/** One project of a server, with what it overrides. */
export interface ProjectOverride {
  project: string;
  /** The hash of the project's file as the snapshot holds it: an edit names it as its base. */
  hash: string;
  overridden: boolean;
  channels: ChannelStatus[];
  /** The project's own events; empty means the server's. */
  events: string[];
}

export interface ServerCard {
  serverId: string;
  serverName: string;
  reach: Reach;
  error?: string;
  /** Whether the page may write to this server's files. */
  writable: boolean;
  /** The server's section, or why it cannot be shown. Absent when the server did not answer. */
  config?: Read<{ hash: string; block: NotificationsBlock }>;
  channels: ChannelStatus[];
  overrides: ProjectOverride[];
  history: NotificationRecord[];
  picker: PickerData;
  /** Where this dashboard answers, when it knows: what the messages can link to. */
  dashboardUrl: string | null;
}

export interface CardInput {
  snapshot: Pick<ServerSnapshot, "server" | "reach" | "error" | "info" | "projects" | "connections">;
  /** The server's file: its hash and its section. Absent when it was not read. */
  config?: Read<{ hash: string; block: NotificationsBlock }>;
  history: readonly NotificationRecord[];
  picker: PickerData;
  dashboardUrl?: string | null;
}

function overrideOf(project: ProjectView, connections: readonly ConnectionView[], known: boolean): ProjectOverride {
  const own = project.notifications;
  return {
    project: project.name,
    hash: project.hash,
    overridden: Boolean(own && (own.channels.length > 0 || own.events.length > 0)),
    channels: channelStatuses(own?.channels ?? [], connections, known),
    events: own?.events ?? [],
  };
}

/** What the page shows of one server, from its snapshot, its file and its history. */
export function buildCard({ snapshot, config, history, picker, dashboardUrl = null }: CardInput): ServerCard {
  const { server, reach, info, connections } = snapshot;
  const known = reach === "up";
  return {
    serverId: server.id,
    serverName: server.name,
    reach,
    ...(snapshot.error === undefined ? {} : { error: snapshot.error }),
    writable: known && server.canDeploy && !info?.read_only,
    ...(config === undefined ? {} : { config }),
    channels: channelStatuses(config?.ok ? config.value.block.channels : [], connections, known),
    overrides: snapshot.projects.map((p) => overrideOf(p, connections, known)).sort((a, b) => Number(b.overridden) - Number(a.overridden) || a.project.localeCompare(b.project)),
    history: [...history],
    picker,
    dashboardUrl,
  };
}

/** Servers that need a look come first: unreachable, then those with a channel that is not on the server, then the rest by name. */
export function orderCards(cards: readonly ServerCard[]): ServerCard[] {
  const rank = (c: ServerCard): number => (c.reach !== "up" ? 0 : c.channels.some(needsAssignment) || c.overrides.some((o) => o.channels.some(needsAssignment)) ? 1 : 2);
  return [...cards].sort((a, b) => rank(a) - rank(b) || a.serverName.localeCompare(b.serverName));
}
