import { describe, expect, it } from "vitest";
import type { ExploreTable } from "@/contract/types";
import { cellView, rowsText, searchTables, tableLabel } from "@/lib/database-explore-core";

const table = (over: Partial<ExploreTable>): ExploreTable => ({ schema: "public", name: "orders", kind: "table", rows: 0, row_count: "exact", indexes: 0, ...over });

describe("the database explorer as the page shows it", () => {
  it("finds tables by name or schema.name, keeping the agent's order", () => {
    const tables = [table({ name: "orders" }), table({ schema: "audit", name: "events" }), table({ name: "order_items" })];
    expect(searchTables(tables, " ORDER").map((t) => t.name)).toEqual(["orders", "order_items"]);
    expect(searchTables(tables, "audit.").map(tableLabel)).toEqual(["audit.events"]);
    expect(searchTables(tables, "")).toHaveLength(3);
  });

  it("says how many rows as the agent found them", () => {
    expect(rowsText(table({ rows: 1204, row_count: "exact" }))).toBe("1,204");
    expect(rowsText(table({ rows: 412, row_count: "estimated" }))).toBe("about 412");
    expect(rowsText(table({ rows: 1_234_567, row_count: "estimated" }))).toBe("about 1.2M");
    expect(rowsText(table({ rows: 1_000_000, row_count: "at_least" }))).toBe("at least 1,000,000");
    expect(rowsText(table({ row_count: "unknown" }))).toBe("–");
  });

  it("shows a cell as its value, NULL, hidden, or the size of a binary one", () => {
    expect(cellView({ value: "a@x.fr" })).toEqual({ text: "a@x.fr", tone: "value" });
    expect(cellView({ null: true }).text).toBe("NULL");
    expect(cellView({ hidden: true }).tone).toBe("hidden");
    expect(cellView({ size_bytes: 2048 }).text).toBe("binary, 2.0 KiB");
    expect(cellView({ value: "nnn", truncated: true, size_bytes: 3300 }).title).toMatch(/^Cut: the value is/);
  });
});
