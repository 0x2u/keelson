import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { openDatabase } from "@/lib/db";
import { sqliteInboxStore } from "@/lib/inbox";
import { INBOX_WINDOW_MS, reconcile, type Episode } from "@/lib/inbox-core";
import { MIN, NOW, project, service, snapshot } from "./fixtures";

const dir = mkdtempSync(path.join(tmpdir(), "keelson-inbox-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const store = () => sqliteInboxStore("owner", openDatabase(path.join(dir, `${Math.random()}.db`)));
const down = snapshot({ projects: [project({ services: [service({ state: "down", state_reason: "exited" })] })] });
const watched = new Set(["s1"]);

describe("what the operator has read", () => {
  it("starts the cursor at the first ask, so a new install has nothing unread, and keeps it", () => {
    const s = store();
    expect(s.state(NOW).seenAt).toBe(NOW);
    expect(s.state(NOW + 5 * MIN).seenAt).toBe(NOW);
  });

  it("moves the cursor forward on mark all read, never back, and forgets the items read one by one", () => {
    const s = store();
    s.state(NOW);
    s.markRead("a", NOW);
    expect(s.state(NOW).read.has("a")).toBe(true);
    s.markAllRead(NOW + 10 * MIN);
    expect(s.state(NOW).seenAt).toBe(NOW + 10 * MIN);
    expect(s.state(NOW).read.size).toBe(0);
    s.markAllRead(NOW);
    expect(s.state(NOW).seenAt).toBe(NOW + 10 * MIN);
  });

  it("remembers a dismissed suggestion", () => {
    const s = store();
    s.dismiss("setup:second-factor", NOW);
    s.dismiss("setup:second-factor", NOW);
    expect([...s.state(NOW).dismissed]).toEqual(["setup:second-factor"]);
  });
});

describe("episodes", () => {
  it("are recorded when a condition begins, once, and closed when it ends", () => {
    const s = store();
    s.apply(reconcile(s.episodes(NOW), [down], NOW, watched));
    s.apply(reconcile(s.episodes(NOW + MIN), [down], NOW + MIN, watched));
    expect(s.episodes(NOW + MIN)).toHaveLength(1);
    expect(s.episodes(NOW + MIN)[0]).toMatchObject({ key: "service:s1:shop/web", state: "down", at: NOW, resolvedAt: null, detail: "exited" });
    s.apply(reconcile(s.episodes(NOW + 2 * MIN), [snapshot()], NOW + 2 * MIN, watched));
    expect(s.episodes(NOW + 2 * MIN)[0]).toMatchObject({ resolvedAt: NOW + 2 * MIN });
    // a second outage is another episode
    s.apply(reconcile(s.episodes(NOW + 3 * MIN), [down], NOW + 3 * MIN, watched));
    expect(s.episodes(NOW + 3 * MIN)).toHaveLength(2);
  });

  it("are forgotten a week after they ended", () => {
    const s = store();
    s.apply(reconcile(s.episodes(NOW), [down], NOW, watched));
    s.apply(reconcile(s.episodes(NOW), [snapshot()], NOW + MIN, watched));
    expect(s.episodes(NOW + INBOX_WINDOW_MS + 2 * MIN)).toEqual([] as Episode[]);
  });
});
