import { NextResponse, type NextRequest } from "next/server";
import { bundledAgentVersion } from "@/lib/agent-binaries";
import { attention } from "@/lib/attention";
import { githubAppSummary, githubConnection } from "@/lib/integrations";
import { thingOf } from "@/lib/menu-core";
import { menuData } from "@/lib/menu-data-core";
import { signedIn } from "@/lib/session";
import { visibleSnapshots } from "@/lib/visible";

export const dynamic = "force-dynamic";

/** What the menu of a right click shows of the thing an address (`on`) leads to: what can be done to it now. Null when there is none, or the account does not see it. */
export async function GET(request: NextRequest) {
  if (!(await signedIn())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const thing = thingOf(request.nextUrl.searchParams.get("on") ?? "");
  const snapshots = thing ? await visibleSnapshots() : [];
  const data = thing && menuData(thing, snapshots, attention(snapshots, Date.now()).items, githubAppSummary() !== null || githubConnection() !== null, bundledAgentVersion());
  return NextResponse.json(data, { headers: { "Cache-Control": "no-store" } });
}
