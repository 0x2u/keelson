// "Use this machine as a server": the machine that runs the dashboard becomes its first server in one click. Like the one-click
// update (lib/updater-core.ts) the dashboard never touches Docker or the host: it makes a single-use code, drops a request file
// holding only that code into the directory it shares with the host (mounted at /run/keelson), and a unit on the host that
// `install.sh` set up (connect.sh) validates it, installs the Keelson agent there and has it connect out to this dashboard,
// reporting in a status file. The agent then enrols with the code like any server that connects out. Both files are read here
// as untrusted: the directory is shared, whatever is in it is only believed after checking.

import { REQUEST_STALE_MS, RUN_STALE_MS } from "@/lib/updater-core";

export const CONNECT_REQUEST_FILE = "connect-request.json";
export const CONNECT_STATUS_FILE = "connect-status.json";

const MESSAGE_MAX = 400;
const NAME_MAX = 64;

function parseObject(text: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(text);
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Whether updater.json says the host side can do this too: `{"version":1,"installed":true,"connect":true}`. An older host writes no `connect`. */
export function parseConnectMarker(text: string | null): boolean {
  if (text === null) return false;
  const o = parseObject(text);
  return o !== null && o.version === 1 && o.installed === true && o.connect === true;
}

/** The request file's exact content: one line. The host reads only `code`, and only when it has the shape of the codes this dashboard makes. */
export function buildConnectRequest(code: string, now: Date): string {
  return JSON.stringify({ code, requested_at: now.toISOString() });
}

export type ConnectState = "running" | "done" | "failed";
export type ConnectPhase = "validating" | "downloading" | "installing" | "done";

const STATES: readonly string[] = ["running", "done", "failed"] satisfies ConnectState[];
const PHASES: readonly string[] = ["validating", "downloading", "installing", "done"] satisfies ConnectPhase[];

/** What the host reports about a run, checked and with times in ms since the epoch. */
export interface ConnectStatus {
  state: ConnectState;
  phase: ConnectPhase;
  /** What the host calls this machine (its hostname): the name the server will have. */
  name: string;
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

/** connect-status.json as the host writes it, or null when it is not that (missing, garbage, a shape that does not fit): then there is no status. */
export function parseConnectStatus(text: string | null): ConnectStatus | null {
  if (text === null) return null;
  const o = parseObject(text);
  if (!o) return null;
  const { state, phase, name, message, started_at: started, finished_at: finished } = o;
  if (typeof state !== "string" || !STATES.includes(state) || typeof phase !== "string" || !PHASES.includes(phase)) return null;
  if (typeof name !== "string" || typeof message !== "string") return null;
  const startedAt = time(started);
  if (startedAt === null) return null;
  const hasFinish = !(finished === "" || finished === undefined || finished === null);
  const finishedAt = hasFinish ? time(finished) : null;
  if (hasFinish && finishedAt === null) return null;
  return { state: state as ConnectState, phase: phase as ConnectPhase, name: clean(name, NAME_MAX), message: clean(message, MESSAGE_MAX), startedAt, finishedAt };
}

/** The time a request file was made, when it is waiting for the host: present, readable, and made recently (a stale or garbled one does not block a new request). */
export function pendingRequestAt(text: string | null, now: number): number | null {
  if (text === null) return null;
  const at = time(parseObject(text)?.requested_at);
  return at !== null && now - at < REQUEST_STALE_MS && at - now < REQUEST_STALE_MS ? at : null;
}

/** What the progress action answers, and what the client reads. */
export interface ConnectPayload {
  /** The host can do it: the updater is installed and its connect unit is on. */
  available: boolean;
  status: ConnectStatus | null;
  /** When the request that waits for the host to start was made (ms), or null when none waits. */
  requestedAt: number | null;
}

export function connectPayload(input: { available: boolean; statusText: string | null; requestText: string | null; now: number }): ConnectPayload {
  return { available: input.available, status: parseConnectStatus(input.statusText), requestedAt: pendingRequestAt(input.requestText, input.now) };
}

/** A run is in progress: the host reports one that is alive, or a request waits. */
export function connectBusy(payload: Pick<ConnectPayload, "status" | "requestedAt">, now: number): boolean {
  const s = payload.status;
  return payload.requestedAt !== null || (s !== null && s.state === "running" && now - s.startedAt < RUN_STALE_MS);
}

export type ConnectCheck = { ok: true } | { ok: false; error: string };

/** Whether a request may be made now, with a reason a person can read when not. */
export function checkConnectRequest(input: { payload: ConnectPayload; now: number }): ConnectCheck {
  const { payload, now } = input;
  if (!payload.available) return { ok: false, error: "Using this machine is not set up on this host: run the install command of Keelson again, as root, on the machine that runs this dashboard." };
  if (connectBusy(payload, now)) return { ok: false, error: "This machine is already being set up." };
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------------------------------
// What the operator sees after the click.

/** A run being followed: when this dashboard asked (ms). */
export interface ConnectRun {
  requestedAt: number;
}

/** The run that is going when the page opens (a reload, a second tab): the one the host reports or the request that waits for it. */
export function resumeConnectRun(payload: ConnectPayload, now: number): ConnectRun | null {
  if (!connectBusy(payload, now)) return null;
  const at = payload.requestedAt ?? payload.status?.startedAt ?? null;
  return at === null ? null : { requestedAt: at };
}

/** The server that connected since the run began (a relay server created after it). */
export interface ArrivedServer {
  id: string;
  name: string;
  serves: boolean;
}

export type ConnectViewKind = "waiting" | "running" | "connecting" | "done" | "failed" | "stalled";

export interface ConnectView {
  kind: ConnectViewKind;
  text: string;
  /** More, said smaller: where to look. */
  detail?: string;
  /** Poll again. */
  polling: boolean;
  /** Set when the machine is online: the server it became. */
  server?: ArrivedServer;
}

/** The host starts a request within this long; a run takes at most this long; the agent that was installed has this long to connect. */
export const START_STALL_MS = 3 * 60 * 1000;
export const INSTALL_STALL_MS = 10 * 60 * 1000;
export const CONNECT_STALL_MS = 3 * 60 * 1000;
/** The host writes second-resolution times: its `started_at` may be a moment before the request's own. */
export const START_TOLERANCE_MS = 5000;

/** Where the host's log of a run is, said wherever a run fails. */
export const LOG_HINT = "The log is connect.log in the folder Keelson is installed in on this machine (/opt/keelson by default).";

const PHASE_TEXT: Record<Exclude<ConnectPhase, "done">, (name: string) => string> = {
  validating: () => "Checking the request…",
  downloading: () => "Downloading the agent from this dashboard…",
  installing: (name) => (name === "" ? "Installing the agent…" : `Installing the agent as ${name}…`),
};

/**
 * What to show for the run that began at `requestedAt` (ms, this dashboard's clock when it wrote the request: the host's clock,
 * as they are one machine). A status counts for this run only when it started at or after the request: an earlier run's
 * result is not this run's. `server` is the relay server that appeared since: once there is one, the machine is online
 * whatever the status says (a lost status file does not hide it).
 */
export function connectView(input: { requestedAt: number; now: number; status: ConnectStatus | null; server: ArrivedServer | null }): ConnectView {
  const { requestedAt, now, status, server } = input;
  if (server !== null) return { kind: "done", text: `${server.name} is online`, polling: false, server };
  const mine = status !== null && status.startedAt >= requestedAt - START_TOLERANCE_MS ? status : null;
  if (mine === null) {
    if (now - requestedAt > START_STALL_MS) {
      return {
        kind: "stalled",
        text: "The host did not start the installation.",
        detail: "On this machine, look at: systemctl status keelson-connect.path keelson-connect.service",
        polling: false,
      };
    }
    return { kind: "waiting", text: "Waiting for the host to start…", polling: true };
  }
  switch (mine.state) {
    case "failed":
      // The host's own sentence already says where the log is when there is one to read (it is written after the installer ran).
      return {
        kind: "failed",
        text: mine.message === "" ? "The installation did not complete." : mine.message,
        ...(mine.phase === "validating" || mine.message.includes("connect.log") ? {} : { detail: LOG_HINT }),
        polling: false,
      };
    case "done":
      if (now - (mine.finishedAt ?? mine.startedAt) > CONNECT_STALL_MS) {
        return {
          kind: "stalled",
          text: "The agent is installed but has not connected to this dashboard yet.",
          detail: "On this machine, look at: journalctl -u keelson-agent -n 50",
          polling: false,
        };
      }
      return { kind: "connecting", text: "Agent installed. Waiting for it to connect…", polling: true };
    case "running":
      if (now - mine.startedAt > INSTALL_STALL_MS) return { kind: "stalled", text: "The installation is taking too long.", detail: LOG_HINT, polling: false };
      return { kind: "running", text: mine.phase === "done" ? "Finishing…" : PHASE_TEXT[mine.phase](mine.name), polling: true };
  }
}
