import { PlusIcon } from "lucide-react";
import Link from "next/link";
import { GetStarted } from "@/components/home/GetStarted";
import { NeedsAttention } from "@/components/home/NeedsAttention";
import { overviewStats } from "@/components/home/overview-core";
import { ProjectMatrix } from "@/components/home/ProjectMatrix";
import { RecentActivity } from "@/components/home/RecentActivity";
import { ServerPulse } from "@/components/home/ServerPulse";
import { UseThisMachine } from "@/components/servers/UseThisMachine";
import { LiveRefresh } from "@/components/kit/live";
import { CantTell } from "@/components/kit/unanswered";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Bars, Meter, Stat, STAT_GROUP } from "@/components/ui/data";
import { EmptyState } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { MetaItem, PageBody, PageHeader, Section, TextLink } from "@/components/ui/page";
import { filterHref, parseFilter } from "@/lib/activity-core";
import { attentionItems, summarize } from "@/lib/attention-core";
import type { ConnectRun } from "@/lib/connect-machine-core";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { getStarted, type StartedInput } from "@/lib/get-started-core";
import { homeMatrix, recentEvents } from "@/lib/home-core";

/** The activity feed over the last day: what the "Recent activity" section summarises. */
const DAY = parseFilter({ window: "24h" });

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The Overview: how the fleet is in one line, its numbers, what needs a look, each project with its environments (what is
 * wrong said in the place that has it), and the day's last events. A new installation gets its checklist instead.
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
  const events = recentEvents(snapshots, now, 5);
  const items = attentionItems(snapshots, now);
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

  const headline = verdict.count === 0 ? "Everything is fine" : `${plural(verdict.count, "thing")} need${verdict.count === 1 ? "s" : ""} you`;
  const failuresHref = filterHref(DAY, { failed: true });

  return (
    <>
      <LiveRefresh />
      <PageHeader
        title={<span data-testid="headline">{headline}</span>}
        meta={
          <>
            <MetaItem>{plural(matrix.rows.length, "project")}</MetaItem>
            <MetaItem>
              {stats.servers.answering === stats.servers.total ? `${plural(stats.servers.total, "server")}, all answering` : `${stats.servers.answering} of ${plural(stats.servers.total, "server")} answering`}
            </MetaItem>
          </>
        }
        actions={
          <>
            <Button asChild>
              <Link href="/servers/new">
                <ICONS.server aria-hidden /> Add server
              </Link>
            </Button>
            <Button asChild variant="primary">
              <Link href="/projects/new">
                <PlusIcon aria-hidden /> New project
              </Link>
            </Button>
          </>
        }
      />
      <PageBody>
        <div className={STAT_GROUP} data-testid="stats">
          <Stat label="Projects" value={matrix.rows.length} hint={`${plural(matrix.rows.filter((r) => r.problem).length, "needs", "need")} a look`} />
          <Stat
            label="Services live"
            value={stats.services.live}
            unit={`/ ${stats.services.total}`}
            chart={
              <div className="px-4 pb-4">
                <Meter value={stats.services.live} max={Math.max(1, stats.services.total)} tone={stats.services.down > 0 ? "danger" : stats.services.trouble > 0 ? "warning" : "success"} label={`${stats.services.live} of ${stats.services.total} services live`} />
              </div>
            }
            tone={stats.services.down > 0 ? "danger" : stats.services.trouble > 0 ? "warning" : "success"}
            hint={stats.services.down + stats.services.trouble === 0 ? "All serving" : [stats.services.down > 0 ? `${stats.services.down} down` : null, stats.services.trouble > 0 ? `${stats.services.trouble} need a look` : null].filter(Boolean).join(", ")}
          />
          <Stat
            label="Deployments, 24 h"
            value={stats.deployments.total}
            hint={stats.deployments.failed > 0 ? `${stats.deployments.failed} did not go out` : "By hour"}
            chart={
              <div className="px-4 pb-4">
                <Bars
                  height={32}
                  values={stats.deployments.hours.map((h) => h.count)}
                  tones={stats.deployments.hours.map((h) => (h.failed > 0 ? "danger" : "success"))}
                  titles={stats.deployments.hours.map((h, i) => `${plural(h.count, "deployment")}${h.failed > 0 ? `, ${h.failed} failed` : ""}, ${23 - i === 0 ? "this hour" : `${23 - i} h ago`}`)}
                  label={`${plural(stats.deployments.total, "deployment")} over the last 24 hours, by hour`}
                />
              </div>
            }
          />
          <Link href={failuresHref} className="group rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-accent" aria-label={`Failures over the last 24 hours: ${stats.failures.total}. Open them in Activity`}>
            <Stat
              className="h-full transition-colors group-hover:bg-raised/60"
              label="Failures, 24 h"
              value={stats.failures.total}
              tone={stats.failures.total > 0 ? "danger" : "success"}
              hint={stats.failures.total === 0 ? "None" : `${plural(stats.failures.deployments, "deployment")}, ${plural(stats.failures.jobs, "job run")}`}
            />
          </Link>
        </div>

        <Section id="attention" title="Needs attention" description={verdict.count === 0 ? undefined : "Most urgent first."}>
          <NeedsAttention items={items} />
        </Section>

        <ServerPulse snapshots={snapshots} />

        <Section id="projects" title="Projects" description="Each environment, what it serves and since when." actions={<TextLink href="/environments" className="text-[13px]">What runs where</TextLink>}>
          {matrix.rows.length === 0 ? (
            silent.length > 0 ? (
              <Card>
                <CantTell servers={silent} what="Projects" />
              </Card>
            ) : (
              <Card>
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
              </Card>
            )
          ) : (
            <ProjectMatrix matrix={matrix} />
          )}
        </Section>

        {events.length > 0 && (
          <Section
            id="recent"
            title="Recent activity"
            description="The last deployments and failed job runs of the day."
            actions={
              <span className="flex items-center gap-4 text-[13px]">
                <TextLink href={failuresHref}>Failures only</TextLink>
                <TextLink href={filterHref(DAY)}>All activity</TextLink>
              </span>
            }
          >
            <RecentActivity events={events} />
          </Section>
        )}
      </PageBody>
    </>
  );
}
