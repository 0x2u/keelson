import { createHash, createHmac, randomBytes } from "node:crypto";

/**
 * Signs a request for the agent: the hex HMAC-SHA256, keyed with the deploy
 * secret, of
 *
 *   <unix timestamp> \n <nonce> \n <METHOD> \n <request URI with query> \n <hex sha256 of body>
 *
 * This must stay byte-for-byte identical to Sign in agent/internal/api/signed.go. The nonce is what makes two identical
 * writes of the same second two different signatures (a double click is not a replay).
 */
export function sign(secret: string, timestamp: number, nonce: string, method: string, requestUri: string, body: string): string {
  const bodyHash = createHash("sha256").update(body).digest("hex");
  return createHmac("sha256", secret).update(`${timestamp}\n${nonce}\n${method}\n${requestUri}\n${bodyHash}`).digest("hex");
}

/** A nonce for one request: 16 random bytes in hex, which no other request shares. */
export function newNonce(): string {
  return randomBytes(16).toString("hex");
}
