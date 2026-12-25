import { PlusIcon } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { FleetPulse, FleetPulseLine, FleetPulseView } from "@/components/home/FleetPulse";
import { GetStarted } from "@/components/home/GetStarted";
import { AsideOnly, NeedsAttention } from "@/components/home/NeedsAttention";
import { overviewStats } from "@/components/home/overview-core";
import { ProjectTiles } from "@/components/home/ProjectTiles";
import { RecentActivity } from "@/components/home/RecentActivity";
import { ServersPanel } from "@/components/home/ServersPanel";
import { UseThisMachine } from "@/components/servers/UseThisMachine";
import { LiveRefresh } from "@/components/kit/live";
import { CantTell } from "@/components/kit/unanswered";
import { StatusDot } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Disclosure } from "@/components/ui/disclosure";
import { EmptyState } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { MetaItem, PageBody, PageHeader, Section, TextLink } from "@/components/ui/page";
import { filterHref, parseFilter } from "@/lib/activity-core";
import { attention } from "@/lib/attention";
import { summarize } from "@/lib/attention-core";
import type { ConnectRun } from "@/lib/connect-machine-core";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { getStarted, type StartedInput } from "@/lib/get-started-core";
import { homeMatrix, recentEvents } from "@/lib/home-core";
import type { ServerTraffic } from "@/lib/home-overview-core";
import { canRunServices } from "@/lib/machine-core";
import { serverTraffic } from "@/lib/server-data";

/** The activity feed over the last day: what the fold of the day shows the start of. */
const DAY = parseFilter({ window: "24h" });

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The Overview answers one question: is everything fine? The headline says it, then what needs a look, the projects and the
 * servers with their state. The numbers of the day and its last events are folded under one line that sums them up. A new
 * installation gets its checklist instead.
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
  const matrix = homeMatrix(snapshots, now);
  const events = recentEvents(snapshots, now, 6);
  const { items, aside } = attention(snapshots, now);
  const verdict = summarize(items);
  const stats = overviewStats(snapshots, now);
  const silent = snapshots.filter((s) => s.reach === "down").map((s) => ({ id: s.server.id, name: s.server.name, ...(s.error ? { reason: s.error, error: s.error } : {}) }));
  // A new installation gets the list of steps. Servers that exist but do not answer are a different message: the page cannot say whether there is a project.
  const started = silent.length > 0 && matrix.rows.length === 0 ? null : getStarted({ servers: snapshots.length, projects: matrix.rows.length, ...setup, thisMachine: thisMachine !== undefined });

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

  const headline = verdict.count === 0 ? (aside.length === 0 ? "Everything is fine" : "Nothing needs you") : `${plural(verdict.count, "thing")} need${verdict.count === 1 ? "s" : ""} you`;
  // The traffic of the day, one read per server, shared by the line of the fold and the figures in it; it streams in behind
  // both, so a slow proxy never holds the page.
  const traffic: Promise<ServerTraffic[]> = Promise.all(
    snapshots
      .filter((s) => s.reach === "up" && canRunServices(s.server))
      .map(async (s) => ({ server: { id: s.server.id, name: s.server.name }, traffic: (await serverTraffic(s.server.id, "24h")).data })),
  );

  return (
    <>
      <LiveRefresh />
      <PageHeader
        title={
          <span className="flex items-center gap-3" data-testid="headline">
            {headline}
            <StatusDot tone={verdict.tone} className="size-3" />
          </span>
        }
        meta={
          <>
            <MetaItem>{plural(matrix.rows.length, "project")}</MetaItem>
            <MetaItem>
              {stats.servers.answering === stats.servers.total ? plural(stats.servers.total, "server") : `${stats.servers.answering} of ${plural(stats.servers.total, "server")} answering`}
            </MetaItem>
          </>
        }
        actions={
          <Button asChild variant="primary">
            <Link href="/projects/new">
              <PlusIcon aria-hidden /> New project
            </Link>
          </Button>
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

        <Section id="projects" title="Projects">
          {matrix.rows.length === 0 ? (
            <Card>
              {silent.length > 0 ? (
                <CantTell servers={silent} what="Projects" />
              ) : (
                <EmptyState
                  icon={<ICONS.project />}
                  title="No projects yet"
                  description="A project is a repository, an image or a file you already have, deployed to one of your servers."
                  actions={
                    <Button asChild variant="primary">
                      <Link href="/projects/new">
                        <PlusIcon aria-hidden /> New project
                      </Link>
                    </Button>
                  }
                />
              )}
            </Card>
          ) : (
            <ProjectTiles rows={matrix.rows} />
          )}
        </Section>

        <Section id="servers" title="Servers">
          <ServersPanel snapshots={snapshots} items={items} />
        </Section>

        <Disclosure
          variant="section"
          remember="home.day"
          summary="Last 24 hours"
          hint={
            <Suspense fallback="Reading the traffic">
              <FleetPulseLine stats={stats} traffic={traffic} now={now} />
            </Suspense>
          }
          contentClassName="space-y-10"
        >
          <Suspense fallback={<FleetPulseView stats={stats} fleet={undefined} />}>
            <FleetPulse stats={stats} traffic={traffic} now={now} />
          </Suspense>
          {events.length > 0 && (
            <Section id="recent" title="Recent activity" actions={<TextLink href={filterHref(DAY)} className="text-[13px]">All activity</TextLink>}>
              <RecentActivity events={events} />
            </Section>
          )}
        </Disclosure>
      </PageBody>
    </>
  );
}
