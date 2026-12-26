import { NextResponse } from "next/server";
import { accountOfIdentity } from "@/lib/accounts";
import { record } from "@/lib/auth/record";
import { clearLoginFailures, isLoginBlocked, recordLoginFailure } from "@/lib/auth/store";
import { HOP_HEADERS, hopHtml } from "@/lib/same-site-hop";
import { clientInfo, createSession, takeAskedPage, takeSsoFlow } from "@/lib/session";
import { SsoError, finishSso, redirectUri, ssoConfig } from "@/lib/sso";
import type { SsoProblem } from "@/lib/sso-core";

export const dynamic = "force-dynamic";

const refuse = (problem: SsoProblem) => new NextResponse(null, { status: 303, headers: { location: `/login?sso=${problem}`, "referrer-policy": "no-referrer" } });

/**
 * Public: where the identity provider sends people back. The answer counts only in the browser that asked (the state is in its
 * cookie), once, and the session is that of the account the provider's identity is tied to, or whose address it vouches for.
 */
export async function GET(request: Request) {
  const { ip } = await clientInfo();
  const back = redirectUri();
  const config = ssoConfig();
  if (!config || !back) return refuse("off");
  const params = new URL(request.url).searchParams;
  const flow = await takeSsoFlow();
  if (!flow || params.get("state") !== flow.state) return refuse("expired");
  const code = params.get("code");
  if (!code) return refuse("denied");
  if (isLoginBlocked(ip)) return refuse("busy");

  let identity;
  try {
    identity = await finishSso(config, back, flow, code, params.get("iss"));
  } catch (err) {
    if (!(err instanceof SsoError)) throw err;
    // A provider that does not answer is nobody's guess: it must not lock the owner's password out with it.
    if (err.problem === "failed") recordLoginFailure(ip);
    await record("sso_failed", err.message);
    return refuse(err.problem);
  }
  const found = accountOfIdentity(identity);
  if ("problem" in found) {
    await record("login_failed", `${config.name}: ${identity.email ?? "no verified address"} (${found.problem})`);
    return refuse(found.problem);
  }
  clearLoginFailures(ip);
  await createSession(found.account, "sso");
  // This navigation came from the provider's site, so the new cookie (SameSite=Strict) would not go with a redirect.
  return new NextResponse(hopHtml(await takeAskedPage()), { status: 200, headers: HOP_HEADERS });
}
