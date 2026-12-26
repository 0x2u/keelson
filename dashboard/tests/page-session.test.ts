import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * Every page and layout behind the sign-in checks the session itself, before it reads anything. The check of the shell's
 * layout is not enough: Next does not render a layout again when the browser moves between two pages under it, so a session
 * that was revoked would go on reading pages for as long as its cookie is signed.
 */

const BASE = path.resolve(__dirname, "../app/(app)");
const files = readdirSync(BASE, { recursive: true, encoding: "utf8" }).filter((f) => /(^|\/)(page|layout)\.tsx$/.test(f)).sort();

/** The statements of the exported default function, and of generateMetadata when it reads more than its parameters. */
function guarded(file: string): { name: string; first: string; body: string }[] {
  const sf = ts.createSourceFile(file, readFileSync(path.join(BASE, file), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  return sf.statements
    .filter((n): n is ts.FunctionDeclaration => ts.isFunctionDeclaration(n) && !!n.body && !!n.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword))
    .filter((n) => n.modifiers!.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword) || n.name?.text === "generateMetadata")
    .map((n) => ({ name: n.name?.text ?? "default", first: n.body!.statements[0]?.getText(sf) ?? "", body: n.body!.getText(sf) }));
}

const readsOnlyParams = (body: string): boolean => !/\bawait\b/.test(body.replace(/await (params|searchParams)\b/g, ""));

describe("every page behind the sign-in checks the session itself", () => {
  it("finds the pages (the scan itself works)", () => {
    expect(files.length).toBeGreaterThan(40);
    expect(files).toContain("projects/page.tsx");
  });

  it.each(files.filter((f) => f !== "layout.tsx"))("%s starts with the check", (file) => {
    const functions = guarded(file);
    expect(functions.some((f) => f.name !== "generateMetadata")).toBe(true);
    for (const f of functions) {
      if (f.name === "generateMetadata" && readsOnlyParams(f.body)) continue;
      expect(f.first, `${file}: ${f.name} must start with \`await requireSession()\``).toMatch(/^(const (\w+|\{ [\w: ]+ \}) = )?await requireSession\(/);
    }
  });

  it("lets a session that still owes a second factor reach one page", () => {
    const open = files.filter((f) => f !== "layout.tsx" && /allowSetupSession/.test(readFileSync(path.join(BASE, f), "utf8")));
    expect(open).toEqual(["settings/security/page.tsx"]);
  });
});
