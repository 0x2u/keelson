import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { HOUR, MIN, NOW, ago, deployment, project, service, snapshot } from "./fixtures";

const dir = mkdtempSync(path.join(tmpdir(), "keelson-facts-"));
process.env.KEELSON_DASHBOARD_DATA_DIR = dir;
const { attention } = await import("@/lib/attention");
const { commitInfos, rememberCommits } = await import("@/lib/commit-info");
const { db, openDatabase } = await import("@/lib/db");
const { commitKey } = await import("@/lib/github-core");
const { VISIT_GAP_MS, lastVisit } = await import("@/lib/visits");
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const SHA = "a".repeat(40);
let deliveries = 0;

/** What needs a look on a fleet with shop/web, given what the dashboard noted. */
function look(note: (db: ReturnType<typeof openDatabase>) => void, over: Parameters<typeof snapshot>[0] = {}, now = NOW) {
  const db = openDatabase(path.join(dir, `${Math.random()}.db`));
  note(db);
  const out = attention([snapshot(over)], now, db).items;
  db.close();
  return out;
}
/** shop/web serves, and nothing was deployed lately. */
const quiet = { projects: [project({ services: [service({ last_deployment: undefined })] })], deployments: [] };
const pushed = (db: ReturnType<typeof openDatabase>, outcome: string, at: number, detail = "") =>
  db
    .prepare("INSERT INTO webhook_deliveries (delivery_id, at, repo, branch, sha, server_id, project, service, env, outcome, detail) VALUES (?, ?, 'acme/shop', 'main', ?, 's1', 'shop', 'web', 'production', ?, ?)")
    .run(`x${deliveries++}`, at, SHA, outcome, detail);
const built = (db: ReturnType<typeof openDatabase>, id: string, status: string, at: number) =>
  db
    .prepare(
      "INSERT INTO handoffs (id, created_at, updated_at, status, serving_server_id, serving_server_name, project, service, env, builder_server_id, builder_server_name, sha, trigger, actor, error) VALUES (?, ?, ?, ?, 's1', 'prod', 'shop', 'web', 'production', 'b1', 'mac', ?, 'push', 'github-webhook', 'The build failed on mac: exit code 1.')",
    )
    .run(id, at, at, status, SHA);

describe("a push that deployed nothing", () => {
  it("needs a look, with the reason and where to deploy it, until something newer is deployed", () => {
    const refused = (db: ReturnType<typeof openDatabase>) => void pushed(db, "failed", NOW - HOUR, "the server is read-only");
    const [item] = look(refused, quiet);
    expect(item).toMatchObject({ kind: "push", severity: "warning", subject: "shop/web" });
    expect(item.message).toContain("aaaaaaa to main did not deploy shop/web");
    expect(item.message).toContain("read-only");
    expect(look(refused, { ...quiet, deployments: [deployment({ created_at: ago(MIN) })] })).toEqual([]);
  });

  it("is over when a later push went through, when the service is stopped, and after a week", () => {
    expect(look((db) => (pushed(db, "failed", NOW - HOUR), pushed(db, "deployed", NOW - MIN)), quiet)).toEqual([]);
    const refused = (db: ReturnType<typeof openDatabase>) => void pushed(db, "failed", NOW - HOUR);
    expect(look(refused, { projects: [project({ services: [service({ state: "stopped", last_deployment: undefined })] })], deployments: [] })).toEqual([]);
    expect(look(refused, quiet, NOW + 8 * 24 * HOUR).filter((i) => i.kind === "push")).toEqual([]);
  });
});

describe("a build another server made for a service", () => {
  it("needs a look when the last one failed, once, and not when a newer one is under way", () => {
    const items = look((db) => (pushed(db, "deployed", NOW - HOUR), built(db, "h-1", "failed", NOW - HOUR)), quiet);
    expect(items).toHaveLength(1);
    expect(items[0].message).toContain("aaaaaaa of shop/web was not deployed");
    expect(items[0].actions[0]).toMatchObject({ href: "/deployments/h-1" });
    expect(look((db) => (built(db, "h-1", "failed", NOW - HOUR), built(db, "h-2", "building", NOW - MIN)), quiet)).toEqual([]);
  });
});

describe("what a commit is called", () => {
  it("is kept from the push that told of it, first line only, and answered without asking anybody", async () => {
    rememberCommits("acme/shop", [{ sha: SHA, info: { message: "Fix the cart\n\nLong story", author: "nora", date: "2026-11-20T10:00:00Z" } }]);
    rememberCommits("acme/shop", [{ sha: SHA, info: { message: "Something else", author: "sam", date: "" } }]);
    const other = "b".repeat(40);
    expect(await commitInfos([{ repo: "acme/shop", sha: SHA }, { repo: "acme/shop", sha: other }])).toEqual({ [commitKey("acme/shop", SHA)]: { message: "Fix the cart", author: "nora", date: "2026-11-20T10:00:00Z" } });
  });
});

describe("the last visit", () => {
  it("is the end of the visit before this one, however many times the page is read, and each account's own", () => {
    db().prepare("INSERT INTO accounts (id, login, name, role, created_at) VALUES ('nora', 'nora', 'Nora', 'read', 1)").run();
    expect(lastVisit("owner", NOW)).toBeNull();
    expect(lastVisit("owner", NOW + 5 * MIN)).toBeNull();
    const back = NOW + 5 * MIN + VISIT_GAP_MS + MIN;
    expect(lastVisit("owner", back)).toBe(NOW + 5 * MIN);
    expect(lastVisit("owner", back + MIN)).toBe(NOW + 5 * MIN);
    expect(lastVisit("nora", back)).toBeNull();
  });
});
