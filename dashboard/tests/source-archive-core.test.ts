import { describe, expect, it } from "vitest";
import { githubArchive, githubRepoOf } from "@/lib/source-archive-core";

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

describe("the repository of a project", () => {
  it("is read as GitHub unless the file names another provider", () => {
    expect(githubRepoOf({ repo: "acme/shop" })).toBe("acme/shop");
    expect(githubRepoOf({ provider: "github", repo: "acme/shop" })).toBe("acme/shop");
    expect(githubRepoOf({ provider: "gitlab", repo: "acme/shop" })).toBeUndefined();
    expect(githubRepoOf({})).toBeUndefined();
    expect(githubRepoOf(undefined)).toBeUndefined();
  });
});
