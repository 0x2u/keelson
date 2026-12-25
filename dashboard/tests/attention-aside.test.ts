import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { attention, putAside, putBack, settleAside } from "@/lib/attention";
import type { AsideFor } from "@/lib/attention-aside-core";
import { openDatabase } from "@/lib/db";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { HOUR, MIN, NOW, ago, project, service, snapshot } from "./fixtures";

const dir = mkdtempSync(path.join(tmpdir(), "keelson-aside-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const open = () => openDatabase(path.join(dir, `${Math.random()}.db`));

const DAY = 24 * HOUR;
const WEB = "s1:service:shop/web";
const web = (over: Parameters<typeof service>[0], extra: Partial<ServerSnapshot> = {}) => [snapshot({ projects: [project({ services: [service(over)] })], ...extra })];
const degraded = web({ state: "degraded", updated_at: ago(HOUR) });

/** What shows and what is aside, once the item of a degraded shop/web was put aside at NOW. */
function after(how: AsideFor) {
  const db = open();
  expect(putAside(WEB, how, degraded, NOW, db)).toBe("shop/web is degraded");
  const at = (snaps: ServerSnapshot[], now: number) => {
    const a = attention(snaps, now, db);
    return { shown: a.items.map((i) => i.id), aside: a.aside.map((x) => x.item.id) };
  };
  return { db, at };
}

describe("an item put aside until it changes", () => {
  it("is out of what needs a look, whatever the time that passes, and kept apart", () => {
    const { at } = after("change");
    expect(at(degraded, NOW + 90 * DAY)).toEqual({ shown: [], aside: [WEB] });
  });

  it("shows again when it gets worse, or happens again", () => {
    const { at } = after("change");
    expect(at(web({ state: "down", updated_at: ago(HOUR) }), NOW)).toEqual({ shown: [WEB], aside: [] });
    expect(at(web({ state: "degraded", updated_at: ago(MIN) }), NOW)).toEqual({ shown: [WEB], aside: [] });
  });

  it("shows again when it ended and comes back, even as it was", () => {
    const { db, at } = after("change");
    settleAside(web({}), NOW + MIN, db);
    expect(at(degraded, NOW + 2 * MIN)).toEqual({ shown: [WEB], aside: [] });
  });

  it("is not forgotten because its server stopped answering: nobody said it ended", () => {
    const { db, at } = after("change");
    settleAside(web({}, { reach: "down" }), NOW + MIN, db);
    settleAside(web({}, { reach: "loading" }), NOW + MIN, db);
    expect(at(degraded, NOW + 2 * MIN)).toEqual({ shown: [], aside: [WEB] });
  });
});

describe("an item put aside for a time", () => {
  it("stays aside when it happens again, until the time is over", () => {
    const { db, at } = after("week");
    settleAside(web({}), NOW + DAY, db);
    const again = web({ state: "degraded", updated_at: ago(-2 * DAY) });
    expect(at(again, NOW + 7 * DAY - 1)).toEqual({ shown: [], aside: [WEB] });
    expect(at(again, NOW + 7 * DAY)).toEqual({ shown: [WEB], aside: [] });
  });

  it("shows at once when it gets worse", () => {
    const { at } = after("month");
    expect(at(web({ state: "down" }), NOW + MIN).shown).toEqual([WEB]);
  });
});

describe("putting aside and back", () => {
  it("refuses an item that is over, and leaves the others alone", () => {
    const db = open();
    expect(putAside(WEB, "day", web({}), NOW, db)).toBeNull();
    const both = [...degraded, ...web({ state: "degraded" }).map((s) => ({ ...s, server: { ...s.server, id: "s2" } }))];
    putAside(WEB, "day", both, NOW, db);
    expect(attention(both, NOW, db).items.map((i) => i.id)).toEqual(["s2:service:shop/web"]);
  });

  it("shows an item again on request, and a second choice replaces the first", () => {
    const { db, at } = after("day");
    putAside(WEB, "change", degraded, NOW, db);
    expect(at(degraded, NOW + 2 * DAY).aside).toEqual([WEB]);
    expect(putBack(WEB, db)).toBe(true);
    expect(putBack(WEB, db)).toBe(false);
    expect(at(degraded, NOW).shown).toEqual([WEB]);
  });
});
