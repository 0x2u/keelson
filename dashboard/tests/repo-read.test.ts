import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/integrations", () => ({ githubAppSummary: () => null, githubConnection: () => null }));
vi.mock("@/lib/github-app", () => ({ GithubAppError: class GithubAppError extends Error { status = 0 }, installationToken: async () => "x" }));
const { RepoReadError, headOf, readRepo } = await import("@/lib/repo-read");

const SHA = "c".repeat(40);

/** A fake GitHub: the API (repository, tree, branches, commits), the raw host, and a record of every request. */
function github(files: Record<string, string>, over: Record<string, { status: number; headers?: Record<string, string> }> = {}, opts: { branches?: string[]; isPrivate?: boolean } = {}) {
  const asked: { host: string; path: string; auth: string | undefined; accept: string }[] = [];
  const branches = opts.branches ?? ["main", "dev", "feature/x"];
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const u = new URL(url);
    const h = init.headers as Record<string, string>;
    asked.push({ host: u.host, path: decodeURIComponent(u.pathname) + u.search, auth: h.Authorization, accept: h.Accept });
    const key = u.host + decodeURIComponent(u.pathname);
    const o = over[key] ?? over[u.pathname];
    if (o) return new Response("{}", { status: o.status, headers: o.headers });
    const path = decodeURIComponent(u.pathname);
    if (u.host === "raw.githubusercontent.com") {
      const m = /^\/acme\/shop\/refs\/(?:heads|tags)\/[^/]+(?:\/[^/]+)*?\/(.+)$/.exec(path) ?? /^\/acme\/shop\/(?:[0-9a-f]{40})\/(.+)$/.exec(path);
      const p = m?.[1] ?? "";
      return p in files ? new Response(files[p]) : new Response("404", { status: 404 });
    }
    if (path === "/repos/acme/shop") return Response.json({ default_branch: "main", private: opts.isPrivate ?? false });
    const tree = /^\/repos\/acme\/shop\/git\/trees\/(.+)$/.exec(path);
    if (tree) {
      const ref = tree[1];
      if (!branches.includes(ref) && ref !== "v1.0.0" && ref !== SHA) return new Response("{}", { status: 404 });
      return Response.json({ tree: [...Object.keys(files).map((p) => ({ path: p, type: "blob", size: files[p].length })), { path: "src", type: "tree" }], truncated: false });
    }
    const branch = /^\/repos\/acme\/shop\/branches\/(.+)$/.exec(path);
    if (branch) return branches.includes(branch[1]) ? Response.json({ name: branch[1] }) : new Response("{}", { status: 404 });
    const commit = /^\/repos\/acme\/shop\/commits\/(.+)$/.exec(path);
    if (commit) return Response.json({ sha: SHA, commit: { message: "m", author: { name: "a", date: "2026-01-02T03:04:05Z" } } });
    const prefix = "/repos/acme/shop/contents/";
    if (path.startsWith(prefix)) {
      const p = path.slice(prefix.length);
      return p in files ? new Response(files[p]) : new Response("{}", { status: 404 });
    }
    return new Response("{}", { status: 404 });
  };
  return { fetch, asked };
}

const anon = (gh: ReturnType<typeof github>, now = () => Date.parse("2026-01-01T00:00:00Z")) => ({ fetch: gh.fetch, token: async () => null, now });
const apiCalls = (gh: ReturnType<typeof github>) => gh.asked.filter((a) => a.host === "api.github.com");

describe("readRepo with a connection", () => {
  it("lists the files of the default branch and reads only the manifests that exist, as raw text with the token", async () => {
    const gh = github({ "package.json": '{"name":"x"}', "src/a.ts": "x", Dockerfile: "FROM node" }, {}, { isPrivate: true });
    const r = await readRepo("https://github.com/acme/shop", undefined, { fetch: gh.fetch, token: async () => "tok" });
    expect(r).toMatchObject({ repo: "acme/shop", branch: "main", defaultBranch: "main", ref: { name: "main", kind: "branch" }, anonymous: false, private: true, truncated: false });
    expect([...r.snapshot.files].sort()).toEqual(["Dockerfile", "package.json", "src/a.ts"]);
    expect(Object.keys(r.snapshot.texts).sort()).toEqual(["Dockerfile", "package.json"]);
    const content = gh.asked.filter((a) => a.path.includes("/contents/"));
    expect(content).toHaveLength(2);
    expect(content.every((a) => a.host === "api.github.com" && a.auth === "Bearer tok" && a.accept === "application/vnd.github.raw+json")).toBe(true);
    expect(gh.asked.some((a) => a.host === "raw.githubusercontent.com")).toBe(false);
  });

  it("reads another branch the same way, and sends the token on every request", async () => {
    const gh = github({ "index.html": "<html>" });
    const r = await readRepo("acme/shop", "dev", { fetch: gh.fetch, token: async () => "tok" });
    expect(r).toMatchObject({ branch: "dev", ref: { name: "dev", kind: "branch" } });
    expect(gh.asked.every((a) => a.auth === "Bearer tok")).toBe(true);
  });
});

describe("readRepo as the public", () => {
  it("spends two API requests for the default branch, reads the manifests from the raw host and sends no credential", async () => {
    const gh = github({ "package.json": '{"name":"x"}', "src/a.ts": "x", Dockerfile: "FROM node" });
    const r = await readRepo("acme/shop", undefined, anon(gh));
    expect(r).toMatchObject({ repo: "acme/shop", branch: "main", ref: { name: "main", kind: "branch" }, anonymous: true, private: false });
    expect(Object.keys(r.snapshot.texts).sort()).toEqual(["Dockerfile", "package.json"]);
    expect(apiCalls(gh).map((a) => a.path)).toEqual(["/repos/acme/shop", "/repos/acme/shop/git/trees/main?recursive=1"]);
    const raw = gh.asked.filter((a) => a.host === "raw.githubusercontent.com");
    expect(raw.map((a) => a.path).sort()).toEqual(["/acme/shop/refs/heads/main/Dockerfile", "/acme/shop/refs/heads/main/package.json"]);
    expect(gh.asked.every((a) => a.auth === undefined)).toBe(true);
  });

  it("tells a branch from a tag with one more request, and a full commit without any", async () => {
    const files = { Dockerfile: "FROM node" };
    const branch = github(files);
    expect(await readRepo("acme/shop", "dev", anon(branch))).toMatchObject({ branch: "dev", ref: { name: "dev", kind: "branch" } });
    expect(apiCalls(branch).map((a) => a.path)).toContain("/repos/acme/shop/branches/dev");

    const nested = github(files);
    expect(await readRepo("acme/shop@feature/x", undefined, anon(nested))).toMatchObject({ branch: "feature/x", ref: { kind: "branch" } });
    expect(nested.asked.find((a) => a.host === "raw.githubusercontent.com")?.path).toBe("/acme/shop/refs/heads/feature/x/Dockerfile");

    const tag = github(files);
    const t = await readRepo("acme/shop", "v1.0.0", anon(tag));
    expect(t).toMatchObject({ branch: "main", defaultBranch: "main", ref: { name: "v1.0.0", kind: "tag" } });
    expect(tag.asked.find((a) => a.host === "raw.githubusercontent.com")?.path).toBe("/acme/shop/refs/tags/v1.0.0/Dockerfile");

    const named = github(files);
    expect(await readRepo("https://github.com/acme/shop/releases/tag/v1.0.0", undefined, anon(named))).toMatchObject({ ref: { name: "v1.0.0", kind: "tag" } });
    expect(apiCalls(named).some((a) => a.path.includes("/branches/"))).toBe(false);

    const commit = github(files);
    const c = await readRepo(`https://github.com/acme/shop/commit/${SHA}`, undefined, anon(commit));
    expect(c).toMatchObject({ branch: "main", ref: { name: SHA, kind: "commit" } });
    expect(apiCalls(commit)).toHaveLength(2);
    expect(commit.asked.find((a) => a.host === "raw.githubusercontent.com")?.path).toBe(`/acme/shop/${SHA}/Dockerfile`);
  });

  it("reads the branch a github.com address names", async () => {
    const gh = github({ "index.html": "<html>" });
    expect(await readRepo("https://github.com/acme/shop/tree/dev", undefined, anon(gh))).toMatchObject({ branch: "dev" });
    // The Branch field wins over what the address says.
    expect(await readRepo("https://github.com/acme/shop/tree/dev", "main", anon(github({})))).toMatchObject({ branch: "main" });
  });

  it("says a repository that is not shown is private or does not exist, and what to do", async () => {
    const gh = github({}, { "/repos/acme/shop": { status: 404 } });
    await expect(readRepo("acme/shop", undefined, anon(gh))).rejects.toMatchObject({
      status: 404,
      message: "This repository is private or does not exist. Connect GitHub to use a private repository.",
    });
    expect(gh.asked).toHaveLength(1);
  });

  it("says a branch that is not there is not there", async () => {
    await expect(readRepo("acme/shop", "nope", anon(github({})))).rejects.toMatchObject({ status: 404, message: "That branch, tag or commit does not exist in this repository." });
  });

  it("says when the anonymous limit is used up and when it resets", async () => {
    const reset = String(Date.parse("2026-01-01T00:00:00Z") / 1000 + 23 * 60);
    const limited = github({}, { "/repos/acme/shop": { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset } } });
    await expect(readRepo("acme/shop", undefined, anon(limited))).rejects.toMatchObject({
      status: 403,
      message: "GitHub allows only 60 anonymous requests an hour from this server and they are used up: try again in 23 minutes, or connect GitHub to lift the limit.",
    });
    const tooMany = github({}, { "/repos/acme/shop": { status: 429 } });
    await expect(readRepo("acme/shop", undefined, anon(tooMany))).rejects.toThrow(/try again later, or connect GitHub/);
    // The raw host's own limit is as clear, and not swallowed as a missing file.
    const raw = github({ "package.json": "{}" }, { "raw.githubusercontent.com/acme/shop/refs/heads/main/package.json": { status: 429 } });
    await expect(readRepo("acme/shop", undefined, anon(raw))).rejects.toThrow(/anonymous requests/);
  });

  it("does without a manifest that cannot be read", async () => {
    const gh = github({ "package.json": "{}" }, { "raw.githubusercontent.com/acme/shop/refs/heads/main/package.json": { status: 404 } });
    const r = await readRepo("acme/shop", undefined, anon(gh));
    expect(r.snapshot.texts).toEqual({});
  });

  it("says what is wrong with what was typed, before asking GitHub anything", async () => {
    const gh = github({});
    await expect(readRepo("nope", undefined, anon(gh))).rejects.toThrow(/owner\/name/);
    await expect(readRepo("acme/shop", "a..b", anon(gh))).rejects.toThrow(/valid branch/);
    await expect(readRepo("https://evil.example/acme/shop", undefined, anon(gh))).rejects.toThrow(/owner\/name/);
    expect(gh.asked).toHaveLength(0);
    await expect(readRepo("acme/shop", undefined, { fetch: async () => { throw new Error("offline"); }, token: async () => null })).rejects.toThrow(/Could not reach api\.github\.com/);
  });
});

describe("readRepo errors through a connection", () => {
  it("keeps the connected messages", async () => {
    const deps = (over: Record<string, { status: number }> = {}) => ({ fetch: github({}, over).fetch, token: async () => "tok" });
    await expect(readRepo("acme/shop", undefined, deps({ "/repos/acme/shop": { status: 404 } }))).rejects.toThrow(/connection cannot see it/);
    await expect(readRepo("acme/shop", undefined, deps({ "/repos/acme/shop": { status: 403 } }))).rejects.toBeInstanceOf(RepoReadError);
    await expect(readRepo("acme/shop", undefined, deps({ "/repos/acme/shop": { status: 401 } }))).rejects.toThrow(/rejected the connection's token/);
  });
});

describe("headOf", () => {
  it("reads the head of a branch in one request, as the public when nothing is connected", async () => {
    const gh = github({});
    expect(await headOf("acme/shop", "dev", anon(gh))).toEqual({ sha: SHA, committedAt: "2026-01-02T03:04:05Z" });
    expect(gh.asked).toEqual([{ host: "api.github.com", path: "/repos/acme/shop/commits/dev", auth: undefined, accept: "application/vnd.github+json" }]);
  });

  it("reads the default branch when the file names none, and sends the connection's token when there is one", async () => {
    const gh = github({});
    await headOf("acme/shop", undefined, { fetch: gh.fetch, token: async () => "tok" });
    expect(gh.asked[0]).toMatchObject({ path: "/repos/acme/shop/commits/HEAD", auth: "Bearer tok" });
  });

  it("explains a branch that is gone and a limit that is used up", async () => {
    await expect(headOf("acme/shop", "dev", anon(github({}, { "/repos/acme/shop/commits/dev": { status: 404 } })))).rejects.toThrow(/private or does not exist any more/);
    await expect(headOf("acme/shop", "dev", anon(github({}, { "/repos/acme/shop/commits/dev": { status: 429 } })))).rejects.toThrow(/anonymous requests/);
    await expect(headOf("acme/shop", "a..b", anon(github({})))).rejects.toThrow(/valid branch/);
  });
});
