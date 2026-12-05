import type { AgentUpdate } from "@/contract/types";
import { agentUpdate } from "@/lib/agent-binaries-core";
import { comparePlain, plainVersion } from "@/lib/updater-core";

// One-click update of a server's agent. The dashboard sends the agent it carries to the server (PUT /v2/server/update); the
// host's updater installs it, restarts the agent and puts the previous version back when the new one does not answer; the
// agent reports the outcome (GET /v2/server/update). Everything here is pure: what a server offers, what to show while a run
// goes on, and how several servers are updated one after the other.

/** The release from which an agent carries the updater: older agents (and a server whose install never set the updater up) are updated the long way once. */
export const SELF_UPDATE_SINCE = "v0.7.0";

/** After this long without an answer that settles the run, the dashboard stops waiting and says so. The agent drains for up to 3 minutes, starts, and may go back. */
export const STALL_MS = 15 * 60 * 1000;

/** Where the updater writes what it did, for the operator to read on the server. */
export const UPDATE_LOG_HINT = "The updater's log is update/update.log in the agent's data directory on the server (/var/lib/keelson/update/update.log by default).";

/**
 * What a server offers for updating its agent to the one this dashboard carries.
 * - `one-click`: the host's updater is installed and the target is something it accepts.
 * - `legacy`: the update is made on the server itself (the command of a server that connects out) or over SSH, which also
 *   installs the updater: `updater-missing` (an agent older than SELF_UPDATE_SINCE, or one whose install did not set it up, or
 *   one that does not answer), `not-a-release` (this dashboard carries a build between releases: the updater only installs
 *   releases).
 * - `current`: the agent already runs what the dashboard carries.
 * - `newer-than-dashboard`: the agent is ahead; update the dashboard first, a downgrade is never offered.
 */
export type UpdateOffer = { kind: "one-click" } | { kind: "legacy"; reason: "updater-missing" | "not-a-release" } | { kind: "current" } | { kind: "newer-than-dashboard" };

/**
 * `update` is what GET /v2/server/update answered, or null when the server could not say (404 on an agent older than the
 * updater, a transport error, a deploy secret this dashboard does not have). `running` is the agent's version, `carried` the one
 * of the binary this dashboard ships.
 */
export function updateOffer(input: { running: string; carried: string | null; update: AgentUpdate | null }): UpdateOffer {
  const { running, carried, update } = input;
  switch (agentUpdate(running, carried)) {
    case "newer":
      return { kind: "newer-than-dashboard" };
    case "current":
      return { kind: "current" };
    case "unknown":
      return { kind: "legacy", reason: "updater-missing" };
  }
  if (update?.available !== true) return { kind: "legacy", reason: "updater-missing" };
  // An agent from before the updater cannot have one installed, whatever a proxy in between said.
  if (comparePlain(running, SELF_UPDATE_SINCE) === -1) return { kind: "legacy", reason: "updater-missing" };
  // The agent installs `vMAJOR.MINOR.PATCH` only, and only when it is newer than what runs (a running build that is no release has no order and is replaced).
  const target = carried ?? "";
  if (plainVersion(target) === null) return { kind: "legacy", reason: "not-a-release" };
  if (plainVersion(running) !== null && comparePlain(running, target) !== -1) return { kind: "legacy", reason: "not-a-release" };
  return { kind: "one-click" };
}

/** Why a request to update is refused here, with the words of the page; null when it may go on. */
export function refusal(offer: UpdateOffer, carried: string | null): string | null {
  switch (offer.kind) {
    case "one-click":
      return null;
    case "current":
      return `The agent already runs ${carried ?? "this version"}.`;
    case "newer-than-dashboard":
      return "The agent runs a newer version than the one this dashboard carries: updating would be a downgrade. Update the dashboard first.";
    case "legacy":
      return offer.reason === "not-a-release"
        ? `This dashboard carries ${carried ?? "a build"}, which is not a release: the one-click update only installs releases. Update over SSH or with the command instead.`
        : "This server cannot update its own agent yet: update it once over SSH or with the command on its Update page, which sets up one-click updates.";
  }
}

/** The versions as the agent reports them and this dashboard names them differ by a leading `v` at most. */
export function sameVersion(a: string, b: string): boolean {
  return a.trim().replace(/^v/, "") === b.trim().replace(/^v/, "");
}

// ---------------------------------------------------------------------------------------------------------------------
// Starting a run.

/** What asking a server to update answers. `code` tells the callers that act on it (the batch) why it did not start. */
export type StartResult =
  | {
      ok: true;
      version: string;
      /** The dashboard's clock when the request was sent: the stall is counted from here. */
      requestedAt: number;
      /** `started_at` of the status the server held before the request (null when it held none): a status of that run is not this run's. */
      baseline: string | null;
    }
  | { ok: false; error: string; code: "busy" | "unavailable" | "refused"; busy?: string[] };

/** The run being followed. */
export interface Run {
  target: string;
  requestedAt: number;
  baseline: string | null;
}

// ---------------------------------------------------------------------------------------------------------------------
// What the operator sees after the click.

export type AgentUpdateViewKind = "waiting" | "running" | "restarting" | "done" | "failed" | "rolled_back" | "stalled";

export interface AgentUpdateView {
  kind: AgentUpdateViewKind;
  text: string;
  /** More to read for an outcome that went wrong: what the log is and where it is. */
  detail?: string;
  /** Poll again. */
  polling: boolean;
}

/** What one look at a server gave: its update status and the version it runs, or nothing (it restarts, or the network is down). */
export type PollResult = { ok: true; update: AgentUpdate; version: string } | { ok: false };

const PHASE_TEXT: Record<string, (to: string) => string> = {
  verifying: (to) => `Checking ${to}…`,
  installing: (to) => `Installing ${to}…`,
  starting: (to) => `Starting ${to}…`,
  "rolling-back": () => "The new version is not healthy: going back…",
  done: () => "Finishing…",
};

/** The sentence for a running phase; a phase this dashboard does not know (a later agent) is shown as it is named. */
export function phaseText(phase: string | undefined, to: string): string {
  if (phase === undefined || phase === "") return `Updating to ${to}…`;
  return (PHASE_TEXT[phase] ?? (() => `Updating to ${to}: ${phase}…`))(to);
}

/**
 * What to show for `run`, from the last look at the server. A status counts for this run only when it names the target and is
 * not the one the server held before the request: the server's clock is not this dashboard's, so times are never compared, and
 * an earlier failure of the same version is not this run's. `done` counts only when the agent that answers runs the target: the
 * updater may report it a moment before the new agent serves. Not answering is expected while the agent restarts.
 */
export function agentUpdateView(input: { run: Run; now: number; result: PollResult }): AgentUpdateView {
  const { run, now, result } = input;
  const unsettled = (kind: "waiting" | "running" | "restarting", text: string): AgentUpdateView =>
    now - run.requestedAt > STALL_MS ? { kind: "stalled", text: "Nothing has changed for 15 minutes.", detail: `Look at the update log on the server, then try again. ${UPDATE_LOG_HINT}`, polling: false } : { kind, text, polling: true };

  if (!result.ok) return unsettled("restarting", "Restarting…");
  const { update: s, version } = result;
  const mine = s.to === run.target && (s.started_at ?? null) !== run.baseline;
  if (mine) {
    switch (s.state) {
      case "running":
        return unsettled("running", phaseText(s.phase, run.target));
      case "done":
        return sameVersion(version, run.target) ? { kind: "done", text: `Updated to ${run.target}`, polling: false } : unsettled("restarting", "Restarting…");
      case "failed":
        return { kind: "failed", text: s.message ? `The agent was not updated: ${s.message}` : "The agent was not updated.", detail: UPDATE_LOG_HINT, polling: false };
      case "rolled_back":
        return {
          kind: "rolled_back",
          text: s.message ? `The new version did not start, so ${s.from ?? "the previous version"} runs again: ${s.message}` : `The new version did not start, so ${s.from ?? "the previous version"} runs again.`,
          detail: UPDATE_LOG_HINT,
          polling: false,
        };
    }
  }
  // No status of this run: the version that runs is the truth (a lost status file does not hide an update that happened).
  if (sameVersion(version, run.target)) return { kind: "done", text: `Updated to ${run.target}`, polling: false };
  return unsettled("waiting", "Waiting for the server to start the update…");
}

/** What the progress loop needs; the clock and the sleep are injected so a run can be tested in no time. */
export interface FollowDeps {
  poll: () => Promise<PollResult>;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  /** Told each view as it changes. */
  onView?: (view: AgentUpdateView) => void;
  signal?: AbortSignal;
}

export const POLL_MS = 2000;

/** Looks at the server until the run settles (or stalls, or `signal` aborts), and returns the last view. */
export async function followRun(run: Run, deps: FollowDeps): Promise<AgentUpdateView> {
  let view: AgentUpdateView = { kind: "waiting", text: "Waiting for the server to start the update…", polling: true };
  deps.onView?.(view);
  while (deps.signal?.aborted !== true) {
    let result: PollResult;
    try {
      result = await deps.poll();
    } catch {
      // A lost answer is a state, not a failure: the agent restarts during the update.
      result = { ok: false };
    }
    view = agentUpdateView({ run, now: deps.now(), result });
    deps.onView?.(view);
    if (!view.polling) return view;
    await deps.sleep(POLL_MS);
  }
  return view;
}

// ---------------------------------------------------------------------------------------------------------------------
// Updating the servers one after the other.

/** One server of the fleet as the plan sees it. */
export interface FleetEntry {
  id: string;
  name: string;
  /** The agent's version. */
  version: string;
  /** What GET /v2/server/update answered, or null. */
  update: AgentUpdate | null;
}

export interface FleetPlan {
  /** Servers that are behind and update with one click, in the given order. */
  oneClick: { id: string; name: string; version: string }[];
  /** Servers that are behind and need the long way once (or a release to carry): their Update page says how. */
  legacy: { id: string; name: string; reason: "updater-missing" | "not-a-release" }[];
}

/** Splits the servers that are behind by how they are updated. Servers that are current or ahead are not in the plan. */
export function planFleet(entries: readonly FleetEntry[], carried: string | null): FleetPlan {
  const plan: FleetPlan = { oneClick: [], legacy: [] };
  for (const e of entries) {
    const offer = updateOffer({ running: e.version, carried, update: e.update });
    if (offer.kind === "one-click") plan.oneClick.push({ id: e.id, name: e.name, version: e.version });
    else if (offer.kind === "legacy") plan.legacy.push({ id: e.id, name: e.name, reason: offer.reason });
  }
  return plan;
}

export type BatchStatus = "queued" | "updating" | "done" | "skipped" | "failed" | "rolled_back" | "not_started";

export interface BatchRow {
  id: string;
  name: string;
  status: BatchStatus;
  /** What is happening or happened, in a sentence. */
  text: string;
  /** What keeps a skipped server busy. */
  busy?: string[];
}

export interface BatchDeps {
  /** Asks one server to update (the action, never forced: a busy server is skipped). */
  start: (id: string) => Promise<StartResult>;
  /** Follows its run until it settles. */
  follow: (id: string, run: Run, onView: (view: AgentUpdateView) => void) => Promise<AgentUpdateView>;
  onChange: (rows: readonly BatchRow[]) => void;
  signal?: AbortSignal;
}

/**
 * Updates the servers one at a time, never in parallel. A server that is busy or has no updater is skipped, with the reason, and
 * the next one goes on; a server whose update fails, rolls back or stalls, or whose request is refused for any other reason (the
 * session is locked, say), stops the whole run: the servers after it are left as they are. Returns the final rows.
 */
export async function runBatch(servers: readonly { id: string; name: string }[], deps: BatchDeps): Promise<BatchRow[]> {
  const rows: BatchRow[] = servers.map((s) => ({ id: s.id, name: s.name, status: "queued", text: "Waiting for its turn" }));
  const set = (i: number, row: Partial<BatchRow>): void => {
    rows[i] = { ...rows[i], ...row };
    deps.onChange(rows.map((r) => ({ ...r })));
  };
  deps.onChange(rows.map((r) => ({ ...r })));
  for (let i = 0; i < rows.length; i++) {
    if (deps.signal?.aborted) {
      for (let j = i; j < rows.length; j++) set(j, { status: "not_started", text: "Not started: the run was cancelled" });
      break;
    }
    set(i, { status: "updating", text: "Sending the agent…" });
    let started: StartResult;
    try {
      started = await deps.start(rows[i].id);
    } catch {
      started = { ok: false, error: "The dashboard did not answer.", code: "refused" };
    }
    if (!started.ok) {
      if (started.code === "busy") {
        set(i, { status: "skipped", text: "Skipped: busy. Update it when it is idle, or from its own page with Update anyway.", ...(started.busy ? { busy: started.busy } : {}) });
        continue;
      }
      if (started.code === "unavailable") {
        set(i, { status: "skipped", text: `Skipped: ${started.error}` });
        continue;
      }
      set(i, { status: "failed", text: started.error });
      stop(rows, i + 1, set);
      break;
    }
    const view = await deps.follow(rows[i].id, { target: started.version, requestedAt: started.requestedAt, baseline: started.baseline }, (v) => set(i, { status: "updating", text: v.text }));
    if (view.kind === "done") {
      set(i, { status: "done", text: view.text });
      continue;
    }
    if (view.polling) {
      // Cancelled while the server was still at it: nothing was undone there, and nothing more is started.
      set(i, { status: "updating", text: "Cancelled here: the server goes on with its update." });
      for (let j = i + 1; j < rows.length; j++) set(j, { status: "not_started", text: "Not started: the run was cancelled" });
      break;
    }
    set(i, { status: view.kind === "rolled_back" ? "rolled_back" : "failed", text: view.text });
    stop(rows, i + 1, set);
    break;
  }
  return rows;
}

function stop(rows: readonly BatchRow[], from: number, set: (i: number, row: Partial<BatchRow>) => void): void {
  for (let j = from; j < rows.length; j++) set(j, { status: "not_started", text: "Not started: an earlier server did not update" });
}
