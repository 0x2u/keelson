import { describe, expect, it } from "vitest";
import { commitOf, middleTruncate, splitRef, versionOf, versionText } from "@/lib/image-ref-core";

const D = "ab".repeat(32);

describe("splitRef", () => {
  it("separates the repository from the tag", () => {
    expect(splitRef("ghcr.io/me/web:v1.4.2")).toEqual({ repository: "ghcr.io/me/web", tag: "v1.4.2" });
    expect(splitRef("nginx:alpine")).toEqual({ repository: "nginx", tag: "alpine" });
  });
  it("is not fooled by a registry port", () => {
    expect(splitRef("localhost:5000/web")).toEqual({ repository: "localhost:5000/web" });
    expect(splitRef("localhost:5000/web:v2")).toEqual({ repository: "localhost:5000/web", tag: "v2" });
  });
  it("shortens a digest to 12 characters, alone or after a tag", () => {
    expect(splitRef(`ghcr.io/me/web@sha256:${D}`)).toEqual({ repository: "ghcr.io/me/web", digest: "abababababab" });
    expect(splitRef(`web:v3@sha256:${D}`)).toEqual({ repository: "web", tag: "v3", digest: "abababababab" });
  });
});

describe("versionOf", () => {
  it("is the tag, else the short digest, else latest", () => {
    expect(versionOf("a/b:v3")).toBe("v3");
    expect(versionOf(`a/b@sha256:${D}`)).toBe("abababababab");
    expect(versionOf("a/b")).toBe("latest");
  });
});

describe("the version of files", () => {
  const stamp = "20261224T195710Z-local";
  it("is the moment they were read, as a date, or their commit, and never latest", () => {
    expect(versionOf(stamp)).toBe(stamp);
    expect(versionText(stamp)).toBe("24 Dec 2026, 19:57 UTC");
    expect(versionText("v1.4.2")).toBe("v1.4.2");
    expect(versionOf("a".repeat(40))).toBe("a".repeat(12));
  });
  it("tells the commit an image was built from", () => {
    const sha = "0121b21".padEnd(40, "0");
    expect(commitOf({ version: `keelson-local/web:${sha}` })).toBe(sha);
    expect(commitOf({ version: "nginx:alpine", commit_sha: sha })).toBe(sha);
    expect(commitOf({ version: "nginx:alpine" })).toBeUndefined();
    expect(commitOf({ version: `nginx@sha256:${"ab".repeat(32)}` })).toBeUndefined();
  });
});

describe("middleTruncate", () => {
  it("leaves short text and cuts long text in the middle, keeping both ends", () => {
    expect(middleTruncate("ghcr.io/me/web")).toBe("ghcr.io/me/web");
    const cut = middleTruncate("registry.example.com/team/platform/services/checkout-api", 30);
    expect(cut.length).toBe(30);
    expect(cut.startsWith("registry.")).toBe(true);
    expect(cut.endsWith("checkout-api")).toBe(true);
    expect(cut).toContain("…");
  });
});

describe("deployInput", () => {
  it("is the tag, else the whole digest, else nothing exact", async () => {
    const { deployInput } = await import("@/lib/image-ref-core");
    expect(deployInput("r/web:v3")).toBe("v3");
    expect(deployInput(`r/web@sha256:${D}`)).toBe(`sha256:${D}`);
    expect(deployInput("r/web")).toBe("");
  });
});
