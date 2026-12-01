import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { TOOLS } from "../src/tools.ts";

const docs = readFileSync(new URL("../../docs/mcp.md", import.meta.url), "utf8");

test("docs/mcp.md lists exactly the tools of tools.ts", () => {
  const listed = [...docs.matchAll(/^\| `(keelson_[a-z_]+)` \|/gm)].map((m) => m[1]);
  expect(new Set(listed).size).toBe(listed.length);
  expect([...listed].sort()).toEqual(TOOLS.map((t) => t.name).sort());
});

test("docs/mcp.md says which tools write, as the annotations do", () => {
  const writes = TOOLS.filter((t) => t.annotations.destructiveHint).map((t) => t.name);
  const section = /\nWrites[\s\S]*?\n\n(\|[^\n]*\n)+/.exec(docs)?.[0] ?? "";
  for (const name of writes) expect(section, name).toContain(`\`${name}\``);
  for (const t of TOOLS.filter((t) => !t.annotations.destructiveHint)) expect(section, t.name).not.toContain(`\`${t.name}\``);
});
