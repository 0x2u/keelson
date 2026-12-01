import { describe, expect, it } from "vitest";
import { deploymentWarnings } from "@/lib/deployment-warnings-core";

describe("deploymentWarnings", () => {
  it("says nothing in development", () => {
    expect(deploymentWarnings({ NODE_ENV: "development" })).toEqual([]);
    expect(deploymentWarnings({})).toEqual([]);
  });

  it("warns about an https address behind a proxy nobody trusts", () => {
    const lines = deploymentWarnings({ NODE_ENV: "production", KEELSON_PUBLIC_URL: "https://keelson.example.com" });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("KEELSON_TRUST_PROXY");
  });

  it("is satisfied by a trusted proxy or a client address header", () => {
    const base = { NODE_ENV: "production", KEELSON_PUBLIC_URL: "https://keelson.example.com" };
    expect(deploymentWarnings({ ...base, KEELSON_TRUST_PROXY: "true" })).toEqual([]);
    expect(deploymentWarnings({ ...base, KEELSON_CLIENT_IP_HEADER: "CF-Connecting-IP" })).toEqual([]);
  });

  it("warns about a missing public address unless cookies are knowingly insecure", () => {
    expect(deploymentWarnings({ NODE_ENV: "production" })[0]).toContain("KEELSON_PUBLIC_URL is not set");
    expect(deploymentWarnings({ NODE_ENV: "production", KEELSON_INSECURE_COOKIES: "true" })).toEqual([]);
  });
});
