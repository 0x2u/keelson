// The address Keelson is served at, and moving it to a domain of the operator's own (Settings, Address). Like the one-click update
// (lib/updater-core.ts) the dashboard touches nothing on the host: it checks the name, drops a request file holding only that name
// into the directory it shares with the host, and a unit that `install.sh` set up (deploy/address.sh) validates it again, switches
// the stack to it and goes back to the old name when the new one does not answer, reporting in a status file. Both files are read
// here as untrusted. Pure; the files are read and written in lib/address.ts.

import { REQUEST_STALE_MS, RUN_STALE_MS } from "@/lib/updater-core";

export const ADDRESS_REQUEST_FILE = "address-request.json";
export const ADDRESS_STATUS_FILE = "address-status.json";

const MESSAGE_MAX = 400;
const NAME_MAX = 253;

function parseObject(text: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(text);
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Whether updater.json says the host can change the address: `{"version":1,"installed":true,"address":true}`. An older host writes no `address`. */
export function parseAddressMarker(text: string | null): boolean {
  if (text === null) return false;
  const o = parseObject(text);
  return o !== null && o.version === 1 && o.installed === true && o.address === true;
}

// ---- Names --------------------------------------------------------------------------------------------------------------

/**
 * A DNS name the host accepts: lowercase letters, digits, hyphens and dots; two labels at least, each of 1 to 63 characters that
 * neither starts nor ends with a hyphen, and a last label that is not all digits (so an IP address is not one). The host checks the
 * same again, and nothing else of the request reaches a command or a file.
 */
export function isDomainName(name: string): boolean {
  if (name.length < 3 || name.length > NAME_MAX) return false;
  const labels = name.split(".");
  if (labels.length < 2) return false;
  if (!labels.every((l) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(l))) return false;
  return !/^[0-9]+$/.test(labels[labels.length - 1] ?? "");
}

/** What was typed, as the name the host takes: no scheme, path or port, lower case. Null when it is not a name. */
export function normalizeDomain(input: string): string | null {
  const t = input.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  return isDomainName(t) ? t : null;
}

/** Why a typed name cannot be used, in a sentence; undefined when it can. */
export function domainProblem(input: string): string | undefined {
  const t = input.trim();
  if (t === "") return "Type the name, for example keelson.example.com.";
  if (/^[0-9.:]+$/.test(t.replace(/^https?:\/\//, "").replace(/\/.*$/, ""))) return "That is an IP address: a certificate can only be issued for a name.";
  if (normalizeDomain(t) === null) return "That is not a domain name: letters, digits and hyphens in labels separated by dots, with at least two labels.";
  return undefined;
}

const DASHED_IP = /^(\d{1,3})-(\d{1,3})-(\d{1,3})-(\d{1,3})\.sslip\.io$/;

/** The generated address of this machine (`a-b-c-d.sslip.io`) and the IP behind it, or null when the host is not one. */
export function generatedBase(host: string | null | undefined): { base: string; ip: string } | null {
  const m = DASHED_IP.exec((host ?? "").toLowerCase());
  if (!m) return null;
  const parts = m.slice(1, 5);
  if (parts.some((p) => Number(p) > 255 || (p.length > 1 && p.startsWith("0")))) return null;
  return { base: m[0], ip: parts.join(".") };
}

export type AddressKind = "generated" | "custom" | "local";

/** How the dashboard is served: at the sslip.io name of this machine, at a name of the operator's, or on this machine only. */
export function addressKind(publicUrl: string | null): AddressKind {
  if (publicUrl === null) return "local";
  let host: string;
  try {
    const u = new URL(publicUrl);
    if (u.protocol !== "https:") return "local";
    host = u.hostname;
  } catch {
    return "local";
  }
  return generatedBase(host) ? "generated" : "custom";
}

/**
 * The name a service gets when it is made with no domain, on a machine whose address is the generated one: `<service>-<project>.<a-b-c-d>.sslip.io`,
 * HTTPS with no DNS to set up. Null when the address is not a generated one, or the names cannot make a DNS label.
 */
export function generatedHost(publicUrl: string | null, project: string, service: string): string | null {
  if (publicUrl === null) return null;
  let host: string;
  try {
    host = new URL(publicUrl).hostname;
  } catch {
    return null;
  }
  const gen = generatedBase(host);
  if (!gen) return null;
  const label = `${service}-${project}`.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
  return label === "" || label.length > 63 ? null : `${label}.${gen.base}`;
}

// ---- The request and the status -------------------------------------------------------------------------------------------

/** The request file's exact content: one line. The host reads only `domain`, and only when it is a DNS name. */
export function buildAddressRequest(domain: string, now: Date): string {
  return JSON.stringify({ domain, requested_at: now.toISOString() });
}

export type AddressState = "running" | "done" | "failed" | "rolled_back";
export type AddressPhase = "validating" | "applying" | "checking" | "rolling-back" | "done";

const STATES: readonly string[] = ["running", "done", "failed", "rolled_back"] satisfies AddressState[];
const PHASES: readonly string[] = ["validating", "applying", "checking", "rolling-back", "done"] satisfies AddressPhase[];

/** What the host reports about a run, checked and with times in ms since the epoch. */
export interface AddressStatus {
  state: AddressState;
  phase: AddressPhase;
  from: string;
  to: string;
  message: string;
  startedAt: number;
  finishedAt: number | null;
}

function clean(text: string, max: number): string {
  return text.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max);
}

function time(value: unknown): number | null {
  if (typeof value !== "string" || value.length > 40) return null;
  const at = Date.parse(value);
  return Number.isFinite(at) ? at : null;
}

/** address-status.json as the host writes it, or null when it is not that (missing, garbage, a shape that does not fit). */
export function parseAddressStatus(text: string | null): AddressStatus | null {
  if (text === null) return null;
  const o = parseObject(text);
  if (!o) return null;
  const { state, phase, from, to, message, started_at: started, finished_at: finished } = o;
  if (typeof state !== "string" || !STATES.includes(state) || typeof phase !== "string" || !PHASES.includes(phase)) return null;
  if (typeof from !== "string" || typeof to !== "string" || typeof message !== "string") return null;
  const startedAt = time(started);
  if (startedAt === null) return null;
  const hasFinish = !(finished === "" || finished === undefined || finished === null);
  const finishedAt = hasFinish ? time(finished) : null;
  if (hasFinish && finishedAt === null) return null;
  return { state: state as AddressState, phase: phase as AddressPhase, from: clean(from, NAME_MAX), to: clean(to, NAME_MAX), message: clean(message, MESSAGE_MAX), startedAt, finishedAt };
}

/** The time a request file was made, when it still waits for the host: present, readable and recent. */
export function pendingAddressRequestAt(text: string | null, now: number): number | null {
  if (text === null) return null;
  const at = time(parseObject(text)?.requested_at);
  return at !== null && now - at < REQUEST_STALE_MS && at - now < REQUEST_STALE_MS ? at : null;
}

export interface AddressPayload {
  /** The host can do it: the updater is installed and its address unit is on. */
  available: boolean;
  status: AddressStatus | null;
  requestedAt: number | null;
}

export function addressPayload(input: { available: boolean; statusText: string | null; requestText: string | null; now: number }): AddressPayload {
  return { available: input.available, status: parseAddressStatus(input.statusText), requestedAt: pendingAddressRequestAt(input.requestText, input.now) };
}

/** A run is in progress: the host reports one that is alive, or a request waits. */
export function addressBusy(payload: Pick<AddressPayload, "status" | "requestedAt">, now: number): boolean {
  const s = payload.status;
  return payload.requestedAt !== null || (s !== null && s.state === "running" && now - s.startedAt < RUN_STALE_MS);
}

// ---- Does the name reach this machine ---------------------------------------------------------------------------------------

/** What the DNS says about a name against the address of this machine. */
export type DnsVerdict = { ok: true } | { ok: false; error: string };

/**
 * Whether the records found for `name` include this machine's public address. `found` is what the name resolves to (empty when it
 * does not resolve yet); `wanted` the address of this machine. Without a known address nothing can be compared and the host's own
 * check (it waits for the new name to answer) decides.
 */
export function dnsVerdict(name: string, found: readonly string[], wanted: string | null): DnsVerdict {
  if (found.length === 0) return { ok: false, error: wanted === null ? `${name} does not resolve yet: create its DNS record, wait a few minutes, then try again.` : `${name} does not resolve yet: create an A record for it that points at ${wanted}, wait a few minutes, then try again.` };
  if (wanted === null || found.includes(wanted)) return { ok: true };
  return { ok: false, error: `${name} points at ${found.join(", ")}, not at this machine (${wanted}): change its DNS record, wait a few minutes, then try again.` };
}

export type AddressCheck = { ok: true; domain: string } | { ok: false; error: string };

/** Whether a change may be asked for now, with a reason a person can read when not. */
export function checkAddressRequest(input: { typed: string; current: string | null; payload: AddressPayload; now: number }): AddressCheck {
  const { typed, current, payload, now } = input;
  if (!payload.available) return { ok: false, error: "Changing the address is not set up on this host: run the install command of Keelson again, as root, on the machine that runs this dashboard." };
  const problem = domainProblem(typed);
  if (problem) return { ok: false, error: problem };
  const domain = normalizeDomain(typed) as string;
  if (current !== null && domain === current.toLowerCase()) return { ok: false, error: `The dashboard is already served at ${domain}.` };
  if (addressBusy(payload, now)) return { ok: false, error: "The address is already being changed." };
  return { ok: true, domain };
}

// ---- What the operator sees after the click -------------------------------------------------------------------------------

export type AddressViewKind = "waiting" | "running" | "done" | "rolled_back" | "failed" | "stalled";

export interface AddressView {
  kind: AddressViewKind;
  text: string;
  /** Keep asking: the run is not over. */
  polling: boolean;
  /** Where the dashboard is now, when the run is done: the page moves there. */
  to?: string;
}

/** How long the page waits for the host to start or to finish before it says so: the new name needs a certificate, which can take a minute or two. */
export const ADDRESS_STALL_MS = 8 * 60 * 1000;

const PHASE_TEXT: Record<AddressPhase, (to: string) => string> = {
  validating: () => "Checking the request.",
  applying: (to) => `Moving the dashboard to ${to}…`,
  checking: (to) => `Waiting for ${to} to answer: its certificate is being issued.`,
  "rolling-back": (to) => `${to} did not answer: going back to the old address.`,
  done: (to) => `The dashboard is at ${to}.`,
};

/** The view of a run asked for at `requestedAt` (ms, the dashboard's clock), given what the host says. */
export function addressView(input: { requestedAt: number; to: string; status: AddressStatus | null; now: number }): AddressView {
  const { requestedAt, to, status, now } = input;
  const mine = status !== null && status.startedAt >= requestedAt - 60_000 && status.to === to;
  if (!mine) {
    return now - requestedAt > ADDRESS_STALL_MS
      ? { kind: "stalled", text: "The host did not start the change. Is the address unit running? Look at keelson-address.path on the machine.", polling: false }
      : { kind: "waiting", text: "Waiting for the host to start the change…", polling: true };
  }
  if (status.state === "done") return { kind: "done", text: PHASE_TEXT.done(status.to), polling: false, to: status.to };
  if (status.state === "rolled_back") return { kind: "rolled_back", text: status.message || `${status.to} did not answer: the dashboard is back at ${status.from}.`, polling: false };
  if (status.state === "failed") return { kind: "failed", text: status.message || "The change failed. The log is on the machine, in the install folder (address.log).", polling: false };
  if (now - status.startedAt > ADDRESS_STALL_MS) return { kind: "stalled", text: "The change takes longer than it should. The log is on the machine, in the install folder (address.log).", polling: false };
  return { kind: "running", text: PHASE_TEXT[status.phase](status.to), polling: true };
}
