import { describe, expect, it } from "vitest";
import { cleanDomain, installWithDomain } from "@/lib/public-url-help-core";

describe("the domain typed to give the dashboard an address", () => {
  it("accepts what install.sh accepts, lowercased and trimmed", () => {
    expect(cleanDomain("  Keelson.Example.com ")).toBe("keelson.example.com");
    expect(cleanDomain("a-b.example.co.uk")).toBe("a-b.example.co.uk");
  });

  it.each(["", "localhost", "https://keelson.example.com", "keelson.example.com:8443", "keelson.example.com/", ".example.com", "example.com.", "-a.example.com", "a..example.com", "a b.example.com", "x.example.com; rm -rf /"])(
    "refuses %j, as install.sh would",
    (raw) => {
      expect(cleanDomain(raw)).toBeNull();
    },
  );

  it("puts the name in the command, and only a cleaned name can get there", () => {
    expect(installWithDomain("keelson.example.com")).toBe("curl -fsSL https://github.com/0x2u/keelson/releases/latest/download/install.sh | sudo sh -s -- --domain keelson.example.com");
  });
});
