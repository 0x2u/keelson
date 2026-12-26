// Where a sign-in ends: the page that was asked for, when there was one. A link in an alert, a commit check or a mail opens a
// page, and signing in on the way must not lose it. The page travels in a short-lived cookie the proxy writes, because a sign-in
// may take several steps (a second factor, a passkey, the identity provider) and only a cookie goes through all of them.

export const RETURN_COOKIE = "keelson_return";
export const RETURN_SECONDS = 15 * 60;

const MAX_LENGTH = 1000;
const BASE = "http://return.invalid";
/** What a sign-in never ends on: the sign-in itself, the pages before there is a session, and everything that is not a page. */
const NOT_PAGES = /^\/(login|welcome|setup|install|api|status)(\/|$)/;

/** The path and query to go to after a sign-in, or "/" when what was remembered is not a page of this dashboard. */
export function returnPath(value: string | null | undefined): string {
  if (!value || value.length > MAX_LENGTH || !value.startsWith("/") || /[\\\u0000-\u001f\u007f]/.test(value)) return "/";
  // Read as a browser reads it: "//host" and its kin name another site.
  const url = URL.canParse(value, BASE) ? new URL(value, BASE) : null;
  if (!url || url.origin !== BASE || url.pathname.startsWith("//") || NOT_PAGES.test(url.pathname)) return "/";
  url.searchParams.delete("hop");
  return `${url.pathname}${url.search}`;
}

/** The sign-in page, told what was asked for; the proxy turns `next` into the cookie. */
export function loginHref(asked: string | null | undefined): string {
  const next = returnPath(asked);
  return next === "/" ? "/login" : `/login?next=${encodeURIComponent(next)}`;
}
