import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Commit } from "@/lib/github-core";

class FakeGithubError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

let source: { provider?: string; repo?: string; branch?: string } | undefined;
let tokenError: Error | null = null;
let stored: { token: string } | null = null;
let answer: Commit[] | Error = [];
const asked: { repo: string; branch: string }[] = [];

vi.mock("@/lib/fleet-cache", () => ({ fleetSnapshot: async () => ({ projects: [{ name: "shop", source }] }) }));
vi.mock("@/lib/github-app", () => ({
  installationToken: async () => {
    if (tokenError) throw tokenError;
    return "app-token";
  },
}));
vi.mock("@/lib/integrations", () => ({ githubConnection: () => stored }));
vi.mock("@/lib/github", () => ({
  GithubError: FakeGithubError,
  githubCommits: async (_token: string, repo: string, branch: string) => {
    asked.push({ repo, branch });
    if (answer instanceof Error) throw answer;
    return answer;
  },
}));

const { recentCommits } = await import("@/lib/recent-commits");

const commits: Commit[] = [
  { sha: "a".repeat(40), message: "Fix the cart", author: "Ada", date: "2026-12-05T10:00:00Z", url: "" },
  { sha: "b".repeat(40), message: "Add a page", author: "Grace", date: "2026-12-04T10:00:00Z", url: "" },
];

beforeEach(() => {
  source = { repo: "example/shop", branch: "release" };
  tokenError = null;
  stored = null;
  answer = commits;
  asked.length = 0;
});

describe("recentCommits", () => {
  it("lists the commits of the branch the project's file names", async () => {
    const r = await recentCommits("s1", "shop");
    expect(r).toMatchObject({ status: "ready", repo: "example/shop", branch: "release" });
    expect(r.status === "ready" && r.items.map((c) => c.short)).toEqual(["aaaaaaa", "bbbbbbb"]);
    expect(asked).toEqual([{ repo: "example/shop", branch: "release" }]);
  });

  it("reads main when the file names no branch", async () => {
    source = { repo: "example/shop" };
    await recentCommits("s1", "shop");
    expect(asked[0]?.branch).toBe("main");
  });

  it("offers no list, and says why, for a project with no GitHub repository", async () => {
    for (const s of [undefined, { dir: "/srv/shop" } as never, { provider: "gitlab", repo: "example/shop" }]) {
      source = s;
      expect(await recentCommits("s1", "shop")).toMatchObject({ status: "unavailable", reason: expect.stringContaining("no GitHub repository") });
    }
    expect(asked).toEqual([]);
  });

  it("falls back to the stored token, and without any credential says to connect GitHub", async () => {
    tokenError = new Error("the App is not installed on it");
    stored = { token: "personal" };
    expect((await recentCommits("s1", "shop")).status).toBe("ready");
    stored = null;
    expect(await recentCommits("s1", "shop")).toMatchObject({ status: "unavailable", reason: expect.stringContaining("connect GitHub") });
  });

  it("turns GitHub's refusal into its own sentence, and a network failure into a general one", async () => {
    answer = new FakeGithubError("GitHub does not know this repository, or the token cannot see it.", 404);
    expect(await recentCommits("s1", "shop")).toMatchObject({ status: "unavailable", reason: "GitHub does not know this repository, or the token cannot see it. You can still paste a commit." });
    answer = new FakeGithubError("Could not reach api.github.com.", 0);
    expect(await recentCommits("s1", "shop")).toMatchObject({ status: "unavailable", reason: expect.stringContaining("could not be read from GitHub just now") });
  });
});
