import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, describe, expect, it, vi } from "vitest";

const dir = mkdtempSync(path.join(tmpdir(), "keelson-tokens-ui-"));
process.env.KEELSON_DASHBOARD_DATA_DIR = dir;

vi.mock("@/lib/session", () => ({ requireSession: async () => {}, clientInfo: async () => ({ ip: "127.0.0.1" }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }) }));

const tokens = await import("@/lib/api-tokens");
const servers = await import("@/lib/servers");
const { ApiTokensSection, CreatedBody } = await import("@/components/security/ApiTokensSection");
const { TooltipProvider } = await import("@/components/ui/overlay");
const { Dialog } = await import("@/components/ui/dialog");

afterAll(() => rmSync(dir, { recursive: true, force: true }));

const NOW = Date.now();
const render = (el: ReactElement) => renderToStaticMarkup(createElement(TooltipProvider, null, el));

describe("the API tokens list", () => {
  it("shows name, prefix, scope, servers, expiry, last use with its address and status, and never a secret", () => {
    const a = servers.createServer({ name: "prod", url: "https://a.example.com", token: "t".repeat(40) });
    const live = tokens.createApiToken({ name: "claude", scope: "deploy", servers: [a], projects: null, days: 30 }, NOW);
    const old = tokens.createApiToken({ name: "old-script", scope: "read", servers: null, projects: null, days: 1 }, NOW - 3 * 24 * 60 * 60 * 1000);
    const gone = tokens.createApiToken({ name: "leaked", scope: "read", servers: null, projects: null, days: 30 }, NOW);
    tokens.revokeApiToken(gone.record.id, NOW);
    tokens.touchApiToken(live.record.id, "203.0.113.9", NOW);

    const html = render(createElement(ApiTokensSection, { tokens: tokens.listApiTokensWithStatus(NOW), servers: [{ id: a, name: "prod" }], projects: ["shop"], origin: "https://keelson.example.com" }));
    for (const text of ["API tokens", "claude", live.record.prefix, "deploy", "prod", "203.0.113.9", "old-script", "All servers", "Active", "Expired", "Revoked", "Create a token"]) {
      expect(html, text).toContain(text);
    }
    for (const t of [live, old, gone]) expect(html).not.toContain(t.token.slice(8));
    // Only a token that is not revoked can be revoked.
    expect(html.match(/aria-label="Revoke token [^"]*"/g)).toHaveLength(2);
  });

  it("names a server that was removed instead of showing its id", () => {
    const t = tokens.createApiToken({ name: "orphan", scope: "read", servers: ["gone-id"], projects: null, days: 30 }, NOW);
    const html = render(createElement(ApiTokensSection, { tokens: tokens.listApiTokensWithStatus(NOW).filter((x) => x.id === t.record.id), servers: [], projects: ["shop"], origin: null }));
    expect(html).toContain("removed server");
    expect(html).not.toContain("gone-id");
  });

  it("shows a revoked token as Revoked with its time in the Expires column, not as expiring just now", () => {
    const gone = tokens.createApiToken({ name: "leaked2", scope: "read", servers: null, projects: null, days: 30 }, NOW);
    tokens.revokeApiToken(gone.record.id, NOW);
    const html = render(createElement(ApiTokensSection, { tokens: tokens.listApiTokensWithStatus(NOW).filter((t) => t.id === gone.record.id), servers: [], projects: ["shop"], origin: null }));
    const cells = [...html.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1].replace(/<[^>]+>/g, "").trim());
    expect(cells[4]).toMatch(/^Revoked\b/);
    expect(cells[4]).not.toMatch(/^just now|^in /);
  });

  it("says so when there is no token yet", () => {
    expect(render(createElement(ApiTokensSection, { tokens: [], servers: [], projects: ["shop"], origin: null }))).toContain("No API token yet");
  });
});

describe("the token shown once", () => {
  const created = { token: "kst_secretsecretsecretsecretsecretsecret00000", name: "ci", scope: "read" as const, servers: null, projects: null, expiresAt: NOW + 86_400_000 };

  it("gives the token and an MCP block that uses it with the dashboard's address", () => {
    const html = render(createElement(Dialog, { open: true }, createElement(CreatedBody, { created, origin: "https://keelson.example.com", onDone: () => {} })));
    expect(html).toContain(created.token);
    expect(html).toContain("https://keelson.example.com");
    expect(html).toContain("KEELSON_TOKEN");
  });

  it("keeps Close disabled until the operator says the token is saved", () => {
    const html = render(createElement(Dialog, { open: true }, createElement(CreatedBody, { created, origin: null, onDone: () => {} })));
    expect(html).toContain("I saved this token");
    expect(html).toMatch(/<button[^>]*\sdisabled=""[^>]*>Close<\/button>/);
  });
});
