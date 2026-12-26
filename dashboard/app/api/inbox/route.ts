import { NextResponse } from "next/server";
import { ANY_PROJECT } from "@/lib/accounts-core";
import { loadInbox } from "@/lib/inbox";
import { sessionAccount } from "@/lib/session";

export const dynamic = "force-dynamic";

/** The bell's content for the account that is signed in: the items, which are unread, the count. Read from the fleet cache. */
export async function GET() {
  const account = await sessionAccount({ role: "read", project: ANY_PROJECT });
  if (!account) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json(await loadInbox(account), { headers: { "Cache-Control": "no-store" } });
}
