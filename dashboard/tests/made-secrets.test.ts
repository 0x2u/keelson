import { Agent } from "undici";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentClient } from "@/lib/agent";
import { buildsPhp, madeSecret, secretsToMake } from "@/lib/made-secrets-core";
import type { OpsContext } from "@/lib/ops/context";
import { FakeAgent } from "./fake-agent";
import { project } from "./fixtures";

vi.mock("server-only", () => ({}));
const { makeSecrets } = await import("@/lib/ops/made-secrets");

const pool = new Agent();
let fake: FakeAgent;
const audits: unknown[] = [];
const ctx = () => ({ agent: new AgentClient(fake.connection(), pool, "dashboard"), server: { id: "s1", name: "fake-1" }, actor: "dashboard", scope: "config", audit: (e: unknown) => audits.push(e) }) as unknown as OpsContext;
const declares = (secrets: string[]) => (fake.state.projects = [project({ name: "blog", secrets })]);
const sent = () => fake.writes.filter((w) => w.path === "/v2/secrets").map((w) => (typeof w.body === "string" ? JSON.parse(w.body) : w.body));

beforeAll(async () => {
  fake = await FakeAgent.start();
});
afterAll(async () => {
  await pool.close();
  await fake.close();
});
beforeEach(() => {
  fake.requests.length = 0;
  audits.length = 0;
  fake.state.secrets = {} as typeof fake.state.secrets;
});

describe("the secrets that are made for a new project", () => {
  it("are those that only have to be random, never those of a third party", () => {
    const own = ["SECRET_KEY", "JWT_SECRET", "NEXTAUTH_SECRET", "BETTER_AUTH_SECRET", "SESSION_SECRET", "APP_KEY", "DJANGO_SECRET_KEY"];
    const theirs = ["STRIPE_SECRET_KEY", "GITHUB_CLIENT_SECRET", "OPENAI_API_KEY", "APP_SECRET", "SUPABASE_JWT_SECRET", "AWS_SECRET_ACCESS_KEY", "STRIPE_WEBHOOK_SECRET", "SMTP_PASSWORD", "ACCESS_TOKEN"];
    expect(secretsToMake([...own, ...theirs], new Set())).toEqual(own);
    // Of a project in PHP, it is that of Symfony.
    expect(buildsPhp("services:\n  web:\n    build: {preset: php}\n")).toBe(true);
    expect(secretsToMake(["APP_SECRET"], new Set(), true)).toEqual(["APP_SECRET"]);
    expect(secretsToMake(own, new Set(["JWT_SECRET"]))).not.toContain("JWT_SECRET");
  });

  it("are long, and in the form Laravel reads for its key", () => {
    const bytes = Buffer.alloc(32, 255);
    expect(madeSecret("JWT_SECRET", bytes)).toBe("ff".repeat(32));
    expect(Buffer.from(madeSecret("APP_KEY", bytes).replace(/^base64:/, ""), "base64")).toHaveLength(32);
  });

  it("get a value of their own in the project, which no audit line has", async () => {
    declares(["JWT_SECRET", "SESSION_SECRET", "STRIPE_SECRET_KEY"]);
    expect(await makeSecrets(ctx(), "blog", "")).toEqual(["JWT_SECRET", "SESSION_SECRET"]);
    const [{ scope, set }] = sent();
    expect(scope).toBe("project:blog");
    expect(Object.keys(set)).toEqual(["JWT_SECRET", "SESSION_SECRET"]);
    expect(set.JWT_SECRET).toMatch(/^[0-9a-f]{64}$/);
    expect(set.JWT_SECRET).not.toBe(set.SESSION_SECRET);
    expect(JSON.stringify(audits)).not.toContain(set.JWT_SECRET);
  });

  it("are left alone when they have a value: a program would lose what the old one signed or encrypted", async () => {
    declares(["JWT_SECRET", "SECRET_KEY", "SESSION_SECRET"]);
    const at = new Date().toISOString();
    const info = (name: string, scope: string) => ({ name, scope, updated_at: at });
    fake.state.secrets = { "project:blog": [info("JWT_SECRET", "project:blog")], server: [info("SECRET_KEY", "server")], "project:other": [info("SESSION_SECRET", "project:other")] } as unknown as typeof fake.state.secrets;
    expect(await makeSecrets(ctx(), "blog", "")).toEqual(["SESSION_SECRET"]);
  });

  it("write nothing when there is none to make, or no such project", async () => {
    declares(["STRIPE_SECRET_KEY"]);
    expect(await makeSecrets(ctx(), "blog", "")).toEqual([]);
    expect(await makeSecrets(ctx(), "nope", "")).toEqual([]);
    expect(sent()).toEqual([]);
  });
});
