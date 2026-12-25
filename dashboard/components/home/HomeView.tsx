import { PlusIcon } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { FleetPulse, FleetPulseView } from "@/components/home/FleetPulse";
import { GetStarted } from "@/components/home/GetStarted";
import { AsideOnly, NeedsAttention } from "@/components/home/NeedsAttention";
import { overviewStats } from "@/components/home/overview-core";
import { RecentActivity } from "@/components/home/RecentActivity";
import { Allowed } from "@/components/kit/access";
import { projectCards } from "@/components/projects/project-model";
import { ProjectsTable } from "@/components/projects/ProjectsTable";
import { ServersTable } from "@/components/servers/ServersList";
import { UseThisMachine } from "@/components/servers/UseThisMachine";
import { LiveRefresh } from "@/components/kit/live";
import { CantTell } from "@/components/kit/unanswered";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { MetaItem, PageBody, PageHeader, Section, TextLink } from "@/components/ui/page";
import { filterHref, parseFilter } from "@/lib/activity-core";
import { bundledAgentVersion } from "@/lib/agent-binaries";
import { attention } from "@/lib/attention";
import { summarize } from "@/lib/attention-core";
import type { ConnectRun } from "@/lib/connect-machine-core";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { getStarted, type StartedInput } from "@/lib/get-started-core";
import { recentEvents } from "@/lib/home-core";
import type { ServerTraffic } from "@/lib/home-overview-core";
import { canRunServices } from "@/lib/machine-core";
import { groupProjects } from "@/lib/projects-core";
import { serverTraffic } from "@/lib/server-data";
import { serverRows } from "@/lib/servers-view-core";

/** The activity feed over the last day: the list of recent activity is the start of it. */
const DAY = parseFilter({ window: "24h" });

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The Overview: what needs a look first, then the day in figures, the projects beside what happened lately, and the servers.
 * A new installation gets its checklist instead.
 */
export function HomeView({
  snapshots,
  now,
  setup,
  thisMachine,
}: {
  snapshots: ServerSnapshot[];
  now: number;
  setup: Pick<StartedInput, "secured" | "github" | "backedUp">;
  /** Set when the host can make this machine a server in one click: the run that was already going, if any. */
  thisMachine?: { resume: ConnectRun | null };
}) {
  const projects = projectCards(groupProjects(snapshots), now);
  const events = recentEvents(snapshots, now, 6);
  const { items, aside } = attention(snapshots, now);
  const verdict = summarize(items);
  const stats = overviewStats(snapshots, now);
  const silent = snapshots.filter((s) => s.reach === "down").map((s) => ({ id: s.server.id, name: s.server.name, ...(s.error ? { reason: s.error, error: s.error } : {}) }));
  // A new installation gets the list of steps. Servers that exist but do not answer are a different message: the page cannot say whether there is a project.
  const started = silent.length > 0 && projects.length === 0 ? null : getStarted({ servers: snapshots.length, projects: projects.length, ...setup, thisMachine: thisMachine !== undefined });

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

  const headline = verdict.count === 0 ? (aside.length === 0 ? "Everything is fine" : "Nothing needs attention") : `${plural(verdict.count, "thing")} need${verdict.count === 1 ? "s" : ""} attention`;
  // The traffic of the day, one read per server; it streams in behind the page, so a slow proxy never holds it.
  const traffic: Promise<ServerTraffic[]> = Promise.all(
    snapshots
      .filter((s) => s.reach === "up" && canRunServices(s.server))
      .map(async (s) => ({ server: { id: s.server.id, name: s.server.name }, traffic: (await serverTraffic(s.server.id, "24h")).data })),
  );

  return (
    <>
      <LiveRefresh />
      <PageHeader
        title="Overview"
        meta={
          <>
            <MetaItem>
              <span data-testid="headline">{headline}</span>
            </MetaItem>
            <MetaItem>{plural(projects.length, "project")}</MetaItem>
            <MetaItem>
              {stats.servers.answering === stats.servers.total ? plural(stats.servers.total, "server") : `${stats.servers.answering} of ${plural(stats.servers.total, "server")} answering`}
            </MetaItem>
          </>
        }
        actions={
          <Allowed role="admin">
            <Button asChild variant="primary">
              <Link href="/projects/new">
                <PlusIcon aria-hidden /> New project
              </Link>
            </Button>
          </Allowed>
        }
      />
      <PageBody>
        {items.length > 0 ? (
          <Section id="attention" title="Needs attention">
            <NeedsAttention items={items} aside={aside} />
          </Section>
        ) : (
          aside.length > 0 && <AsideOnly aside={aside} />
        )}

        <Section id="day" title="Last 24 hours">
          <Suspense fallback={<FleetPulseView stats={stats} fleet={undefined} />}>
            <FleetPulse stats={stats} traffic={traffic} now={now} />
          </Suspense>
        </Section>

        <div className="grid items-start gap-x-6 gap-y-8 xl:grid-cols-[minmax(0,1fr)_340px]">
          <Section id="projects" title="Projects" className="min-w-0">
            {projects.length > 0 ? (
              <ProjectsTable cards={projects} />
            ) : (
              <Card>
                {silent.length > 0 ? (
                  <CantTell servers={silent} what="Projects" />
                ) : (
                  <EmptyState
                    icon={<ICONS.project />}
                    title="No projects yet"
                    description="A project is a repository, an image or a file you already have, deployed to one of your servers."
                    actions={
                      <Allowed role="admin">
                        <Button asChild variant="primary">
                          <Link href="/projects/new">
                            <PlusIcon aria-hidden /> New project
                          </Link>
                        </Button>
                      </Allowed>
                    }
                  />
                )}
              </Card>
            )}
          </Section>
          <Section id="recent" title="Recent activity" className="min-w-0" actions={<TextLink href={filterHref(DAY)} className="text-[13px]">View all</TextLink>}>
            {events.length > 0 ? (
              <RecentActivity events={events} />
            ) : (
              <Card>
                <EmptyState size="row" title="Nothing in the last 24 hours" />
              </Card>
            )}
          </Section>
        </div>

        <Section id="servers" title="Servers">
          <ServersTable rows={serverRows(snapshots, items, bundledAgentVersion())} />
        </Section>
      </PageBody>
    </>
  );
}
