import { describe, expect, it } from "vitest";
import { bech32, keyFile, makeAgeKey } from "@/lib/age-key-core";
import { extractIdentity } from "@/lib/database-restore-core";
import { AGE_RECIPIENT } from "@/lib/service-edit-core";

const bytes = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], (h) => parseInt(h, 16));

describe("a key made in the browser", () => {
  it("is written in bech32, as BIP 173 has it", () => {
    expect(bech32("a", new Uint8Array())).toBe("a12uel5l");
    expect(bech32("split", bytes("c5f38b70305f519bf66d85fb6cf03058f3dde463ecd7918f2dc743918f2d"))).toBe("split1checkupstagehandshakeupstreamerranterredcaperred2y9e3w");
  });

  it("is taken by the forms: the public half for a backup, the whole file for a restore", async () => {
    const key = await makeAgeKey();
    expect(key.recipient).toMatch(AGE_RECIPIENT);
    expect(extractIdentity(keyFile(key, new Date(0)))).toBe(key.identity);
    expect((await makeAgeKey()).recipient).not.toBe(key.recipient);
  });
});

describe("a key of age-keygen", () => {
  it("is post-quantum since age 1.4", () => {
    expect(`age1pq1${"q".repeat(1952)}`).toMatch(AGE_RECIPIENT);
    expect(`age1pq1${"q".repeat(58)}`).not.toMatch(AGE_RECIPIENT);
    const secret = `AGE-SECRET-KEY-PQ-1${"Q".repeat(58)}`;
    expect(extractIdentity(`# public key: age1pq1${"q".repeat(1952)}${secret}`)).toBe(secret);
  });
});
