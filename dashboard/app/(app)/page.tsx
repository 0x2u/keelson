import type { Metadata } from "next";
import { HomeView } from "@/components/home/HomeView";
import { listPasskeys, totpEnabled } from "@/lib/auth/store";
import { lastBackupAt } from "@/lib/dashboard-backup";
import { fleetSnapshots } from "@/lib/fleet-cache";
import { githubAppSummary, githubConnection } from "@/lib/integrations";

export const metadata: Metadata = { title: "Home" };
export const dynamic = "force-dynamic";

export default async function HomePage() {
  const snapshots = await fleetSnapshots();
  const now = Date.now(); // eslint-disable-line react-hooks/purity -- a server component renders once per request
  const setup = {
    secured: totpEnabled() || listPasskeys().length > 0,
    github: githubAppSummary() !== null || githubConnection() !== null,
    backedUp: lastBackupAt() !== null,
  };
  return <HomeView snapshots={snapshots} now={now} generatedAt={now} setup={setup} />;
}
