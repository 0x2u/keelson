import { describe, expect, it } from "vitest";
import { newNonce, sign } from "@/lib/sign";

describe("request signing", () => {
  it("matches the agent's Go implementation byte for byte", () => {
    // The agent's canonical string, cross-checked with openssl.
    expect(sign("0123456789abcdef0123456789abcdef", 1700000000, "nonce-0123456789", "POST", "/v2/artifacts/export", '{"tag":"abc"}')).toBe(
      "7a85545fd11bb99d7150692596e0fd2f38cc680760d479e39dc9ab8d98600684",
    );
  });

  it("covers every component of the request", () => {
    const base = sign("k".repeat(32), 100, "n".repeat(16), "POST", "/v2/a", "body");
    expect(sign("j".repeat(32), 100, "n".repeat(16), "POST", "/v2/a", "body")).not.toBe(base);
    expect(sign("k".repeat(32), 101, "n".repeat(16), "POST", "/v2/a", "body")).not.toBe(base);
    expect(sign("k".repeat(32), 100, "m".repeat(16), "POST", "/v2/a", "body")).not.toBe(base);
    expect(sign("k".repeat(32), 100, "n".repeat(16), "GET", "/v2/a", "body")).not.toBe(base);
    expect(sign("k".repeat(32), 100, "n".repeat(16), "POST", "/v2/b", "body")).not.toBe(base);
    expect(sign("k".repeat(32), 100, "n".repeat(16), "POST", "/v2/a", "Body")).not.toBe(base);
  });

  it("gives every request its own nonce, within the agent's bounds", () => {
    const a = newNonce();
    expect(a).not.toBe(newNonce());
    expect(a.length).toBeGreaterThanOrEqual(8);
    expect(a.length).toBeLessThanOrEqual(64);
  });
});
