import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { isStepUpError } from "@/lib/gate-core";
import { resetStepUp, state } from "./fake-step-up";

const data = mkdtempSync(path.join(tmpdir(), "keelson-connect-machine-data-"));
const run = mkdtempSync(path.join(tmpdir(), "keelson-connect-machine-run-"));
process.env.KEELSON_DASHBOARD_DATA_DIR = data;
process.env.KEELSON_RUN_DIR = run;

let anonymous = false;
const audits: { event: string; detail?: string }[] = [];
vi.mock("@/lib/session", () => ({
  requireSession: async () => {
    if (anonymous) throw new Error("NO_SESSION");
  },
  clientInfo: async () => ({ ip: "127.0.0.1" }),
}));
vi.mock("@/lib/step-up", async () => (await import("./fake-step-up")).fakeStepUp);
vi.mock("@/lib/auth/store", () => ({ audit: (event: string, detail?: string) => void audits.push({ event, detail }) }));

const { db } = await import("@/lib/db");
const { connectMachineProgressAction, connectThisMachineAction } = await import("@/app/connect-machine-actions");
const { createRelayServer, createServer } = await import("@/lib/servers");
const { relayCodeAllowsBinary, relayCodeValid } = await import("@/lib/relay");

afterAll(() => {
  rmSync(data, { recursive: true, force: true });
  rmSync(run, { recursive: true, force: true });
});

const put = (name: string, content: string) => writeFileSync(path.join(run, name), content);
const clearRun = () => readdirSync(run).forEach((f) => rmSync(path.join(run, f), { force: true }));
const hostReady = () => put("updater.json", '{"version":1,"installed":true,"connect":true}');
const requestFile = () => path.join(run, "connect-request.json");
const codes = () => (db().prepare("SELECT COUNT(*) AS n FROM relay_codes").get() as { n: number }).n;

beforeEach(() => {
  resetStepUp();
  anonymous = false;
  audits.length = 0;
  clearRun();
  for (const table of ["servers", "relay_codes"]) db().exec(`DELETE FROM ${table}`);
});

describe("connectThisMachineAction", () => {
  it("writes the one request the host reads: a fresh single-use code and a time, nothing else, world-readable", async () => {
    hostReady();
    const before = Date.now();
    const r = await connectThisMachineAction();
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error(r.error);
    expect(r.requestedAt).toBeGreaterThanOrEqual(before);
    expect(readdirSync(run).sort()).toEqual(["connect-request.json", "updater.json"]);
    const request = JSON.parse(readFileSync(requestFile(), "utf8"));
    expect(Object.keys(request).sort()).toEqual(["code", "requested_at"]);
    // the shape the host accepts: exactly 32 characters of the base64url alphabet
    expect(request.code).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(new Date(request.requested_at).getTime()).toBe(r.requestedAt);
    expect(statSync(requestFile()).mode & 0o777).toBe(0o644);
    // the code is a real enrolment code: it fetches the agent, enrols once
    expect(relayCodeValid(request.code)).toBe(true);
    expect(relayCodeAllowsBinary(request.code)).toBe(true);
    expect(audits).toEqual([{ event: "connect_this_machine_requested", detail: "" }]);
  });

  it("is refused until the session is unlocked, and then writes nothing and makes no code", async () => {
    hostReady();
    state.locked = true;
    const r = await connectThisMachineAction();
    expect(r.ok).toBe(false);
    expect(!r.ok && isStepUpError(r.error)).toBe(true);
    expect(state.asked.map((a) => a.verdict.required)).toEqual([true]);
    expect(readdirSync(run)).toEqual(["updater.json"]);
    expect(codes()).toBe(0);
    expect(audits).toEqual([]);
    state.locked = false;
    expect((await connectThisMachineAction()).ok).toBe(true);
  });

  it("says so when the host cannot do it, whether there is no updater at all or only one from before this feature, and makes no code", async () => {
    const none = await connectThisMachineAction();
    expect(none.ok).toBe(false);
    expect(!none.ok && none.error).toContain("not set up");
    put("updater.json", '{"version":1,"installed":true}');
    expect((await connectThisMachineAction()).ok).toBe(false);
    expect(readdirSync(run)).toEqual(["updater.json"]);
    expect(codes()).toBe(0);
    expect(audits).toEqual([]);
  });

  it("makes no second request while one waits or runs, and goes again after a finished one", async () => {
    hostReady();
    const first = await connectThisMachineAction();
    expect(first.ok).toBe(true);
    const waiting = await connectThisMachineAction();
    expect(waiting).toEqual({ ok: false, error: "This machine is already being set up." });
    expect(codes()).toBe(1);
    rmSync(requestFile());
    const started = new Date().toISOString();
    put("connect-status.json", JSON.stringify({ state: "running", phase: "installing", name: "server-a", message: "", started_at: started, finished_at: "" }));
    expect((await connectThisMachineAction()).ok).toBe(false);
    put("connect-status.json", JSON.stringify({ state: "done", phase: "done", name: "server-a", message: "", started_at: started, finished_at: started }));
    expect((await connectThisMachineAction()).ok).toBe(true);
    expect(codes()).toBe(2);
  });

  it("says so when the shared folder cannot be written", async () => {
    hostReady();
    process.env.KEELSON_RUN_DIR = path.join(run, "missing");
    try {
      const r = await connectThisMachineAction();
      expect(r.ok).toBe(false);
    } finally {
      process.env.KEELSON_RUN_DIR = run;
    }
  });

  it("is for a signed-in operator only", async () => {
    hostReady();
    anonymous = true;
    await expect(connectThisMachineAction()).rejects.toThrow("NO_SESSION");
    expect(readdirSync(run)).toEqual(["updater.json"]);
  });
});

describe("connectMachineProgressAction", () => {
  it("reports what the host says, and the server that connected since the run began, not an earlier or a direct one", async () => {
    hostReady();
    createRelayServer({ name: "old-laptop", token: "t".repeat(40), deploySecret: "s".repeat(40), credentialHash: "h-old", serves: false });
    createServer({ name: "prod", url: "https://prod.example.com", token: "t".repeat(40), deploySecret: "s".repeat(40) });
    const since = Date.now() + 1;
    await new Promise((r) => setTimeout(r, 5));
    const before = await connectMachineProgressAction(since);
    expect(before).toEqual({ payload: { available: true, status: null, requestedAt: null }, server: null });
    put("connect-status.json", JSON.stringify({ state: "done", phase: "done", name: "server-a", message: "ok", started_at: new Date().toISOString(), finished_at: new Date().toISOString() }));
    const made = createRelayServer({ name: "server-a", token: "t".repeat(40), deploySecret: "s".repeat(40), credentialHash: "h-new", serves: true });
    const after = await connectMachineProgressAction(since);
    expect(after.server).toEqual({ id: made.id, name: "server-a", serves: true });
    expect(after.payload.status?.state).toBe("done");
  });

  it("is for a signed-in operator only", async () => {
    anonymous = true;
    await expect(connectMachineProgressAction(0)).rejects.toThrow("NO_SESSION");
  });
});
