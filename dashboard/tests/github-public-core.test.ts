import { describe, expect, it } from "vitest";
import { rawFileUrl, readFailureMessage, waitText } from "@/lib/github-public-core";

const NOW = Date.parse("2026-01-01T00:00:00Z");
const base = { authenticated: false, subject: "repository" as const, now: NOW };

describe("how long to wait", () => {
  it("rounds the reset up to whole minutes, and prefers retry-after", () => {
    expect(waitText({ reset: String(NOW / 1000 + 23 * 60 - 10), now: NOW })).toBe("in 23 minutes");
    expect(waitText({ reset: String(NOW / 1000 + 20), now: NOW })).toBe("in a minute");
    expect(waitText({ reset: String(NOW / 1000 + 3600), retryAfter: "120", now: NOW })).toBe("in 2 minutes");
  });
  it("says later when GitHub did not say", () => {
    expect(waitText({ now: NOW })).toBe("later");
    expect(waitText({ reset: "soon", now: NOW })).toBe("later");
  });
});

describe("why an anonymous read failed", () => {
  it("is one sentence that says what to do", () => {
    expect(readFailureMessage({ ...base, status: 404 })).toBe("This repository is private or does not exist. Connect GitHub to use a private repository.");
    expect(readFailureMessage({ ...base, status: 404, subject: "ref" })).toBe("That branch, tag or commit does not exist in this repository.");
    expect(readFailureMessage({ ...base, status: 403, remaining: "0", reset: String(NOW / 1000 + 600) })).toBe(
      "GitHub allows only 60 anonymous requests an hour from this server and they are used up: try again in 10 minutes, or connect GitHub to lift the limit.",
    );
    expect(readFailureMessage({ ...base, status: 429 })).toContain("try again later");
    expect(readFailureMessage({ ...base, status: 403, remaining: "12" })).toContain("without a connection");
    expect(readFailureMessage({ ...base, status: 500 })).toBeNull();
  });

  it("leaves the connected path's own messages alone, except for a ref that is not there", () => {
    expect(readFailureMessage({ ...base, authenticated: true, status: 404 })).toBeNull();
    expect(readFailureMessage({ ...base, authenticated: true, status: 403 })).toBeNull();
    expect(readFailureMessage({ ...base, authenticated: true, status: 404, subject: "ref" })).toBe("That branch, tag or commit does not exist in this repository.");
  });
});

describe("the raw address of a file", () => {
  it("names the ref the way the host expects and encodes every segment", () => {
    expect(rawFileUrl("acme/shop", { name: "main", kind: "branch" }, "package.json")).toBe("https://raw.githubusercontent.com/acme/shop/refs/heads/main/package.json");
    expect(rawFileUrl("acme/shop", { name: "feature/x y", kind: "branch" }, "apps/a b/Dockerfile")).toBe("https://raw.githubusercontent.com/acme/shop/refs/heads/feature/x%20y/apps/a%20b/Dockerfile");
    expect(rawFileUrl("acme/shop", { name: "v1.0.0", kind: "tag" }, "Dockerfile")).toBe("https://raw.githubusercontent.com/acme/shop/refs/tags/v1.0.0/Dockerfile");
    expect(rawFileUrl("acme/shop", { name: "a".repeat(40), kind: "commit" }, "Dockerfile")).toBe(`https://raw.githubusercontent.com/acme/shop/${"a".repeat(40)}/Dockerfile`);
  });
});
