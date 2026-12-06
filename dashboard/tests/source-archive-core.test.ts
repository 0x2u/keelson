import { describe, expect, it } from "vitest";
import { githubArchive, githubPublicArchive, githubRepoOf } from "@/lib/source-archive-core";

const SHA = "a".repeat(40);

describe("the archive of a commit", () => {
  it("is the GitHub API tarball of that commit, with the token it was given", () => {
    expect(githubArchive("acme/shop", SHA, "tok")).toEqual({ url: `https://api.github.com/repos/acme/shop/tarball/${SHA}`, token: "tok" });
  });

  it("is refused for a name that is not a repository, a short commit or no token: nothing is guessed", () => {
    expect(githubArchive("acme", SHA, "tok")).toBeUndefined();
    expect(githubArchive("acme/shop/../x", SHA, "tok")).toBeUndefined();
    expect(githubArchive("acme/shop", "abc1234", "tok")).toBeUndefined();
    expect(githubArchive("acme/shop", SHA, "")).toBeUndefined();
  });
});

describe("the archive of a commit of a public repository", () => {
  it("is on the download host, carries no token, and says it is public", () => {
    const source = githubPublicArchive("acme/shop", SHA);
    expect(source).toEqual({ url: `https://codeload.github.com/acme/shop/tar.gz/${SHA}`, public: true });
    expect(source).not.toHaveProperty("token");
  });

  it("is refused for a name that is not a repository or a short commit: nothing is guessed", () => {
    expect(githubPublicArchive("acme", SHA)).toBeUndefined();
    expect(githubPublicArchive("acme/shop/../x", SHA)).toBeUndefined();
    expect(githubPublicArchive("acme/shop", "main")).toBeUndefined();
    expect(githubPublicArchive("acme/shop", "abc1234")).toBeUndefined();
  });
});

describe("the repository of a project", () => {
  it("is read as GitHub unless the file names another provider", () => {
    expect(githubRepoOf({ repo: "acme/shop" })).toBe("acme/shop");
    expect(githubRepoOf({ provider: "github", repo: "acme/shop" })).toBe("acme/shop");
    expect(githubRepoOf({ provider: "gitlab", repo: "acme/shop" })).toBeUndefined();
    expect(githubRepoOf({})).toBeUndefined();
    expect(githubRepoOf(undefined)).toBeUndefined();
  });
});
