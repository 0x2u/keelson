import { NextResponse } from "next/server";
import { record } from "@/lib/auth/record";
import { startSsoLogin } from "@/lib/session";
import { redirectUri, ssoConfig, startSso } from "@/lib/sso";
import type { SsoProblem } from "@/lib/sso-core";

export const dynamic = "force-dynamic";

const refuse = (problem: SsoProblem) => new NextResponse(null, { status: 303, headers: { location: `/login?sso=${problem}` } });

// The last failure written to the audit log: startSso answers the same one for a while, and anyone can call this route.
let reported: unknown;

/** Public: sends whoever signs in to the identity provider. */
export async function GET() {
  const back = redirectUri();
  const config = ssoConfig();
  if (!config || !back) return refuse("off");
  try {
    const { url, flow } = await startSso(config, back);
    await startSsoLogin(flow);
    return new NextResponse(null, { status: 303, headers: { location: url, "cache-control": "no-store", "referrer-policy": "no-referrer" } });
  } catch (err) {
    if (err !== reported) {
      reported = err;
      await record("sso_failed", err instanceof Error ? err.message : undefined);
    }
    return refuse("unreachable");
  }
}
