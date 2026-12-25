import { PlusIcon } from "lucide-react";
import Link from "next/link";
import { Console } from "@/components/console/Console";
import { GetStarted } from "@/components/home/GetStarted";
import { Allowed } from "@/components/kit/access";
import { LiveRefresh } from "@/components/kit/live";
import { UseThisMachine } from "@/components/servers/UseThisMachine";
import { Button } from "@/components/ui/button";
import { PageBody, PageHeader } from "@/components/ui/page";
import { bundledAgentVersion } from "@/lib/agent-binaries";
import { attention } from "@/lib/attention";
import type { ConnectRun } from "@/lib/connect-machine-core";
import { consoleAlarms, consoleOperations, consoleUnits, forBrowser } from "@/lib/console-core";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { getStarted, type StartedInput } from "@/lib/get-started-core";
import { serverRows } from "@/lib/servers-view-core";

/** The first page: the console, from which everything is watched and acted on. A new installation gets its checklist instead. */
export function HomeView({
  snapshots,
  now,
  setup,
  githubConnected,
  thisMachine,
}: {
  snapshots: ServerSnapshot[];
  now: number;
  setup: Pick<StartedInput, "secured" | "github" | "backedUp">;
  /** GitHub can tell of a push: it words why one does not deploy a service. */
  githubConnected: boolean;
  /** Set when the host can make this machine a server in one click: the run that was already going, if any. */
  thisMachine?: { resume: ConnectRun | null };
}) {
  const projects = new Set(snapshots.flatMap((s) => s.projects.map((p) => p.name))).size;
  const { items, aside } = attention(snapshots, now);
  const silent = snapshots.some((s) => s.reach === "down");
  // A new installation gets the list of steps. Servers that exist but do not answer are a different message: the page cannot say whether there is a project.
  const started = silent && projects === 0 ? null : getStarted({ servers: snapshots.length, projects, ...setup, thisMachine: thisMachine !== undefined });

  if (started !== null) {
    const noServer = snapshots.length === 0;
    return (
      <>
        <LiveRefresh />
        <PageHeader
          title="Welcome to Keelson"
          description={noServer ? (thisMachine ? "No server yet: use this machine, or connect another one. Keelson installs its agent there; deployments, jobs and backups run from it." : "No server yet: add the first one and Keelson installs its agent there. Deployments, jobs and backups run from it.") : "Your server answers. Create a project and deploy it: it shows here with its environments."}
        />
        <PageBody>
          {thisMachine && <UseThisMachine resume={thisMachine.resume} hasServer={!noServer} onlyFirst />}
          <GetStarted steps={started} />
        </PageBody>
      </>
    );
  }

  const units = consoleUnits(snapshots, items, githubConnected);
  return (
    <>
      <LiveRefresh />
      <Console
        units={units}
        rows={[...serverRows(snapshots, items, bundledAgentVersion())].sort((a, b) => a.name.localeCompare(b.name))}
        alarms={consoleAlarms(items, units)}
        aside={aside.map((a) => ({ ...a, item: forBrowser(a.item) }))}
        operations={consoleOperations(snapshots, now)}
        actions={
          <Allowed role="admin">
            <Button asChild>
              <Link href="/projects/new">
                <PlusIcon aria-hidden /> New project
              </Link>
            </Button>
          </Allowed>
        }
      />
    </>
  );
}
