import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";
import { gunzipSync } from "node:zlib";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { SendCopy } from "@/lib/auto-backup";

const dir = mkdtempSync(path.join(tmpdir(), "keelson-auto-backup-"));
process.env.KEELSON_DASHBOARD_DATA_DIR = dir;
const { createServer, deleteServer } = await import("@/lib/servers");
const { db } = await import("@/lib/db");
const { backupPlan, backUpNow, setBackupPlan } = await import("@/lib/auto-backup");
const { nextRunAt, planSummary } = await import("@/lib/auto-backup-core");
const { lastBackupAt } = await import("@/lib/dashboard-backup");

const HOUR = 60 * 60 * 1000;
const NOW = Date.UTC(2026, 10, 2, 12);

async function read(stream: Readable): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const part of stream) parts.push(part as Buffer);
  return Buffer.concat(parts);
}
const refuses: SendCopy = async () => {
  throw new Error("no key");
};
let server: string;

beforeEach(() => {
  db().exec("DELETE FROM servers; DELETE FROM auto_backup; DELETE FROM dashboard_backup;");
  server = createServer({ name: "alpha", url: "https://alpha.example.com:9443", token: "t", deploySecret: "s".repeat(32), caCert: "", clientCert: "", clientKey: "" });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("the copies a server keeps", () => {
  it("hands over a whole database under its digest, and leaves nothing behind", async () => {
    setBackupPlan(server, 24, 7);
    const sent: { name: string; keep: number; tables: number }[] = [];
    await backUpNow(async (to, params, body) => {
      const gz = await read(body);
      expect(to).toBe(server);
      expect(createHash("sha256").update(gz).digest("hex")).toBe(params.sha256);
      const file = path.join(dir, "opened.db");
      writeFileSync(file, gunzipSync(gz));
      const copy = new DatabaseSync(file);
      sent.push({ name: params.name, keep: params.keep, tables: (copy.prepare("SELECT count(*) AS n FROM servers").get() as { n: number }).n });
      copy.close();
      return { key: "_dashboard/x", size_bytes: gz.length, destinations: ["s3/b"], off_server: true };
    }, NOW);
    expect(sent).toEqual([{ name: expect.stringMatching(/^dashboard-[0-9a-f]{8}$/), keep: 7, tables: 1 }]);
    expect(backupPlan()).toMatchObject({ lastOkAt: NOW, lastError: null, offServer: true });
    expect(lastBackupAt()).toBe(NOW);
    expect(readdirSync(dir).filter((f) => f.startsWith(".backup-"))).toEqual([]);
  });

  it("says why a copy failed, keeps the last good one in sight, and tries again after an hour", async () => {
    setBackupPlan(server, 24, 7);
    expect(nextRunAt(backupPlan()!)).toBe(0);
    await backUpNow(async () => ({ key: "k", size_bytes: 1, destinations: [], off_server: false }), NOW);
    expect(nextRunAt(backupPlan()!)).toBe(NOW + 24 * HOUR);
    expect(planSummary(backupPlan()).tone).toBe("warning");
    await backUpNow(refuses, NOW + 24 * HOUR);
    expect(backupPlan()).toMatchObject({ lastOkAt: NOW, lastKey: "k", lastError: "no key" });
    expect(nextRunAt(backupPlan()!)).toBe(NOW + 25 * HOUR);
    expect(readdirSync(dir).filter((f) => f.startsWith(".backup-"))).toEqual([]);
  });

  it("stops when it is turned off or its server is removed, and keeps the name of the copies", async () => {
    setBackupPlan(server, 6, 14);
    const name = () => (db().prepare("SELECT name FROM auto_backup").get() as { name: string }).name;
    const before = name();
    deleteServer(server);
    expect(nextRunAt(backupPlan()!)).toBeNull();
    await backUpNow(refuses, NOW);
    expect(backupPlan()?.lastError).toBeNull();
    setBackupPlan(null, 6, 14);
    expect(planSummary(backupPlan()).label).toBe("Off");
    expect(name()).toBe(before);
  });
});
