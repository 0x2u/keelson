// The secrets of a new project that nobody has to give: a program signs its sessions or its tokens with them, and only asks that
// they are random. Those of a third party (an API key, the secret of a GitHub application) are never guessed. Pure.

/** What signs or encrypts for the program alone, by the names the usual frameworks give it. */
const OWN = /^(?:APP_KEY|SECRET|SECRET_KEY|SECRET_KEY_BASE|(?:DJANGO|FLASK|RAILS|FASTAPI|FASTIFY|PAYLOAD)_SECRET(?:_KEY)?|(?:NEXT_?AUTH|AUTH|BETTER_AUTH|AUTHJS|JWT|JWT_ACCESS|JWT_REFRESH|JWT_ACCESS_TOKEN|JWT_REFRESH_TOKEN|ACCESS_TOKEN|REFRESH_TOKEN|SESSION|COOKIE|CSRF|HASH)_SECRET(?:_KEY)?|JWT_KEY|SESSION_KEY|SESSION_PASSWORD|COOKIE_KEY|COOKIE_PASSWORD|NUXT_SESSION_PASSWORD)$/;

/** The names of `declared` that can be made: they only have to be random, and have no value yet. */
export const secretsToMake = (declared: readonly string[], known: ReadonlySet<string>): string[] => declared.filter((name) => OWN.test(name) && !known.has(name));

/** The value of a secret, from 32 random bytes. Laravel wants its key in base64, and says so in it. */
export const madeSecret = (name: string, bytes: Buffer): string => (name === "APP_KEY" ? `base64:${bytes.toString("base64")}` : bytes.toString("hex"));

/** What is said of them once the project is created. */
export const madeNotice = (names: readonly string[]): string => `${names.join(", ")}: made for you, since ${names.length === 1 ? "it" : "they"} only had to be random.`;
