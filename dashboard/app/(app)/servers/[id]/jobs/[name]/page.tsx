import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { RefreshWhile } from "@/components/databases/RefreshWhile";
import { CantTell } from "@/components/fleet/Unreachable";
import { InlineLink } from "@/components/layout";
import { Fact, Facts, Section } from "@/components/servers/ledger";
import { JobRunList } from "@/components/JobRunList";
import { PageHeader } from "@/components/page-header";
import { RelativeTime } from "@/components/relative-time";
import { RunJobButton } from "@/components/RunJobButton";
import { Notice } from "@/components/states";
import { StatusBadge } from "@/components/status";
import { parseRef } from "@/lib/api-v1-core";
import { refKey } from "@/lib/agent-core";
import { describeSchedule } from "@/lib/cron-describe";
import { loadServer } from "@/lib/data";
import { findJob, JOB_STATES, jobActionLabel, jobsHref, noRunsText, runNowBlocked } from "@/lib/job-view-core";
import { entityMetadata, routeName } from "@/lib/metadata";
import { serverCrumbs, serviceHref } from "@/lib/nav-core";
import { anyRunning, highlightedRun } from "@/lib/run-core";
import { serverSnapshot } from "@/lib/server-data";
import { serviceRuns } from "@/lib/service-data";

const RUNS_SHOWN = 50;

export async function generateMetadata({ params }: { params: Promise<{ id: string; name: string }> }): Promise<Metadata> {
  const { id, name } = await params;
  return entityMetadata(routeName(name), loadServer(id).name, "Job");
}

/** One job: what its file says of it, and its runs with their output. `name` is the service's reference, "project/service@env". */
export default async function JobPage({ params, searchParams }: { params: Promise<{ id: string; name: string }>; searchParams: Promise<{ run?: string | string[] }> }) {
  const [{ id, name: raw }, { run }] = await Promise.all([params, searchParams]);
  const ref = parseRef(decodeURIComponent(raw));
  if (!ref) notFound();
  const server = loadServer(id);
  const snapshot = await serverSnapshot(id);
  const crumbs = serverCrumbs(server, { label: "Jobs", href: jobsHref(id) }, { label: refKey(ref) });
  if (snapshot.reach !== "up") {
    return (
      <>
        <PageHeader title={refKey(ref)} breadcrumbs={crumbs} />
        <CantTell servers={[{ id, name: server.name, reason: snapshot.error }]} what="This job" />
      </>
    );
  }
  const job = findJob(snapshot.projects, ref);
  if (!job) notFound();

  const runs = await serviceRuns(id, ref, RUNS_SHOWN);
  const blocked = runNowBlocked(job);

  return (
    <>
      <RefreshWhile active={job.state === "running" || anyRunning(runs.data)} />
      <PageHeader
        breadcrumbs={crumbs}
        title={refKey(ref)}
        status={<StatusBadge view={JOB_STATES[job.state]} />}
        description={
          <>
            {jobActionLabel(job.action)}
            {job.schedule ? ` · ${describeSchedule(job.schedule)}` : " · on demand"}
          </>
        }
        actions={<RunJobButton serverId={id} service={ref} disabled={blocked !== null} canDeploy={snapshot.server.canDeploy} />}
      />

      <div className="space-y-8">
        {blocked !== null && job.state === "disabled" && (
          <p className="max-w-prose text-sm text-muted-foreground">
            <span className="font-medium text-foreground">This job does not run.</span> {blocked} Its project&apos;s file decides: edit it, or switch the job on, to run it again.
          </p>
        )}
        <Section title="Job" action={<InlineLink href={serviceHref(ref)}>Open the service</InlineLink>}>
          <Facts>
            <Fact label="Schedule">{job.schedule ? <span className="font-mono text-xs">{job.schedule}</span> : "None: it runs only when you start it"}</Fact>
            <Fact label="Time zone">{job.timezone ?? "–"}</Fact>
            <Fact label="Action">{jobActionLabel(job.action)}</Fact>
            <Fact label="Next run">{job.paused ? "Paused" : job.nextRun ? <RelativeTime at={job.nextRun} future /> : "Nothing scheduled"}</Fact>
          </Facts>
        </Section>

        <Section title="Runs">
          <p className="text-sm text-muted-foreground">The {RUNS_SHOWN} most recent runs, newest first.</p>
          {runs.error !== undefined ? (
            <Notice title="Could not load the runs">{runs.error}</Notice>
          ) : runs.data.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No run yet. {noRunsText(job)}
              {snapshot.server.canDeploy && blocked === null ? " Use Run now to start one immediately." : ""}
            </p>
          ) : (
            <div className="overflow-hidden rounded-lg border">
              <JobRunList runs={runs.data} highlight={highlightedRun(run)} />
            </div>
          )}
        </Section>
      </div>
    </>
  );
}
