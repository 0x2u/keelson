import type { Metadata } from "next";
import { Suspense } from "react";
import { HomeView } from "@/components/home/HomeView";
import { OverviewSkeleton } from "@/components/home/OverviewSkeleton";
import { listPasskeys, totpEnabled } from "@/lib/auth/store";
import { resumeConnectRun } from "@/lib/connect-machine-core";
import { connectAvailable, connectState } from "@/lib/connect-machine";
import { lastBackupAt } from "@/lib/dashboard-backup";
import { fleetSnapshots } from "@/lib/fleet-cache";
import { githubAppSummary, githubConnection } from "@/lib/integrations";
import { requireSession } from "@/lib/session";

export const metadata: Metadata = { title: "Overview" };
export const dynamic = "force-dynamic";

async function Overview() {
  const snapshots = await fleetSnapshots();
  const now = Date.now(); // eslint-disable-line react-hooks/purity -- a server component renders once per request
  const setup = {
    secured: totpEnabled() || listPasskeys().length > 0,
    github: githubAppSummary() !== null || githubConnection() !== null,
    backedUp: lastBackupAt() !== null,
  };
  // The machine that runs the dashboard in one click, where the host can do it (the card itself is only offered while there is no server).
  const thisMachine = connectAvailable() ? { resume: resumeConnectRun(connectState(now), now) } : undefined;
  return <HomeView snapshots={snapshots} now={now} setup={setup} thisMachine={thisMachine} />;
}

/** The shared loading shape of the app is generic; the Overview streams in behind its own (tiles, attention, project cards). */
export default async function OverviewPage() {
  await requireSession();
  return (
    <Suspense fallback={<OverviewSkeleton />}>
      <Overview />
    </Suspense>
  );
}
