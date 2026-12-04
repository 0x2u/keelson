import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { typesForSlot, withDashboardTypes } from "@/lib/connections-core";
import { GITHUB_FORM_PAGES } from "@/lib/csp";

// "Connect GitHub" posts the App manifest to github.com, which the page's Content-Security-Policy refuses unless the page is in
// GITHUB_FORM_PAGES. A page that can show the form and is not in the list fails only in a browser, so this walks the imports.

const ROOT = path.resolve(__dirname, "..");
const FORM = path.join(ROOT, "components/connections/GithubConnectForm.tsx");

/** Pages that import the connection picker, whose "Add" dialog offers GitHub only for a slot that accepts it; theirs do not (checked below). */
const PICKER_PAGES_WITHOUT_GITHUB: Record<string, string> = {
  "/projects/new": "service",
  "/settings/notifications": "notifications",
};

const sources = new Map<string, string>();
function importsOf(file: string): string[] {
  let src = sources.get(file);
  if (src === undefined) {
    src = fs.readFileSync(file, "utf8");
    sources.set(file, src);
  }
  const found: string[] = [];
  for (const m of src.matchAll(/(?:import|export)[^"'`;]*?from\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g)) {
    const spec = m[1] ?? m[2] ?? "";
    const base = spec.startsWith("@/") ? path.join(ROOT, spec.slice(2)) : spec.startsWith(".") ? path.join(path.dirname(file), spec) : null;
    if (base === null) continue;
    const hit = [`${base}.tsx`, `${base}.ts`, path.join(base, "index.tsx"), path.join(base, "index.ts")].find((c) => fs.existsSync(c));
    if (hit) found.push(hit);
  }
  return found;
}

function reaches(file: string, target: string, seen = new Set<string>()): boolean {
  if (file === target) return true;
  if (seen.has(file)) return false;
  seen.add(file);
  return importsOf(file).some((f) => reaches(f, target, seen));
}

function pages(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? pages(path.join(dir, e.name)) : e.name === "page.tsx" ? [path.join(dir, e.name)] : []));
}

/** app/(app)/settings/(index)/page.tsx -> /settings: route groups are not part of the path. */
const routeOf = (file: string): string => {
  const parts = path.relative(path.join(ROOT, "app"), path.dirname(file)).split(path.sep).filter((p) => !/^\(.*\)$/.test(p));
  return `/${parts.join("/")}`;
};

describe("the pages that can post the GitHub App manifest", () => {
  const reaching = pages(path.join(ROOT, "app"))
    .filter((p) => reaches(p, FORM))
    .map(routeOf)
    .sort();

  it("are all allowed to post to github.com, or only reach the form through a picker that never offers GitHub", () => {
    const unexplained = reaching.filter((r) => !GITHUB_FORM_PAGES.includes(r) && !(r in PICKER_PAGES_WITHOUT_GITHUB));
    expect(unexplained, "add the page to GITHUB_FORM_PAGES (lib/csp.ts), or to PICKER_PAGES_WITHOUT_GITHUB with the slot it uses").toEqual([]);
  });

  it("are the only ones allowed to: no stale entry in GITHUB_FORM_PAGES", () => {
    expect([...GITHUB_FORM_PAGES].filter((r) => !reaching.includes(r))).toEqual([]);
  });

  it("really never offer GitHub through a picker: the slots those pages use do not accept it", () => {
    const types = withDashboardTypes([]);
    for (const [route, slot] of Object.entries(PICKER_PAGES_WITHOUT_GITHUB)) {
      expect(reaching, route).toContain(route);
      expect(typesForSlot(types, slot).map((t) => t.name), `${route} uses the slot "${slot}"`).not.toContain("github");
    }
  });
});
