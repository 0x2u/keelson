import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/integrations", () => ({ githubAppSummary: () => null, githubConnection: () => null }));
vi.mock("@/lib/github-app", () => ({ GithubAppError: class GithubAppError extends Error { status = 0 }, installationToken: async () => "x" }));
const { RepoReadError, readRepo } = await import("@/lib/repo-read");

/** A fake GitHub: the tree of files, their texts, and a record of every request. */
function github(files: Record<string, string>, over: Record<string, number> = {}) {
  const asked: { path: string; auth: string | undefined; accept: string }[] = [];
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const u = new URL(url);
    const h = init.headers as Record<string, string>;
    asked.push({ path: u.pathname + u.search, auth: h.Authorization, accept: h.Accept });
    if (over[u.pathname]) return new Response("{}", { status: over[u.pathname] });
    if (u.pathname === "/repos/acme/shop") return Response.json({ default_branch: "main", private: true });
    if (u.pathname === "/repos/acme/shop/git/trees/main" || u.pathname === "/repos/acme/shop/git/trees/dev") return Response.json({ tree: [...Object.keys(files).map((path) => ({ path, type: "blob", size: files[path].length })), { path: "src", type: "tree" }], truncated: false });
    const prefix = "/repos/acme/shop/contents/";
    if (u.pathname.startsWith(prefix)) {
      const p = decodeURIComponent(u.pathname.slice(prefix.length));
      return p in files ? new Response(files[p]) : new Response("{}", { status: 404 });
    }
    return new Response("{}", { status: 404 });
  };
  return { fetch, asked };
}

describe("readRepo", () => {
  it("lists the files of the default branch and reads only the manifests that exist, as raw text with the token", async () => {
    const gh = github({ "package.json": '{"name":"x"}', "src/a.ts": "x", Dockerfile: "FROM node" });
    const r = await readRepo("https://github.com/acme/shop", undefined, { fetch: gh.fetch, token: async () => "tok" });
    expect(r).toMatchObject({ repo: "acme/shop", branch: "main", defaultBranch: "main", private: true, truncated: false });
    expect([...r.snapshot.files].sort()).toEqual(["Dockerfile", "package.json", "src/a.ts"]);
    expect(Object.keys(r.snapshot.texts).sort()).toEqual(["Dockerfile", "package.json"]);
    const content = gh.asked.filter((a) => a.path.includes("/contents/"));
    expect(content).toHaveLength(2);
    expect(content.every((a) => a.auth === "Bearer tok" && a.accept === "application/vnd.github.raw+json")).toBe(true);
  });

  it("reads another branch, and reads as the public without a connection", async () => {
    const gh = github({ "index.html": "<html>" });
    const r = await readRepo("acme/shop", "dev", { fetch: gh.fetch, token: async () => null });
    expect(r.branch).toBe("dev");
    expect(gh.asked.every((a) => a.auth === undefined)).toBe(true);
  });

  it("says what is wrong: not a repository, a bad branch, a repository GitHub does not show, a refusal", async () => {
    const deps = (over: Record<string, number> = {}) => ({ fetch: github({}, over).fetch, token: async () => null });
    await expect(readRepo("nope", undefined, deps())).rejects.toThrow(/owner\/name/);
    await expect(readRepo("acme/shop", "a..b", deps())).rejects.toThrow(/branch/);
    await expect(readRepo("acme/shop", undefined, deps({ "/repos/acme/shop": 404 }))).rejects.toMatchObject({ status: 404 });
    await expect(readRepo("acme/shop", undefined, deps({ "/repos/acme/shop": 403 }))).rejects.toBeInstanceOf(RepoReadError);
  });
});
