import type { Metadata } from "next";
import { HomeView } from "@/components/home/HomeView";
import { fleetSnapshots } from "@/lib/fleet-cache";

export const metadata: Metadata = { title: "Home" };
export const dynamic = "force-dynamic";

export default async function HomePage() {
  const snapshots = await fleetSnapshots();
  const now = Date.now(); // eslint-disable-line react-hooks/purity -- a server component renders once per request
  return <HomeView snapshots={snapshots} now={now} generatedAt={now} />;
}
