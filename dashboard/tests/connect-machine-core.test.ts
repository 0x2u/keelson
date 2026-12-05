import { describe, expect, it } from "vitest";
import {
  buildConnectRequest,
  checkConnectRequest,
  connectBusy,
  connectPayload,
  connectView,
  CONNECT_STALL_MS,
  INSTALL_STALL_MS,
  parseConnectMarker,
  parseConnectStatus,
  pendingRequestAt,
  resumeConnectRun,
  START_STALL_MS,
  type ConnectPayload,
  type ConnectStatus,
} from "@/lib/connect-machine-core";

const T0 = Date.parse("2026-11-13T10:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();
const statusText = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ state: "running", phase: "installing", name: "server-a", message: "Installing the agent as server-a.", started_at: iso(T0), finished_at: "", ...over });
const status = (over: Partial<ConnectStatus> = {}): ConnectStatus => ({ state: "running", phase: "installing", name: "server-a", message: "", startedAt: T0, finishedAt: null, ...over });
const payload = (over: Partial<ConnectPayload> = {}): ConnectPayload => ({ available: true, status: null, requestedAt: null, ...over });

describe("what the host side says it can do", () => {
  it("offers the button only when the host wrote connect: true, so a host from before this feature does not show a dead button", () => {
    expect(parseConnectMarker('{"version":1,"installed":true,"connect":true}')).toBe(true);
    expect(parseConnectMarker('{"version":1,"installed":true}')).toBe(false);
    expect(parseConnectMarker('{"version":1,"installed":true,"connect":"yes"}')).toBe(false);
    expect(parseConnectMarker('{"version":2,"installed":true,"connect":true}')).toBe(false);
    expect(parseConnectMarker("[true]")).toBe(false);
    expect(parseConnectMarker("{")).toBe(false);
    expect(parseConnectMarker(null)).toBe(false);
  });
});

describe("the request file", () => {
  it("holds the code and the time, on one line, and nothing else for the host to use", () => {
    const text = buildConnectRequest("AbCdEfGhIjKlMnOpQrStUvWxYz012345", new Date("2026-11-13T10:00:00.000Z"));
    expect(text).toBe('{"code":"AbCdEfGhIjKlMnOpQrStUvWxYz012345","requested_at":"2026-11-13T10:00:00.000Z"}');
    expect(text).not.toContain("\n");
  });
});

describe("the host's status", () => {
  it("reads a status the host wrote, with times as milliseconds", () => {
    expect(parseConnectStatus(statusText())).toEqual({ state: "running", phase: "installing", name: "server-a", message: "Installing the agent as server-a.", startedAt: T0, finishedAt: null });
    expect(parseConnectStatus(statusText({ state: "done", phase: "done", finished_at: iso(T0 + 9000) }))).toMatchObject({ state: "done", finishedAt: T0 + 9000 });
  });

  it("is no status when it is not one: garbage, a state or phase the host never writes, a time that is not a time, a field of the wrong type", () => {
    for (const text of [null, "", "{", "[]", "null", statusText({ state: "weird" }), statusText({ phase: "weird" }), statusText({ started_at: "yesterday" }), statusText({ finished_at: "soon" }), statusText({ name: 3 }), statusText({ message: null })]) {
      expect(parseConnectStatus(text), String(text)).toBeNull();
    }
  });

  it("strips control characters and cuts a long message: the file is written where the container can write too", () => {
    const parsed = parseConnectStatus(statusText({ message: `${"a".repeat(1000)}\u001b[31m`, name: "x\ny" }));
    expect(parsed?.message).toHaveLength(400);
    expect(parsed?.name).toBe("x y");
    expect(parseConnectStatus(statusText({ message: "line one\nline two\u0000" }))?.message).toBe("line one line two");
  });
});

describe("a request that waits for the host", () => {
  it("counts while it is recent, and not when it is stale (the unit is down) or from the future", () => {
    const fresh = JSON.stringify({ code: "x", requested_at: iso(T0) });
    expect(pendingRequestAt(fresh, T0 + 60_000)).toBe(T0);
    expect(pendingRequestAt(fresh, T0 + 31 * 60_000)).toBeNull();
    expect(pendingRequestAt(fresh, T0 - 31 * 60_000)).toBeNull();
    expect(pendingRequestAt("{", T0)).toBeNull();
    expect(pendingRequestAt(JSON.stringify({ code: "x" }), T0)).toBeNull();
    expect(pendingRequestAt(null, T0)).toBeNull();
  });

  it("builds the payload from the two files and the marker", () => {
    expect(connectPayload({ available: true, statusText: statusText(), requestText: JSON.stringify({ requested_at: iso(T0) }), now: T0 + 1000 })).toEqual({
      available: true,
      status: parseConnectStatus(statusText()),
      requestedAt: T0,
    });
    expect(connectPayload({ available: false, statusText: null, requestText: null, now: T0 })).toEqual({ available: false, status: null, requestedAt: null });
  });
});

describe("whether a request may be made", () => {
  it("refuses when the host cannot, with the way to fix it", () => {
    const r = checkConnectRequest({ payload: payload({ available: false }), now: T0 });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toContain("install command");
  });

  it("refuses while a request waits or a live run goes on, and allows after a finished, failed or dead one", () => {
    expect(checkConnectRequest({ payload: payload({ requestedAt: T0 }), now: T0 + 1000 }).ok).toBe(false);
    expect(checkConnectRequest({ payload: payload({ status: status() }), now: T0 + 1000 }).ok).toBe(false);
    expect(checkConnectRequest({ payload: payload({ status: status({ state: "done", phase: "done", finishedAt: T0 + 5000 }) }), now: T0 + 60_000 }).ok).toBe(true);
    expect(checkConnectRequest({ payload: payload({ status: status({ state: "failed" }) }), now: T0 + 60_000 }).ok).toBe(true);
    expect(connectBusy(payload({ status: status() }), T0 + 31 * 60_000)).toBe(false);
    expect(checkConnectRequest({ payload: payload(), now: T0 }).ok).toBe(true);
  });
});

describe("following a run after a reload", () => {
  it("resumes the run that is going: the host's start time, or the request that waits", () => {
    expect(resumeConnectRun(payload({ status: status() }), T0 + 1000)).toEqual({ requestedAt: T0 });
    expect(resumeConnectRun(payload({ requestedAt: T0 - 2000, status: status({ startedAt: T0 - 9_000_000 }) }), T0)).toEqual({ requestedAt: T0 - 2000 });
    expect(resumeConnectRun(payload({ status: status({ state: "failed" }) }), T0 + 1000)).toBeNull();
    expect(resumeConnectRun(payload(), T0)).toBeNull();
  });
});

describe("what to show after the click", () => {
  const view = (over: { status?: ConnectStatus | null; now?: number; server?: { id: string; name: string; serves: boolean } | null }) =>
    connectView({ requestedAt: T0, now: T0 + 1000, status: null, server: null, ...over });

  it("waits for the host, then follows its phases", () => {
    expect(view({})).toMatchObject({ kind: "waiting", polling: true });
    expect(view({ status: status({ phase: "validating" }) })).toMatchObject({ kind: "running", text: "Checking the request…" });
    expect(view({ status: status({ phase: "downloading" }) }).text).toContain("Downloading");
    expect(view({ status: status() }).text).toBe("Installing the agent as server-a…");
    expect(view({ status: status({ name: "" }) }).text).toBe("Installing the agent…");
  });

  it("does not take an earlier run's result for this run's (a failure last week must not show as this one's)", () => {
    const old = status({ state: "failed", startedAt: T0 - 7 * 86_400_000, finishedAt: T0 - 7 * 86_400_000 + 1000, message: "old failure" });
    expect(view({ status: old })).toMatchObject({ kind: "waiting" });
    // the host writes times to the second: a start a moment before the request's own still counts
    expect(view({ status: status({ startedAt: T0 - 3000 }) })).toMatchObject({ kind: "running" });
  });

  it("says what the host said when it failed, and where the log is", () => {
    const v = view({ status: status({ state: "failed", message: "A Keelson agent is already installed on this machine." }) });
    expect(v).toMatchObject({ kind: "failed", polling: false, text: "A Keelson agent is already installed on this machine." });
    expect(v.detail).toContain("connect.log");
    expect(view({ status: status({ state: "failed", message: "" }) }).text).toBe("The installation did not complete.");
    // no second pointer to the log when the host's sentence has it, or when the failure is the request's own (nothing ran, so there is no log to read)
    expect(view({ status: status({ state: "failed", message: "The agent could not be installed: boom. The log is /opt/keelson/connect.log." }) }).detail).toBeUndefined();
    expect(view({ status: status({ state: "failed", phase: "validating", message: "Docker is not installed" }) }).detail).toBeUndefined();
  });

  it("waits for the agent to connect once the host is done, and is done when the server is there", () => {
    const done = status({ state: "done", phase: "done", finishedAt: T0 + 500 });
    expect(view({ status: done })).toMatchObject({ kind: "connecting", polling: true });
    const arrived = { id: "s1", name: "server-a", serves: true };
    expect(view({ status: done, server: arrived })).toEqual({ kind: "done", text: "server-a is online", polling: false, server: arrived });
    // the server is the truth: a lost status file does not hide it
    expect(view({ server: arrived })).toMatchObject({ kind: "done" });
  });

  it("stops waiting, and says where to look, when nothing moves", () => {
    expect(view({ now: T0 + START_STALL_MS + 1000 })).toMatchObject({ kind: "stalled", polling: false });
    expect(view({ now: T0 + START_STALL_MS + 1000 }).detail).toContain("keelson-connect.path");
    expect(view({ status: status(), now: T0 + INSTALL_STALL_MS + 1000 })).toMatchObject({ kind: "stalled" });
    const done = status({ state: "done", phase: "done", finishedAt: T0 + 500 });
    const lost = view({ status: done, now: T0 + 500 + CONNECT_STALL_MS + 1000 });
    expect(lost).toMatchObject({ kind: "stalled", polling: false });
    expect(lost.detail).toContain("keelson-agent");
  });
});
