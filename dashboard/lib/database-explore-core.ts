import type { ExploreCell, ExploreTable } from "@/contract/types";
import { formatBytes } from "@/lib/format";

// The database explorer as the page shows it: the tables found by a search, a count of rows in words, and a cell as text.

/** The tables whose name (or schema.name) contains the search, ignoring case; the order is the agent's (biggest first). */
export function searchTables(tables: readonly ExploreTable[], search: string): ExploreTable[] {
  const q = search.trim().toLowerCase();
  if (!q) return [...tables];
  return tables.filter((t) => `${t.schema}.${t.name}`.toLowerCase().includes(q));
}

/** The name a table is shown and asked by: "orders", or "audit.events" outside the default schema. */
export const tableLabel = (t: Pick<ExploreTable, "schema" | "name">) => (t.schema === "public" || t.schema === "main" ? t.name : `${t.schema}.${t.name}`);

/** How many rows, said as the agent found them: "1,204", "about 1.2M", "at least 1,000,000", or a dash. */
export function rowsText(t: Pick<ExploreTable, "rows" | "row_count">): string {
  const n = t.rows.toLocaleString("en-US");
  switch (t.row_count) {
    case "exact":
      return n;
    case "estimated":
      return t.rows >= 10_000 ? `about ${t.rows >= 1_000_000 ? `${(t.rows / 1_000_000).toFixed(1)}M` : `${Math.round(t.rows / 1000)}k`}` : `about ${n}`;
    case "at_least":
      return `at least ${n}`;
    default:
      return "–";
  }
}

/** A cell in a few words: its text (cut), NULL, hidden, or the size of a binary value. `title` is what a tooltip shows. */
export function cellView(c: ExploreCell): { text: string; tone: "value" | "null" | "hidden" | "binary"; title?: string } {
  if (c.hidden) return { text: "hidden", tone: "hidden", title: "This column looks like it holds secrets: reveal it to read it." };
  if (c.null) return { text: "NULL", tone: "null" };
  if (c.value === undefined) return { text: `binary, ${formatBytes(c.size_bytes ?? 0)}`, tone: "binary" };
  if (c.truncated) return { text: c.value, tone: "value", title: `Cut: the value is ${formatBytes(c.size_bytes ?? 0)}.` };
  return { text: c.value, tone: "value" };
}
