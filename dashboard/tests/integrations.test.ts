import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { validateFields, validateSecrets, withDashboardTypes } from "@/lib/connections-core";
import { sqliteConnectionStore, type ConnectionStore } from "@/lib/connections-store";
import { openDatabase } from "@/lib/db";
import {
  cloudflareSummary,
  cloudflareToken,
  githubAppCredentials,
  githubAppSummary,
  githubConnection,
  regenerateWebhookSecret,
  removeCloudflare,
  removeGithubApp,
  removeGithubToken,
  removeWebhookSecret,
  saveCloudflare,
  saveGithubApp,
  saveGithubToken,
  webhookSecretSince,
  webhookSecrets,
} from "@/lib/integrations";
import { CONNECTION_TYPES, typeNamed } from "./connection-types";

// GitHub and Cloudflare are connections of the dashboard's scope: these tests read them back through lib/integrations as the
// rest of the dashboard does, and check what the library of connections holds.

const dir = mkdtempSync(path.join(tmpdir(), "keelson-integrations-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let store: ConnectionStore;
beforeEach(() => {
  store = sqliteConnectionStore(openDatabase(path.join(dir, `${Math.random()}.db`)));
});

const PEM = "-----BEGIN RSA PRIVATE KEY-----\nMIIfake\n-----END RSA PRIVATE KEY-----";

describe("the types the dashboard owns", () => {
  const types = withDashboardTypes(CONNECTION_TYPES);

  it("replace the agent's github and cloudflare, keep every other type, and stay of the dashboard's scope", () => {
    expect(types.map((t) => t.name).sort()).toEqual([...CONNECTION_TYPES.map((t) => t.name)].sort());
    expect(types.filter((t) => t.scope === "dashboard").map((t) => t.name).sort()).toEqual(["cloudflare", "github"]);
    expect(types.find((t) => t.name === "telegram")).toBe(typeNamed("telegram"));
  });

  it("are there even when no agent answers: the operator can add GitHub with no server up", () => {
    expect(withDashboardTypes([]).map((t) => t.name)).toEqual(["github", "cloudflare"]);
  });

  it("let a github connection be a token, an App or a webhook secret, each alone, and refuse a field they do not declare", () => {
    const github = types.find((t) => t.name === "github")!;
    expect(validateFields(github, { account: "octo" })).toEqual([]);
    expect(validateSecrets(github, { token: "ghp_x" }, true)).toEqual([]);
    expect(validateSecrets(github, { private_key: PEM, webhook_secret: "w" }, true)).toEqual([]);
    expect(validateFields(github, { app_id: "12x" })).toMatchObject([{ field: "app_id" }]);
    expect(validateFields(github, { nope: "1" })).toMatchObject([{ field: "nope" }]);
    expect(validateSecrets(github, { nope: "1" }, false)).toMatchObject([{ field: "nope" }]);
  });

  it("make the cloudflare token required", () => {
    const cloudflare = types.find((t) => t.name === "cloudflare")!;
    expect(validateSecrets(cloudflare, {}, true)).toMatchObject([{ field: "token" }]);
    expect(validateFields(cloudflare, { account_id: "abc" })).toEqual([]);
  });
});

describe("the GitHub token", () => {
  it("is stored as github/token with its account, encrypted, and read back whole", () => {
    expect(githubConnection(store)).toBeNull();
    saveGithubToken("ghp_secret", "octo", store);
    expect(githubConnection(store)).toEqual({ ref: "github/token", token: "ghp_secret", account: "octo" });
    expect(store.get("github", "token")).toMatchObject({ scope: "dashboard", fields: { account: "octo" }, secretNames: ["token"], assigned: [] });
    expect(JSON.stringify(store.list())).not.toContain("ghp_secret");
  });

  it("is replaced in place, and found under any name the operator gave it", () => {
    saveGithubToken("one", "a", store);
    saveGithubToken("two", "b", store);
    expect(store.list().filter((c) => c.type === "github")).toHaveLength(1);
    expect(githubConnection(store)).toMatchObject({ token: "two", account: "b" });
    store.delete("github", "token");
    store.create({ type: "github", name: "work", scope: "dashboard", fields: { account: "acme" }, secrets: { token: "ghp_work" } });
    expect(githubConnection(store)).toEqual({ ref: "github/work", token: "ghp_work", account: "acme" });
  });

  it("is removed alone", () => {
    saveGithubToken("one", "a", store);
    expect(removeGithubToken(store)).toBe(true);
    expect(removeGithubToken(store)).toBe(false);
    expect(githubConnection(store)).toBeNull();
  });
});

describe("the GitHub App", () => {
  it("is stored as github/<slug>: its ids in the open, its key and its webhook secret encrypted", () => {
    expect(githubAppSummary(store)).toBeNull();
    saveGithubApp({ appId: "4242", slug: "keelson-ab", privateKey: PEM, webhookSecret: "whsec", name: "Keelson ab", owner: { login: "acme", type: "Organization" } }, store);
    expect(githubAppSummary(store)).toMatchObject({ ref: "github/keelson-ab", appId: "4242", slug: "keelson-ab", name: "Keelson ab", owner: { login: "acme", type: "Organization" } });
    expect(githubAppCredentials(store)).toEqual({ appId: "4242", privateKey: PEM });
    expect(webhookSecrets(store)).toEqual(["whsec"]);
    expect(store.get("github", "keelson-ab")).toMatchObject({ fields: { app_id: "4242", app_slug: "keelson-ab", account: "acme" }, secretNames: ["private_key", "webhook_secret"] });
    expect(JSON.stringify(store.list())).not.toContain("MIIfake");
  });

  it("can be entered by hand without a slug or an owner, and is then named after its id", () => {
    saveGithubApp({ appId: "7", slug: null, privateKey: PEM }, store);
    expect(githubAppSummary(store)).toMatchObject({ ref: "github/app-7", appId: "7", slug: null, name: null, owner: null });
    expect(webhookSecrets(store)).toEqual([]);
  });

  it("replaces the previous App and its webhook secret, and says it did", () => {
    expect(saveGithubApp({ appId: "1", slug: "old", privateKey: PEM, webhookSecret: "old-secret" }, store)).toEqual({ replaced: false });
    expect(saveGithubApp({ appId: "2", slug: "new", privateKey: PEM, webhookSecret: "new-secret" }, store)).toEqual({ replaced: true });
    expect(store.list().map((c) => c.name)).toEqual(["new"]);
    expect(webhookSecrets(store)).toEqual(["new-secret"]);
  });

  it("does not take over a connection of the same name: it gets another", () => {
    saveGithubToken("ghp", "me", store);
    store.create({ type: "github", name: "mine", scope: "dashboard", fields: {}, secrets: { token: "ghp_mine" } });
    saveGithubApp({ appId: "3", slug: "mine", privateKey: PEM }, store);
    expect(githubAppSummary(store)!.ref).toBe("github/mine-app");
    expect(store.secrets("github", "mine")).toEqual({ token: "ghp_mine" });
  });

  it("is removed without touching the token or a webhook secret of its own", () => {
    saveGithubToken("ghp", "me", store);
    const manual = regenerateWebhookSecret(store);
    saveGithubApp({ appId: "1", slug: "app", privateKey: PEM, webhookSecret: "app-secret" }, store);
    expect(removeGithubApp(store)).toBe(true);
    expect(githubAppSummary(store)).toBeNull();
    expect(webhookSecrets(store)).toEqual([manual]);
    expect(githubConnection(store)).not.toBeNull();
    expect(removeGithubApp(store)).toBe(false);
  });
});

describe("the webhook secret", () => {
  it("is generated once as github/webhook, replaced by a rotation, and removed", () => {
    expect(webhookSecretSince(store)).toBeNull();
    const first = regenerateWebhookSecret(store);
    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(webhookSecrets(store)).toEqual([first]);
    const second = regenerateWebhookSecret(store);
    expect(second).not.toBe(first);
    expect(webhookSecrets(store)).toEqual([second]);
    expect(webhookSecretSince(store)).not.toBeNull();
    expect(removeWebhookSecret(store)).toBe(true);
    expect(webhookSecrets(store)).toEqual([]);
  });

  it("is believed from every connection that holds one, the App's and the manual one", () => {
    saveGithubApp({ appId: "1", slug: "app", privateKey: PEM, webhookSecret: "from-github" }, store);
    const manual = regenerateWebhookSecret(store);
    expect(webhookSecrets(store).sort()).toEqual([manual, "from-github"].sort());
  });
});

describe("the Cloudflare token", () => {
  it("is stored as cloudflare/default with what Cloudflare says of it, and never shown", () => {
    expect(cloudflareSummary(store)).toBeNull();
    expect(cloudflareToken(store)).toBeNull();
    saveCloudflare("cf-secret", { tokenId: "tok1", expiresOn: "2027-01-01T00:00:00Z" }, store);
    expect(cloudflareSummary(store)).toMatchObject({ ref: "cloudflare/default", tokenId: "tok1", expiresOn: "2027-01-01T00:00:00Z" });
    expect(cloudflareToken(store)).toBe("cf-secret");
    expect(JSON.stringify(cloudflareSummary(store))).not.toContain("cf-secret");
    expect(JSON.stringify(store.list())).not.toContain("cf-secret");
  });

  it("replaces the token and what was known of the old one, and keeps a field the operator added", () => {
    saveCloudflare("one", { tokenId: "tok1", expiresOn: "2027-01-01T00:00:00Z" }, store);
    store.update("cloudflare", "default", { fields: { ...store.get("cloudflare", "default")!.fields, account_id: "acct" } });
    saveCloudflare("two", { tokenId: null, expiresOn: null }, store);
    expect(cloudflareToken(store)).toBe("two");
    expect(cloudflareSummary(store)).toMatchObject({ tokenId: null, expiresOn: null });
    expect(store.get("cloudflare", "default")!.fields).toEqual({ account_id: "acct" });
  });

  it("is removed", () => {
    saveCloudflare("one", { tokenId: null, expiresOn: null }, store);
    expect(removeCloudflare(store)).toBe(true);
    expect(removeCloudflare(store)).toBe(false);
    expect(cloudflareToken(store)).toBeNull();
  });
});
