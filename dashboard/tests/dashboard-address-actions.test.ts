import { beforeEach, describe, expect, it, vi } from "vitest";
import { addressPayload, type AddressPayload } from "@/lib/dashboard-address-core";
import { isStepUpError } from "@/lib/gate-core";
import { resetStepUp, state } from "./fake-step-up";

let anonymous = false;
let payload: AddressPayload;
let resolved: string[] = [];
let machine: string | null = "203.0.113.5";
let writeFails = false;
const written: { domain: string; at: number }[] = [];
const audits: { event: string; detail?: string }[] = [];

vi.mock("@/lib/session", () => ({
  requireSession: async () => {
    if (anonymous) throw new Error("NO_SESSION");
  },
  clientInfo: async () => ({ ip: "127.0.0.1" }),
}));
vi.mock("@/lib/step-up", async () => (await import("./fake-step-up")).fakeStepUp);
vi.mock("@/lib/auth/store", () => ({ audit: (event: string, detail?: string) => void audits.push({ event, detail }) }));
vi.mock("@/lib/env", () => ({ publicUrl: () => new URL("https://203-0-113-5.sslip.io") }));
vi.mock("@/lib/dashboard-address", () => ({
  addressState: () => payload,
  machineAddress: () => machine,
  resolveName: async () => resolved,
  writeAddressRequest: (domain: string, now: Date) => {
    if (writeFails) throw new Error("EACCES");
    written.push({ domain, at: now.getTime() });
  },
}));

const { changeAddressAction, addressProgressAction } = await import("@/app/dashboard-address-actions");

beforeEach(() => {
  resetStepUp();
  anonymous = false;
  payload = addressPayload({ available: true, statusText: null, requestText: null, now: Date.now() });
  resolved = ["203.0.113.5"];
  machine = "203.0.113.5";
  writeFails = false;
  written.length = 0;
  audits.length = 0;
});

describe("changeAddressAction", () => {
  it("writes the name, normalized, audits it, and says when it asked", async () => {
    const r = await changeAddressAction("https://Keelson.Example.com/");
    expect(r).toMatchObject({ ok: true, domain: "keelson.example.com" });
    expect(written).toHaveLength(1);
    expect(written[0]?.domain).toBe("keelson.example.com");
    expect(r.ok && r.requestedAt).toBe(written[0]?.at);
    expect(audits).toEqual([{ event: "address_change_requested", detail: "203-0-113-5.sslip.io -> keelson.example.com" }]);
    expect(state.asked.map((a) => a.verdict.required)).toEqual([true]);
  });

  it("needs the session, and the unlock: nothing is written when locked", async () => {
    anonymous = true;
    await expect(changeAddressAction("keelson.example.com")).rejects.toThrow("NO_SESSION");
    anonymous = false;
    state.locked = true;
    const r = await changeAddressAction("keelson.example.com");
    expect(!r.ok && isStepUpError(r.error)).toBe(true);
    expect(written).toEqual([]);
  });

  it("refuses a bad name, the current one, an unavailable host and a change that is going, before anything is asked or written", async () => {
    for (const typed of ["nope", "203.0.113.9", "203-0-113-5.sslip.io"]) expect((await changeAddressAction(typed)).ok).toBe(false);
    payload = { ...payload, available: false };
    expect(await changeAddressAction("keelson.example.com")).toMatchObject({ ok: false, error: expect.stringContaining("not set up") });
    payload = { available: true, status: null, requestedAt: Date.now() };
    expect(await changeAddressAction("keelson.example.com")).toMatchObject({ ok: false, error: "The address is already being changed." });
    expect(written).toEqual([]);
    expect(state.asked).toEqual([]);
  });

  it("checks that the name reaches this machine before it changes anything", async () => {
    resolved = [];
    expect(await changeAddressAction("keelson.example.com")).toMatchObject({ ok: false, error: expect.stringContaining("does not resolve yet") });
    resolved = ["198.51.100.7"];
    expect(await changeAddressAction("keelson.example.com")).toMatchObject({ ok: false, error: expect.stringContaining("not at this machine") });
    expect(written).toEqual([]);
    expect(audits).toEqual([]);
  });

  it("leaves the comparison to the host when this machine's address is not known", async () => {
    machine = null;
    resolved = ["198.51.100.7"];
    expect((await changeAddressAction("keelson.example.com")).ok).toBe(true);
  });

  it("says so when the shared folder cannot be written, and records nothing", async () => {
    writeFails = true;
    expect(await changeAddressAction("keelson.example.com")).toMatchObject({ ok: false, error: expect.stringContaining("not writable") });
    expect(audits).toEqual([]);
  });
});

describe("addressProgressAction", () => {
  it("needs the session and answers what the host says", async () => {
    expect(await addressProgressAction()).toBe(payload);
    anonymous = true;
    await expect(addressProgressAction()).rejects.toThrow("NO_SESSION");
  });
});
