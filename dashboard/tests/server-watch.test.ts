import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { WatchHost } from "@/lib/server-watch";

const dir = mkdtempSync(path.join(tmpdir(), "keelson-watch-"));
process.env.KEELSON_DASHBOARD_DATA_DIR = dir;
const { createServer, markSeen, deleteServer } = await import("@/lib/servers");
const { db } = await import("@/lib/db");
const { outages, watchServers } = await import("@/lib/server-watch");

const MIN = 60_000;
let silent: Set<string>;
let deaf: Set<string>;
let sent: string[];
const host: WatchHost = {
  answers: async (s) => !silent.has(s.name),
  report: async (by, about, state) => {
    if (by.name === "old") throw new Error("404");
    if (deaf.has(by.name)) return 0;
    sent.push(`${by.name}: ${about} ${state}`);
    return 1;
  },
};
const add = (name: string, seen = true) => {
  const id = createServer({ name, url: `https://${name}.example.com:9443`, token: "t", deploySecret: "s".repeat(32), caCert: "", clientCert: "", clientKey: "" });
  if (seen) markSeen(id, 1);
  return id;
};
const look = (minute: number) => watchServers(host, minute * MIN);

beforeEach(() => {
  db().exec("DELETE FROM servers");
  silent = new Set();
  deaf = new Set();
  sent = [];
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("a server that stops answering", () => {
  it("is told once after three minutes, by another server, and again when it is back", async () => {
    add("atlas");
    add("helios");
    silent.add("helios");
    for (const m of [10, 11, 12]) await look(m);
    expect(sent).toEqual([]);
    for (const m of [13, 14, 15]) await look(m);
    expect(sent).toEqual(["atlas: helios unreachable"]);
    silent.clear();
    await look(16);
    await look(17);
    expect(sent).toEqual(["atlas: helios unreachable", "atlas: helios recovered"]);
    expect(outages().size).toBe(0);
  });

  it("says nothing of a restart, nor of a server that never answered", async () => {
    add("atlas");
    add("helios");
    add("typo", false);
    silent = new Set(["helios", "typo"]);
    await look(10);
    await look(12);
    silent.delete("helios");
    await look(13);
    silent.add("helios");
    await look(14);
    await look(16);
    expect(sent).toEqual([]);
    expect(outages().size).toBe(1);
  });

  it("concludes nothing when no server answers: the dashboard is the one cut off", async () => {
    add("atlas");
    add("helios");
    silent = new Set(["atlas", "helios"]);
    for (const m of [10, 14, 20]) await look(m);
    expect(outages().size).toBe(0);
    silent.delete("atlas");
    await look(21);
    expect(sent).toEqual([]);
  });

  it("asks the next server when one is too old or does not send it, and keeps trying", async () => {
    add("mute");
    add("old");
    const gone = add("zeta");
    silent.add("zeta");
    deaf.add("mute");
    for (const m of [10, 13, 14]) await look(m);
    expect(sent).toEqual([]);
    deaf.clear();
    await look(15);
    expect(sent).toEqual(["mute: zeta unreachable"]);
    deleteServer(gone);
    expect(outages().size).toBe(0);
  });
});
