import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const dir = mkdtempSync(path.join(tmpdir(), "keelson-app-ui-"));
process.env.KEELSON_DASHBOARD_DATA_DIR = dir;

vi.mock("@/lib/session", () => ({ requireSession: async () => {}, clientInfo: async () => ({ ip: "127.0.0.1" }) }));
vi.mock("@/lib/step-up", () => ({ stepUpError: async () => null }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const { db } = await import("@/lib/db");
const actions = await import("@/app/github-actions");
const integrations = await import("@/lib/integrations");
const store = await import("@/lib/auth/store");
const { GithubAppCard } = await import("@/components/connections/GithubAppCard");
const { TooltipProvider } = await import("@/components/ui/overlay");
const { GithubWebhookCard } = await import("@/components/connections/GithubWebhookCard");
const { installationTokens } = await import("@/lib/github-app");

const keys = generateKeyPairSync("rsa", { modulusLength: 2048, publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs1", format: "pem" } });

afterAll(() => rmSync(dir, { recursive: true, force: true }));
beforeEach(() => {
  for (const table of ["connections", "audit_log", "webhook_deliveries"]) db().exec(`DELETE FROM ${table}`);
  vi.unstubAllGlobals();
});

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};

/** A GitHub that answers GET /app (and records how it was asked). */
function stubGithub(status = 200) {
  const asked: { url: string; auth: string }[] = [];
  vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
    asked.push({ url: String(url), auth: String((init?.headers as Record<string, string>)?.Authorization) });
    return status === 200 ? Response.json({ slug: "my-keelson" }) : new Response("{}", { status });
  });
  return asked;
}

describe("saving the GitHub App", () => {
  it("checks the credentials with GitHub, stores the key encrypted as a connection, learns the slug, audits without the key, and never returns the key", async () => {
    const asked = stubGithub();
    const out = await actions.saveGithubAppAction({}, form({ appId: "4242", privateKey: keys.privateKey, slug: "" }));
    expect(out).toEqual({ ok: true });
    expect(asked).toHaveLength(1);
    expect(asked[0]!.url).toBe("https://api.github.com/app");
    expect(asked[0]!.auth).toMatch(/^Bearer /);
    expect(integrations.githubAppSummary()).toMatchObject({ appId: "4242", slug: "my-keelson", ref: "github/my-keelson" });
    expect(integrations.githubAppCredentials()?.privateKey).toBe(keys.privateKey.trim());
    const stored = JSON.stringify(db().prepare("SELECT * FROM connections").all());
    expect(stored).not.toContain("PRIVATE KEY");
    const audit = JSON.stringify(store.recentAudit(10));
    expect(audit).toContain("github_app_saved");
    expect(audit).not.toContain("PRIVATE KEY");
    expect(audit).not.toContain(keys.privateKey.slice(40, 80));
  });

  it("keeps the operator's slug when one is given", async () => {
    stubGithub();
    await actions.saveGithubAppAction({}, form({ appId: "1", privateKey: keys.privateKey, slug: "chosen-name" }));
    expect(integrations.githubAppSummary()?.slug).toBe("chosen-name");
  });

  it("refuses a bad App ID, a missing or malformed key, a bad slug and a rejection by GitHub, storing nothing", async () => {
    const asked = stubGithub(401);
    const cases: [Record<string, string>, RegExp][] = [
      [{ appId: "abc", privateKey: keys.privateKey }, /App ID/],
      [{ appId: "1", privateKey: "" }, /Paste the private key/],
      [{ appId: "1", privateKey: "not a key" }, /not a private key in PEM format/],
      [{ appId: "1", privateKey: keys.privateKey, slug: "a/b" }, /App's name/],
      [{ appId: "1", privateKey: "x".repeat(20_000) }, /does not look like a private key/],
      [{ appId: "1", privateKey: keys.privateKey }, /rejected the App's credentials/],
    ];
    for (const [fields, message] of cases) {
      const out = await actions.saveGithubAppAction({}, form(fields));
      expect(out.error, JSON.stringify(fields).slice(0, 40)).toMatch(message);
      expect(out.ok).toBeUndefined();
    }
    expect(asked).toHaveLength(1); // only the last case got as far as GitHub
    expect(integrations.githubAppSummary()).toBeNull();
  });

  it("forgets the cached installation tokens when the App is replaced or removed", async () => {
    const clear = vi.spyOn(installationTokens, "clear");
    stubGithub();
    await actions.saveGithubAppAction({}, form({ appId: "1", privateKey: keys.privateKey }));
    await actions.removeGithubAppAction();
    expect(clear).toHaveBeenCalledTimes(2);
    expect(integrations.githubAppSummary()).toBeNull();
    expect(store.recentAudit(10).map((e) => e.event)).toContain("github_app_removed");
    clear.mockRestore();
  });
});

describe("the GitHub token and the webhook secret", () => {
  it("connects a token after GitHub has accepted it, and disconnects it", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ login: "octo" }));
    expect(await actions.connectGithubAction({}, form({ token: "ghp_secret_token" }))).toEqual({ ok: true });
    expect(integrations.githubConnection()).toMatchObject({ token: "ghp_secret_token", account: "octo", ref: "github/token" });
    expect(JSON.stringify(db().prepare("SELECT * FROM connections").all())).not.toContain("ghp_secret_token");
    expect(JSON.stringify(store.recentAudit(10))).not.toContain("ghp_secret_token");
    await actions.disconnectGithubAction();
    expect(integrations.githubConnection()).toBeNull();
  });

  it("refuses a token GitHub does not accept, storing nothing", async () => {
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 401 }));
    const out = await actions.connectGithubAction({}, form({ token: "ghp_bad" }));
    expect(out.error).toBeDefined();
    expect(integrations.githubConnection()).toBeNull();
  });

  it("generates a webhook secret once, rotates it, and removes it", async () => {
    const first = await actions.generateWebhookSecretAction();
    expect(first.secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(integrations.webhookSecrets()).toEqual([first.secret]);
    const second = await actions.generateWebhookSecretAction();
    expect(second.secret).not.toBe(first.secret);
    expect(integrations.webhookSecrets()).toEqual([second.secret]);
    expect(store.recentAudit(10).map((e) => e.event)).toEqual(expect.arrayContaining(["webhook_secret_created", "webhook_secret_regenerated"]));
    expect(JSON.stringify(store.recentAudit(10))).not.toContain(second.secret!);
    await actions.removeWebhookSecretAction();
    expect(integrations.webhookSecrets()).toEqual([]);
  });
});

describe("the GitHub App card", () => {
  const render = (app: Parameters<typeof GithubAppCard>[0]["app"], webhookSecretSet = true) => renderToStaticMarkup(createElement(TooltipProvider, null, createElement(GithubAppCard, { app, webhookSecretSet })));

  it("asks for the App ID, the key and the optional name, lists the minimum permissions, and warns what a deployment builds", () => {
    const html = render(null);
    expect(html).toContain("Not set up");
    expect(html).toContain('name="appId"');
    expect(html).toContain('name="privateKey"');
    expect(html).toContain('name="slug"');
    for (const word of ["Contents", "Commit statuses", "Pull requests", "Metadata", "Push"]) expect(html).toContain(word);
    expect(html).toContain("A deployment builds the repository&#x27;s code on the target server");
    expect(html).toContain("Pull requests from forks never");
  });

  it("shows only the App ID and that a key is set once configured, never a field holding the key", () => {
    integrations.saveGithubApp({ appId: "4242", slug: "my-keelson", privateKey: keys.privateKey });
    const html = render(integrations.githubAppSummary());
    expect(html).toContain("Configured");
    expect(html).toContain("4242");
    expect(html).toContain("private key set");
    expect(html).toContain("cannot be shown again");
    expect(html).toContain('href="https://github.com/settings/apps/my-keelson"');
    expect(html).not.toContain('name="privateKey"');
    expect(html).not.toContain("PRIVATE KEY");
    expect(html).toContain("Replace the credentials");
  });

  it("points at the webhook secret when it is missing", () => {
    expect(render({ appId: "1", slug: null, createdAt: 0 }, false)).toContain("The webhook secret is not set up");
  });

  it("is mentioned by the webhook card, which lists the events the triggers need", () => {
    const html = renderToStaticMarkup(createElement(GithubWebhookCard, { url: "https://d.example.com/api/webhooks/github", since: null }));
    expect(html).toContain("GitHub App");
    expect(html).toContain("Workflow runs");
    expect(html).toContain("Pull requests");
  });
});
