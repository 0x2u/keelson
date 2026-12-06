import { describe, expect, it } from "vitest";
import {
  addressBusy,
  addressKind,
  addressPayload,
  addressView,
  checkAddressRequest,
  dnsVerdict,
  domainProblem,
  generatedBase,
  generatedHost,
  normalizeDomain,
  parseAddressMarker,
  parseAddressStatus,
  type AddressStatus,
} from "@/lib/dashboard-address-core";

const NOW = Date.parse("2026-12-06T10:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();

describe("domain names", () => {
  it("takes a name the host takes, and cleans what a person pastes", () => {
    expect(normalizeDomain("  https://Keelson.Example.com/settings ")).toBe("keelson.example.com");
    expect(normalizeDomain("a.b")).toBe("a.b");
  });
  it.each(["keelson", "-a.example.com", "a-.example.com", "a..example.com", "203.0.113.5", "exa mple.com", "a.example.com:8443", "x".repeat(64) + ".com", "example.123"])("refuses %s", (name) => {
    expect(normalizeDomain(name)).toBeNull();
  });
  it("says why, and says nothing of a good name", () => {
    expect(domainProblem("")).toMatch(/Type the name/);
    expect(domainProblem("203.0.113.5")).toMatch(/IP address/);
    expect(domainProblem("keelson")).toMatch(/not a domain name/);
    expect(domainProblem("keelson.example.com")).toBeUndefined();
  });
});

describe("the generated address", () => {
  it("is an sslip.io name that holds an IPv4 address", () => {
    expect(generatedBase("203-0-113-5.sslip.io")).toEqual({ base: "203-0-113-5.sslip.io", ip: "203.0.113.5" });
    for (const host of ["keelson.example.com", "999-0-113-5.sslip.io", "203-0-113.sslip.io", "01-2-3-4.sslip.io", null, undefined]) expect(generatedBase(host)).toBeNull();
  });
  it("tells how the dashboard is served", () => {
    expect(addressKind("https://203-0-113-5.sslip.io")).toBe("generated");
    expect(addressKind("https://keelson.example.com")).toBe("custom");
    expect(addressKind("http://203-0-113-5.sslip.io")).toBe("local");
    expect(addressKind(null)).toBe("local");
  });
  it("names a service made with no domain under the machine's address, as a DNS label", () => {
    expect(generatedHost("https://203-0-113-5.sslip.io", "shop", "web")).toBe("web-shop.203-0-113-5.sslip.io");
    expect(generatedHost("https://203-0-113-5.sslip.io", "My_Shop", "Web App")).toBe("web-app-my-shop.203-0-113-5.sslip.io");
  });
  it("names nothing when the address is not a generated one or the names cannot make a label", () => {
    expect(generatedHost("https://keelson.example.com", "shop", "web")).toBeNull();
    expect(generatedHost(null, "shop", "web")).toBeNull();
    expect(generatedHost("https://203-0-113-5.sslip.io", "a".repeat(40), "b".repeat(30))).toBeNull();
    expect(generatedHost("https://203-0-113-5.sslip.io", "___", "___")).toBeNull();
  });
});

describe("what the host says", () => {
  it("is on only when updater.json says the address unit is", () => {
    expect(parseAddressMarker('{"version":1,"installed":true,"address":true}')).toBe(true);
    for (const t of ['{"version":1,"installed":true}', '{"version":1,"installed":true,"address":"yes"}', "nope", null]) expect(parseAddressMarker(t)).toBe(false);
  });
  const status = (o: Record<string, unknown>) => JSON.stringify({ state: "running", phase: "applying", from: "a.example.com", to: "b.example.com", message: "", started_at: iso(NOW - 5000), finished_at: "", ...o });
  it("reads a status and refuses a shape that does not fit", () => {
    expect(parseAddressStatus(status({}))).toMatchObject({ state: "running", phase: "applying", to: "b.example.com", finishedAt: null });
    for (const bad of [status({ state: "weird" }), status({ phase: "x" }), status({ started_at: "no" }), status({ to: 3 }), "[]", "{", null]) expect(parseAddressStatus(bad)).toBeNull();
  });
  it("strips control characters from the host's sentence", () => {
    expect(parseAddressStatus(status({ message: "bad\u001b[31m\nnews" }))?.message).toBe("bad [31m news");
  });
  it("is busy while a run is alive or a request waits, and not for old ones", () => {
    const p = (statusText: string | null, requestText: string | null) => addressPayload({ available: true, statusText, requestText, now: NOW });
    expect(addressBusy(p(status({}), null), NOW)).toBe(true);
    expect(addressBusy(p(null, JSON.stringify({ domain: "x.example.com", requested_at: iso(NOW - 1000) })), NOW)).toBe(true);
    expect(addressBusy(p(status({ state: "done", phase: "done", finished_at: iso(NOW) }), null), NOW)).toBe(false);
    expect(addressBusy(p(status({ started_at: iso(NOW - 3 * 3600_000) }), null), NOW)).toBe(false);
    expect(addressBusy(p(null, JSON.stringify({ domain: "x.example.com", requested_at: iso(NOW - 3 * 3600_000) })), NOW)).toBe(false);
  });
});

describe("whether a change may be asked for", () => {
  const payload = (over = {}) => ({ available: true, status: null, requestedAt: null, ...over });
  const ask = (typed: string, p = payload(), current: string | null = "203-0-113-5.sslip.io") => checkAddressRequest({ typed, current, payload: p, now: NOW });
  it("accepts a name, normalized", () => expect(ask("https://Keelson.Example.com")).toEqual({ ok: true, domain: "keelson.example.com" }));
  it("refuses, with the reason, when the host cannot, the name is bad, it is the current one, or a change is going", () => {
    expect(ask("keelson.example.com", payload({ available: false }))).toMatchObject({ ok: false, error: expect.stringContaining("not set up") });
    expect(ask("nope")).toMatchObject({ ok: false, error: expect.stringContaining("not a domain name") });
    expect(ask("203-0-113-5.sslip.io")).toMatchObject({ ok: false, error: "The dashboard is already served at 203-0-113-5.sslip.io." });
    expect(ask("keelson.example.com", payload({ requestedAt: NOW - 1000 }))).toMatchObject({ ok: false, error: "The address is already being changed." });
  });
});

describe("the DNS record", () => {
  it("is fine when it points at this machine, and, when the address is not known, left to the host", () => {
    expect(dnsVerdict("k.example.com", ["203.0.113.5", "2001:db8::1"], "203.0.113.5")).toEqual({ ok: true });
    expect(dnsVerdict("k.example.com", ["198.51.100.7"], null)).toEqual({ ok: true });
  });
  it("says what to do when it does not resolve or points elsewhere", () => {
    expect(dnsVerdict("k.example.com", [], "203.0.113.5")).toMatchObject({ ok: false, error: expect.stringContaining("A record for it that points at 203.0.113.5") });
    expect(dnsVerdict("k.example.com", [], null)).toMatchObject({ ok: false, error: expect.stringContaining("does not resolve yet") });
    expect(dnsVerdict("k.example.com", ["198.51.100.7"], "203.0.113.5")).toMatchObject({ ok: false, error: expect.stringContaining("198.51.100.7, not at this machine (203.0.113.5)") });
  });
});

describe("addressView", () => {
  const st = (o: Partial<AddressStatus>): AddressStatus => ({ state: "running", phase: "applying", from: "a.example.com", to: "b.example.com", message: "", startedAt: NOW, finishedAt: null, ...o });
  const view = (status: AddressStatus | null, now = NOW + 1000) => addressView({ requestedAt: NOW, to: "b.example.com", status, now });
  it("waits for the host, and says so when it never starts", () => {
    expect(view(null)).toMatchObject({ kind: "waiting", polling: true });
    expect(view(null, NOW + 9 * 60_000)).toMatchObject({ kind: "stalled", polling: false });
  });
  it("ignores a status that is another run's", () => {
    expect(view(st({ to: "c.example.com" }))).toMatchObject({ kind: "waiting" });
    expect(view(st({ startedAt: NOW - 3600_000 }))).toMatchObject({ kind: "waiting" });
  });
  it("follows the phases, and points at the new address when done", () => {
    expect(view(st({ phase: "checking" }))).toMatchObject({ kind: "running", text: expect.stringContaining("certificate") });
    expect(view(st({ state: "done", phase: "done" }))).toEqual({ kind: "done", text: "The dashboard is at b.example.com.", polling: false, to: "b.example.com" });
  });
  it("says it went back, or why it failed, in the host's words", () => {
    expect(view(st({ state: "rolled_back", message: "b.example.com did not answer in time. The dashboard is back at a.example.com." }))).toMatchObject({ kind: "rolled_back", polling: false, text: expect.stringContaining("is back at a.example.com") });
    expect(view(st({ state: "failed", message: "boom" }))).toMatchObject({ kind: "failed", text: "boom" });
  });
});
