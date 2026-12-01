import { createHmac } from "node:crypto";

// The fingerprint of the secret half of a connection: the TypeScript twin of secrets.ExpectedFingerprint
// (agent/internal/secrets/connections.go). The dashboard knows what it pushed to a server and the server's deploy secret, so it
// can compute what that server should hold and compare it with the fingerprint the agent reports: equal is current, different
// is stale. The two must stay byte for byte identical; tests/fingerprint.test.ts pins vectors computed by the Go function.

/** The context the fingerprint key is derived with (fingerprintVersion in Go). */
const VERSION = "keelson/fingerprint/v1";

/** frame(p1..pn): for each part its UTF-8 byte length in decimal, ":", its bytes; then one "\n" after the last. */
function frame(...parts: string[]): Buffer {
  const out: Buffer[] = [];
  for (const part of parts) {
    const bytes = Buffer.from(part, "utf8");
    out.push(Buffer.from(`${bytes.length}:`, "ascii"), bytes);
  }
  out.push(Buffer.from("\n", "ascii"));
  return Buffer.concat(out);
}

/**
 * What a server whose deploy secret is `deploySecret` reports for the connection `name` ("telegram/ops") when it holds
 * exactly `secrets`: the lowercase hex HMAC-SHA256, keyed by HMAC-SHA256(deploySecret, "keelson/fingerprint/v1"), of
 * frame("connection", name) followed by frame(field, value) for each secret field in the order of its UTF-8 bytes (Go
 * sorts strings bytewise; JavaScript's own sort compares UTF-16 units and differs for characters outside the BMP).
 */
export function expectedFingerprint(deploySecret: string, name: string, secrets: Readonly<Record<string, string>>): string {
  const key = createHmac("sha256", deploySecret).update(VERSION).digest();
  const mac = createHmac("sha256", key).update(frame("connection", name));
  const fields = Object.keys(secrets).sort((a, b) => Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8")));
  for (const field of fields) mac.update(frame(field, secrets[field]));
  return mac.digest("hex");
}
