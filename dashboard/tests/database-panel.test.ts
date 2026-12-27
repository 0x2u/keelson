import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Account } from "@/lib/accounts-core";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { meta, project, service, snapshot } from "./fixtures";

let account: Pick<Account, "role" | "projects"> | null;
let seen: ServerSnapshot | undefined;
const databaseBackups = vi.fn();
const restoreTests = vi.fn();
vi.mock("@/lib/session", () => ({ sessionAccount: async () => account }));
vi.mock("@/lib/visible", () => ({ visibleSnapshot: async () => seen }));
vi.mock("@/lib/project-data", () => ({ loadCapabilities: async () => [] }));
vi.mock("@/lib/service-data", () => ({ databaseBackups, restoreTests }));

const { GET } = await import("@/app/api/servers/[id]/services/[ref]/backups/route");

const backup = { key: "shop-db/a.dump.age", created_at: "2026-12-27T11:00:00Z", size_bytes: 10 };
const backups = { schedule: "0 3 * * *", destinations: ["local:/b"], recipients: 1, keep: 7 };
const db = (name: string, info: object) => service({ service: name, kind: "database", hosts: [], database: { engine: "postgres", managed: true, database: "shop", has_password: true, ...info } as never });
const ask = (ref: string) => GET(new Request("http://dashboard/"), { params: Promise.resolve({ id: "s1", ref }) });

describe("what the panel reads of a database", () => {
  beforeEach(() => {
    account = { role: "read", projects: null };
    seen = snapshot({ server: meta({ id: "s1", name: "alpha" }), projects: [project({ services: [db("db", { backups }), db("bare", {}), db("file", { engine: "sqlite", backups }), service({})] })] });
    databaseBackups.mockReset().mockResolvedValue({ data: [backup] });
    restoreTests.mockReset().mockResolvedValue({ data: [{ id: "t2", status: "passed" }, { id: "t1", status: "failed" }] });
  });

  it("is its backups and the last of its restore tests", async () => {
    const res = await ask("shop/db@production");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toMatchObject({ info: { engine: "postgres" }, backups: [backup], lastTest: { id: "t2" }, restorable: true });
  });

  it("keeps the rest when the destination does not answer", async () => {
    databaseBackups.mockResolvedValue({ error: "no route to host" });
    expect(await (await ask("shop/db@production")).json()).toMatchObject({ backups: [], error: "no route to host", lastTest: { id: "t2" } });
  });

  it("asks no destination of a database without backups, and says what an old agent cannot restore", async () => {
    expect(await (await ask("shop/bare@production")).json()).toMatchObject({ backups: [] });
    expect(databaseBackups).not.toHaveBeenCalled();
    expect(await (await ask("shop/file@production")).json()).toMatchObject({ restorable: false });
  });

  it("is for who may see the project, and for a database", async () => {
    expect((await ask("shop/web@production")).status).toBe(404);
    expect((await ask("nonsense")).status).toBe(404);
    account = { role: "deploy", projects: ["other"] };
    expect((await ask("shop/db@production")).status).toBe(404);
    account = null;
    expect((await ask("shop/db@production")).status).toBe(401);
    expect(databaseBackups).not.toHaveBeenCalled();
  });

  it("says that the server does not answer", async () => {
    seen = { ...(seen as ServerSnapshot), reach: "down" } as ServerSnapshot;
    const res = await ask("shop/db@production");
    expect([res.status, await res.json()]).toEqual([502, { error: "alpha does not answer." }]);
  });
});
