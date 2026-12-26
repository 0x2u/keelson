// A pair of age keys, made in the browser of the person who will keep the secret one: nothing here goes to a server. The same
// pair as `age-keygen -pq=false` makes: X25519, written in bech32.

const ALPHABET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const GENERATOR = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

function polymod(values: readonly number[]): number {
  let sum = 1;
  for (const v of values) {
    const top = sum >>> 25;
    sum = ((sum & 0x1ffffff) << 5) ^ v;
    GENERATOR.forEach((g, i) => {
      if ((top >>> i) & 1) sum ^= g;
    });
  }
  return sum;
}

/** BIP 173, with no limit of length. `prefix` is in lowercase. */
export function bech32(prefix: string, data: Uint8Array): string {
  const words: number[] = [];
  let held = 0;
  let bits = 0;
  for (const byte of data) {
    held = ((held << 8) | byte) & 0xfff;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      words.push((held >>> bits) & 31);
    }
  }
  if (bits > 0) words.push((held << (5 - bits)) & 31);
  const codes = [...prefix].map((c) => c.charCodeAt(0));
  const sum = polymod([...codes.map((c) => c >> 5), 0, ...codes.map((c) => c & 31), ...words, 0, 0, 0, 0, 0, 0]) ^ 1;
  const check = [25, 20, 15, 10, 5, 0].map((shift) => (sum >>> shift) & 31);
  return `${prefix}1${[...words, ...check].map((w) => ALPHABET[w]).join("")}`;
}

export interface AgeKey {
  /** The public key, given to the server. */
  recipient: string;
  /** The secret key, which only its owner has. */
  identity: string;
}

/** Makes a pair. It throws where the browser has no such keys: an old one, or a page that is not served over HTTPS. */
export async function makeAgeKey(): Promise<AgeKey> {
  const pair = (await crypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as CryptoKeyPair;
  const open = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  // PKCS 8 ends with the 32 bytes of the key.
  const secret = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey)).slice(-32);
  return { recipient: bech32("age", open), identity: bech32("age-secret-key-", secret).toUpperCase() };
}

export const KEY_FILE = "keelson-backup-key.txt";

/** The file to keep, as age-keygen writes it: `age -d -i` reads it, and so does the form of a restore. */
export const keyFile = (key: AgeKey, now: Date): string =>
  `# The secret key of your Keelson backups. Without it, no backup can be read. Keep it away from the server.\n# created: ${now.toISOString()}\n# public key: ${key.recipient}\n${key.identity}\n`;
