import { NextResponse } from "next/server";
import { loadInbox } from "@/lib/inbox";
import { hasSession } from "@/lib/session";

export const dynamic = "force-dynamic";

/** The bell's content for the signed-in dashboard: the items, which are unread, the count. Read from the fleet cache. */
export async function GET() {
  if (!(await hasSession())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json(await loadInbox(), { headers: { "Cache-Control": "no-store" } });
}
