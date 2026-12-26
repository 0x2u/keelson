import type { Metadata } from "next";
import { ConnectionsList } from "@/components/connections/ConnectionsList";
import { LiveRefresh } from "@/components/kit/live";
import { loadConnectionsPage } from "@/lib/connections";
import { requireSession } from "@/lib/session";

export const metadata: Metadata = { title: "Connections" };
export const dynamic = "force-dynamic";

export default async function ConnectionsPage() {
  await requireSession();
  const page = await loadConnectionsPage();
  return (
    <>
      {/* What each server holds of a connection comes from its snapshot: a push, a rotation or an edit elsewhere shows here. */}
      <LiveRefresh slices={["connections", "status"]} />
      <ConnectionsList page={page} />
    </>
  );
}
