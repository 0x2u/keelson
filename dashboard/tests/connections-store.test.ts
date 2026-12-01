import { mkdtempSync, rmSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DuplicateConnectionError, sqliteConnectionStore, type ConnectionStore } from "@/lib/connections-store";
import { openDatabase } from "@/lib/db";

const dir = mkdtempSync(path.join(tmpdir(), "keelson-connections-store-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let database: DatabaseSync;
let store: ConnectionStore;
beforeEach(() => {
  database = openDatabase(path.join(dir, `${Math.random()}.db`));
  store = sqliteConnectionStore(database);
});
afterEach(() => vi.useRealTimers());

const telegram = { type: "telegram", name: "ops", scope: "agent" as const, fields: { chat_id: "42" }, secrets: { token: "123:SECRET" } };

describe("the library of connections", () => {
  it("keeps the secret half encrypted and shows only its names", () => {
    const c = store.create(telegram);
    expect(c).toMatchObject({ type: "telegram", name: "ops", scope: "agent", fields: { chat_id: "42" }, secretNames: ["token"], assigned: [] });
    const row = database.prepare("SELECT fields_json, secrets_enc FROM connections").get() as { fields_json: string; secrets_enc: string };
    expect(row.fields_json).not.toContain("SECRET");
    expect(row.secrets_enc).not.toContain("SECRET");
    expect(Buffer.from(row.secrets_enc.slice(3), "base64").toString("latin1")).not.toContain("SECRET");
    expect(JSON.stringify(store.list())).not.toContain("SECRET");
    expect(store.secrets("telegram", "ops")).toEqual({ token: "123:SECRET" });
  });

  it("stores no secret column for a connection with none", () => {
    store.create({ type: "webhook", name: "hook", scope: "agent", fields: { url: "https://x.io" }, secrets: {} });
    expect(database.prepare("SELECT secrets_enc FROM connections").get()).toEqual({ secrets_enc: null });
    expect(store.secrets("webhook", "hook")).toEqual({});
    expect(store.get("webhook", "hook")?.secretNames).toEqual([]);
  });

  it("refuses a second connection of the same type and name, and allows the same name in another type", () => {
    store.create(telegram);
    expect(() => store.create(telegram)).toThrow(DuplicateConnectionError);
    expect(() => store.create({ ...telegram, type: "webhook" })).not.toThrow();
  });

  it("lists by type then name, and finds one", () => {
    store.create({ ...telegram, name: "b" });
    store.create({ ...telegram, name: "a" });
    store.create({ ...telegram, type: "s3", name: "z" });
    expect(store.list().map((c) => `${c.type}/${c.name}`)).toEqual(["s3/z", "telegram/a", "telegram/b"]);
    expect(store.get("telegram", "a")?.name).toBe("a");
    expect(store.get("telegram", "nope")).toBeUndefined();
  });

  it("replaces the plain half, merges secret fields, and bumps the time only when one of them changed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_000);
    const created = store.create({ type: "smtp", name: "mail", scope: "agent", fields: { host: "h" }, secrets: { password: "p1" } });
    vi.setSystemTime(2_000);
    const assigned = store.update("smtp", "mail", { assigned: ["s2", "s1", "s1"] });
    expect(assigned).toMatchObject({ assigned: ["s1", "s2"], updatedAt: created.updatedAt });
    const edited = store.update("smtp", "mail", { fields: { host: "h2", port: "25" } });
    expect(edited?.fields).toEqual({ host: "h2", port: "25" });
    expect(edited?.updatedAt).toBeGreaterThan(created.updatedAt);
    store.update("smtp", "mail", { secrets: { extra: "e" } });
    expect(store.secrets("smtp", "mail")).toEqual({ password: "p1", extra: "e" });
    store.update("smtp", "mail", { secrets: { password: "p2" } });
    expect(store.secrets("smtp", "mail")).toEqual({ password: "p2", extra: "e" });
    expect(store.get("smtp", "mail")?.secretNames).toEqual(["extra", "password"]);
  });

  it("answers undefined to the update of a connection that does not exist", () => {
    expect(store.update("telegram", "nope", { fields: {} })).toBeUndefined();
  });

  it("keeps the outcome of the last test", () => {
    store.create(telegram);
    store.recordTest("telegram", "ops", { at: 9, ok: false, reason: "rejected" });
    expect(store.get("telegram", "ops")?.lastTest).toEqual({ at: 9, ok: false, reason: "rejected" });
    store.recordTest("telegram", "ops", { at: 10, ok: true });
    expect(store.get("telegram", "ops")?.lastTest).toEqual({ at: 10, ok: true });
  });

  it("deletes", () => {
    store.create(telegram);
    expect(store.delete("telegram", "ops")).toBe(true);
    expect(store.delete("telegram", "ops")).toBe(false);
    expect(store.list()).toEqual([]);
  });
});
