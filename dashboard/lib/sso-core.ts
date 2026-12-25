// Signing in with an organization's own identity provider, over OpenID Connect: the parts that are only data. The
// authorization code flow with PKCE, a state and a nonce; the ID token is verified in lib/sso.ts.

export interface SsoInput {
  /** What the button on the sign-in page says after "Continue with". */
  name: string;
  /** The provider's address, as its documentation calls it: the issuer. */
  issuer: string;
  clientId: string;
  /** Empty keeps the stored one. */
  clientSecret: string;
  /** Members sign in this way only: their passwords and passkeys no longer open a session. The owner's always does. */
  only: boolean;
  /** Take the provider's word for an address it does not mark as verified. */
  trustEmail: boolean;
}

export type SsoErrors = Partial<Record<keyof SsoInput, string>>;

export type SsoValues = Omit<SsoInput, "clientSecret"> & { clientSecret: string | null };

const PLAIN_TEXT = /^[^\u0000-\u001f\u007f]+$/;

/** An address the provider is asked at: https, or http where the dashboard itself is served over plain http (a test on one's own machine). */
export function providerUrl(raw: unknown, plainHttp: boolean): URL | null {
  if (typeof raw !== "string" || raw.length > 2000) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" && !(plainHttp && url.protocol === "http:")) return null;
    return url.username || url.password || url.hash ? null : url;
  } catch {
    return null;
  }
}

/** Checks what the form sent. `stored` says a client secret is already kept. */
export function checkSso(input: SsoInput, stored: boolean, plainHttp: boolean): { ok: true; value: SsoValues } | { ok: false; errors: SsoErrors } {
  const errors: SsoErrors = {};
  const name = input.name.trim();
  if (name === "") errors.name = "Enter the name people know it by";
  else if (name.length > 40 || !PLAIN_TEXT.test(name)) errors.name = "40 characters at most, on one line";
  const issuer = input.issuer.trim().replace(/\/\.well-known\/openid-configuration$/, "");
  const url = providerUrl(issuer, plainHttp);
  if (issuer === "") errors.issuer = "Enter the provider's address";
  else if (!url || url.search) errors.issuer = "An https address, such as https://accounts.google.com";
  const clientId = input.clientId.trim();
  if (clientId === "") errors.clientId = "Enter the client ID";
  else if (clientId.length > 300 || !PLAIN_TEXT.test(clientId)) errors.clientId = "That is not a client ID";
  const clientSecret = input.clientSecret.trim();
  if (clientSecret === "" && !stored) errors.clientSecret = "Enter the client secret";
  else if (clientSecret.length > 1000) errors.clientSecret = "That is too long for a client secret";
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: { name, issuer, clientId, clientSecret: clientSecret || null, only: input.only === true, trustEmail: input.trustEmail === true } };
}

export interface Provider {
  issuer: string;
  authorization: string;
  token: string;
  jwks: string;
  userinfo?: string;
  /** How the client secret is sent: in the Authorization header unless the provider only takes it in the body. */
  secretInBody: boolean;
  /** The provider says which issuer answered (RFC 9207). */
  namesIssuer: boolean;
}

const slashless = (s: string): string => s.replace(/\/+$/, "");

export const discoveryUrl = (issuer: string): string => `${slashless(issuer)}/.well-known/openid-configuration`;

/** The provider as it describes itself, or what is wrong with the description. */
export function readDiscovery(issuer: string, doc: unknown, plainHttp: boolean): Provider | { error: string } {
  const d = (typeof doc === "object" && doc !== null ? doc : {}) as Record<string, unknown>;
  if (typeof d.issuer !== "string") return { error: "That address does not describe an OpenID Connect provider." };
  // A final slash is all that may differ: an ID token carries the provider's own spelling.
  if (slashless(d.issuer) !== slashless(issuer)) return { error: `The provider calls itself ${d.issuer.slice(0, 200)}: use that address${d.issuer.includes("{") ? ", with your own tenant in it" : ""}.` };
  const [authorization, token, jwks] = [d.authorization_endpoint, d.token_endpoint, d.jwks_uri].map((u) => providerUrl(u, plainHttp)?.href);
  if (!authorization || !token || !jwks) return { error: "The provider does not say where to sign in, or not with https addresses." };
  const methods = Array.isArray(d.token_endpoint_auth_methods_supported) ? d.token_endpoint_auth_methods_supported : ["client_secret_basic"];
  return {
    issuer: d.issuer,
    authorization,
    token,
    jwks,
    userinfo: providerUrl(d.userinfo_endpoint, plainHttp)?.href,
    secretInBody: !methods.includes("client_secret_basic") && methods.includes("client_secret_post"),
    namesIssuer: d.authorization_response_iss_parameter_supported === true,
  };
}

/** What is remembered between sending someone to the provider and their return. */
export interface SsoFlow {
  state: string;
  nonce: string;
  verifier: string;
}

export function authorizationUrl(p: Pick<Provider, "authorization">, clientId: string, redirectUri: string, flow: Pick<SsoFlow, "state" | "nonce">, challenge: string): string {
  const url = new URL(p.authorization);
  const params = { response_type: "code", client_id: clientId, redirect_uri: redirectUri, scope: "openid email profile", state: flow.state, nonce: flow.nonce, code_challenge: challenge, code_challenge_method: "S256" };
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return url.href;
}

export interface Identity {
  issuer: string;
  subject: string;
  /** The address, when the provider stands behind it. */
  email: string | null;
  /** It gave one, but does not say that it checked it. */
  unverified: boolean;
}

/** Who the provider says this is. An address it does not say it checked is not one: anyone could have typed it there. */
export function identityOf(issuer: string, subject: string, claims: Record<string, unknown>, trustEmail: boolean): Identity {
  const email = typeof claims.email === "string" && claims.email.length <= 320 ? claims.email.trim().toLowerCase() : "";
  // Some providers send the flag as text.
  const verified = claims.email_verified === true || claims.email_verified === "true" || (trustEmail && claims.email_verified === undefined);
  return { issuer, subject, email: email !== "" && verified ? email : null, unverified: email !== "" && !verified };
}

/** Why a sign-in through the provider did not end in a session: what /login says. */
export const SSO_PROBLEMS = {
  off: "Single sign-on is not set up on this dashboard.",
  expired: "That sign-in took too long, or was started in another browser. Try again.",
  denied: "The provider did not sign you in.",
  failed: "The provider's answer could not be checked. An admin finds the reason in the activity of the dashboard.",
  unreachable: "The provider does not answer. Try again in a moment.",
  unknown: "No account here is yours yet. Ask an admin to add one with your email address.",
  unverified: "The provider does not say that your email address is verified, so it cannot be matched to an account.",
  taken: "The account with your address is tied to another identity at the provider. Ask an admin.",
  disabled: "Your account is disabled.",
  busy: "Too many failed attempts. Try again in a few minutes.",
} as const;

export type SsoProblem = keyof typeof SSO_PROBLEMS;

export const isSsoProblem = (raw: unknown): raw is SsoProblem => typeof raw === "string" && Object.hasOwn(SSO_PROBLEMS, raw);
