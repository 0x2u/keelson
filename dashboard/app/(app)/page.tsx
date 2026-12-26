import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { HomeView } from "@/components/home/HomeView";
import { ConsoleSkeleton } from "@/components/console/ConsoleSkeleton";
import { ANY_PROJECT, mayRole, type Account } from "@/lib/accounts-core";
import { secondFactorEnrolled } from "@/lib/auth/store";
import { resumeConnectRun } from "@/lib/connect-machine-core";
import { connectAvailable, connectState } from "@/lib/connect-machine";
import { consoleData } from "@/lib/console";
import { lastBackupAt } from "@/lib/dashboard-backup";
import { isTold, NEXT_STEPS_COOKIE } from "@/lib/get-started-core";
import { githubAppSummary, githubConnection } from "@/lib/integrations";
import { requireSession } from "@/lib/session";
import { visibleSnapshots } from "@/lib/visible";
import { lastVisit } from "@/lib/visits";

export const metadata: Metadata = { title: "Console" };
export const dynamic = "force-dynamic";

async function Overview({ account }: { account: Account }) {
  const snapshots = await visibleSnapshots();
  const now = Date.now(); // eslint-disable-line react-hooks/purity -- a server component renders once per request
  // The first steps of an install, and its machines, are an admin's.
  const admin = mayRole(account, "admin");
  const githubConnected = githubAppSummary() !== null || githubConnection() !== null;
  const setup = {
    secured: secondFactorEnrolled(account.id),
    github: !admin || githubConnected,
    backedUp: !admin || lastBackupAt() !== null,
    // A server that does not answer cannot say where its alerts go: that is not "nowhere".
    told: !admin || isTold(snapshots) || snapshots.some((s) => s.reach !== "up"),
  };
  // The machine that runs the dashboard in one click, where the host can do it (the card itself is only offered while there is no server).
  const thisMachine = admin && connectAvailable() ? { resume: resumeConnectRun(connectState(now), now) } : undefined;
  const { operations, commits } = await consoleData(snapshots, now);
  const settled = (await cookies()).has(NEXT_STEPS_COOKIE);
  return <HomeView settled={settled} snapshots={snapshots} now={now} operations={operations} commits={commits} since={lastVisit(account.id, now)} setup={setup} githubConnected={githubConnected} thisMachine={thisMachine} />;
}

/** The shared loading shape of the app is generic; the console streams in behind its own (the board, the panel). */
export default async function OverviewPage() {
  const account = await requireSession({ role: "read", project: ANY_PROJECT });
  // The overview is of the machines and all they run: an account held to some projects starts from those.
  if (account.projects !== null) redirect("/projects");
  return (
    <Suspense fallback={<ConsoleSkeleton />}>
      <Overview account={account} />
    </Suspense>
  );
}
